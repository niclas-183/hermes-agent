// Built by the C# compiler included with Windows' .NET Framework, together with
// raw-input-win.cs (the passive Raw Input plumbing), window-identity-win.cs and
// command-screenshot-gesture.cs. It reports which window is in front when the
// chord fires and never captures pixels; Electron's desktopCapturer does that
// in the main process.
using System;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

// --verify: after "Allow", the prompt hides and Windows hands the foreground back,
// which can take a moment. Poll for the exact target until the deadline; never
// accept another window.
internal static class ForegroundWait
{
    internal const int TimeoutMs = 400, StepMs = 25;

    internal static bool Until(Func<bool> check, Func<long> elapsedMs, Action<int> sleep)
    {
        while (true)
        {
            if (check()) return true;
            long left = TimeoutMs - elapsedMs();
            if (left <= 0) return false;
            sleep((int)Math.Min(StepMs, left));
        }
    }
}

internal sealed class CommandScreenshotInput : IRawInputListener
{
    // Filled only by P/Invoke out parameters, which CS0649 cannot see under /warnaserror+.
#pragma warning disable 0649
    [StructLayout(LayoutKind.Sequential)]
    private struct WindowRect
    {
        internal int Left, Top, Right, Bottom;
    }
#pragma warning restore 0649

    [DllImport("user32.dll")]
    private static extern int GetMessageTime();
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")]
    private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")]
    private static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr window, out WindowRect rect);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmGetWindowBounds(IntPtr window, int attribute, out WindowRect value, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmGetWindowFlag(IntPtr window, int attribute, out int value, int size);
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    private const int MaxProcessChars = 260;
    private static readonly string[] ShellClasses = { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd" };
    private static readonly Func<int, bool> KeyDown = RawInput.IsKeyDown;

    private readonly CommandScreenshotGesture gesture = new CommandScreenshotGesture();
    // GetMessageTime() is the tick count when the input was posted, so a
    // descheduled helper still sees the real gap between AltGr's two halves.
    // Its 49.7-day wraparound is folded into a clock that never runs backwards.
    private int lastTick = Environment.TickCount;
    private long clock;

    public void Key(int key, bool down, bool synthetic)
    {
        int tick = GetMessageTime();
        int delta = unchecked(tick - lastTick);
        lastTick = tick;
        if (delta > 0) clock += delta;
        long now = clock;
        if (down) gesture.Prune(KeyDown, now);
        int chord = gesture.Update(key, down, synthetic, now);
        if (chord != 0) Capture(chord == 1 ? "alt" : "ctrl");
    }

    // Ctrl+click multi-select and Ctrl+wheel zoom are not the chord.
    public void Mouse(int buttonFlags)
    {
        if (RawInput.PressOrWheel(buttonFlags)) gesture.Block();
    }

    public void Resync()
    {
        // The generic Shift/Ctrl/Alt codes never arrive from Raw Input after
        // normalization, so they would never be released.
        bool[] keys = new bool[256];
        for (int key = 8; key < 255; key++)
            if (key < 0x10 || key > 0x12) keys[key] = RawInput.IsKeyDown(key);
        gesture.Reset(keys);
    }

    private static bool ShellWindow(IntPtr window)
    {
        return Array.IndexOf(ShellClasses, WindowIdentity.ClassName(window)) >= 0;
    }

    private static bool Cloaked(IntPtr window)
    {
        int cloaked;
        // A failed query (no DWM attribute) counts as not cloaked.
        return DwmGetWindowFlag(window, 14, out cloaked, 4) == 0 && cloaked != 0;
    }

    private static void Capture(string chord)
    {
        // The desktop, the taskbar or a hidden window is not a capture target,
        // and a missed target never broadens into a full-display capture.
        IntPtr window = GetForegroundWindow();
        long id = window.ToInt64();
        if (id <= 0 || id > 0xffffffffL || !IsWindow(window) || !IsWindowVisible(window) || IsIconic(window) ||
            window == GetShellWindow() || window == GetDesktopWindow() || ShellWindow(window) || Cloaked(window))
            return;
        WindowRect bounds;
        if (DwmGetWindowBounds(window, 9, out bounds, Marshal.SizeOf(typeof(WindowRect))) != 0 &&
            !GetWindowRect(window, out bounds))
            return;
        int width = bounds.Right - bounds.Left;
        int height = bounds.Bottom - bounds.Top;
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        if (width <= 0 || height <= 0 || pid == 0) return;
        // The app a UWP frame hosts, not applicationframehost.exe, so main checks
        // the app itself. A limited process query only: no window content is read.
        WindowOwner owner;
        string process = WindowIdentity.Identify(window, out owner) == WindowLookup.Found ? owner.Process : null;
        RawInputMonitor.Emit(CaptureLine(chord, id, bounds.Left, bounds.Top, width, height, pid, process,
            owner == null ? 0 : owner.Pid));
    }

    // The rect is physical pixels (the helper is per-monitor DPI aware). pid is
    // the window's own owner; process, the resolved app, is left out when
    // unidentified or not a plain name.
    internal static string CaptureLine(string chord, long windowId, int x, int y, int width, int height, uint pid,
        string process, uint ownerPid)
    {
        string line = string.Format(CultureInfo.InvariantCulture,
            "{{\"type\":\"capture\",\"chord\":\"{0}\",\"windowId\":{1},\"x\":{2},\"y\":{3},\"width\":{4},\"height\":{5},\"pid\":{6}",
            chord, windowId, x, y, width, height, pid);
        if (ownerPid > 0) line += ",\"ownerPid\":" + ownerPid.ToString(CultureInfo.InvariantCulture);
        return line + (PlainProcessName(process) ? ",\"process\":\"" + process + "\"}" : "}");
    }

    // What main accepts (^[\w .-]{1,260}$ in ASCII), so it never needs JSON escaping.
    internal static bool PlainProcessName(string name)
    {
        if (string.IsNullOrEmpty(name) || name.Length > MaxProcessChars) return false;
        foreach (char c in name)
        {
            bool plain = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                c == ' ' || c == '_' || c == '.' || c == '-';
            if (!plain) return false;
        }
        return true;
    }

    // Per-monitor DPI awareness makes window rects physical pixels, matching
    // what desktopCapturer renders. Older Windows 10 lacks the context API.
    private static void MakeDpiAware()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch (EntryPointNotFoundException) { }
        SetProcessDPIAware();
    }

    // args: --verify <hwnd> <pid> <ownerPid> <process>.
    private static bool InFront(string[] args)
    {
        IntPtr target = GetForegroundWindow();
        return target.ToInt64().ToString(CultureInfo.InvariantCulture) == args[1] && IsWindowVisible(target) &&
            !IsIconic(target) && !Cloaked(target) && WindowIdentity.Matches(target, args[2], args[3], args[4]);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        // A separate, short-lived, content-free check. Never look for another
        // window of the same app, even if the original HWND has disappeared.
        // Every poll repeats every identity check (ForegroundWait).
        if (Array.IndexOf(args, "--verify") >= 0)
        {
            if (args.Length != 5) return 1;
            Stopwatch elapsed = Stopwatch.StartNew();
            return ForegroundWait.Until(delegate() { return InFront(args); },
                delegate() { return elapsed.ElapsedMilliseconds; }, Thread.Sleep) ? 0 : 1;
        }
        return RawInputMonitor.Run(args, "Hermes screenshot chord input", delegate()
        {
            MakeDpiAware();
            return new CommandScreenshotInput();
        });
    }
}
