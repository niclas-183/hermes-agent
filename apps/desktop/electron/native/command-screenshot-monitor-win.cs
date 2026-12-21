// Built by the C# compiler included with Windows' .NET Framework, together with
// raw-input-win.cs (the passive Raw Input plumbing), window-identity-win.cs and
// command-screenshot-gesture.cs. It reports which window is in front when the
// chord fires and never captures pixels; Electron's desktopCapturer does that
// in the main process. While main shows the sensitive-app prompt it also reports,
// content-free, whether the person moved on (ConsentWatch). Right after a chord it
// may bring Hermes's own window forward, when main asks (RaiseGate).
using System;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// What the sensitive-app prompt's watch reports while the prompt is up but not in
// front (Hermes runs in the background when the chord fires, so the prompt often
// cannot take focus): the person went back to typing, clicked somewhere else, or
// another window came to the front. Consent defaults to no, so main cancels. The
// events carry no key, window or title; each kind is sent at most once per watch.
internal sealed class ConsentWatch
{
    internal const string KeyEvent = "key", OutsideEvent = "outside", AwayEvent = "away";
    // Raw Input button 1-5 down. A release, a wheel or a move is not a click.
    private const int ButtonDownFlags = 0x155;
    private long prompt, target;
    private bool keySent, outsideSent, awaySent;

    internal bool Active
    {
        get { return prompt != 0; }
    }

    // "watch <prompt hwnd> <target hwnd>" (decimal) starts a watch, "unwatch" ends it.
    // False, and nothing changes, for any other line.
    internal bool Command(string line)
    {
        string[] parts = line.Split(' ');
        if (parts.Length == 1 && parts[0] == "unwatch")
        {
            prompt = target = 0;
            return true;
        }
        long promptId, targetId;
        if (parts.Length != 3 || parts[0] != "watch" || !Handle(parts[1], out promptId) ||
            !Handle(parts[2], out targetId) || promptId == targetId)
            return false;
        prompt = promptId;
        target = targetId;
        keySent = outsideSent = awaySent = false;
        return true;
    }

    private static bool Handle(string text, out long value)
    {
        return long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value) && value > 0 &&
            value <= 0xffffffffL;
    }

    // Ctrl, Alt, Shift and Win never cancel: the chord's own releases, a held Ctrl's
    // auto-repeat and AltGr's synthetic Ctrl all arrive while the prompt is up.
    internal static bool Modifier(int key)
    {
        return (key >= 0x10 && key <= 0x12) || (key >= RawInput.LeftShift && key <= RawInput.RightAlt) ||
            key == 0x5B || key == 0x5C;
    }

    internal static bool ButtonDown(int buttonFlags)
    {
        return (buttonFlags & ButtonDownFlags) != 0;
    }

    // foreground: the root of the window in front when the key arrived.
    internal string Key(int key, bool down, long foreground)
    {
        if (!Active || !down || Modifier(key) || foreground == prompt || keySent) return null;
        keySent = true;
        return KeyEvent;
    }

    // underCursor: the root window under the cursor, 0 if none. A click on the prompt
    // (even its few pixels of shadow room, which take the click too) is not outside.
    internal string Mouse(int buttonFlags, long foreground, long underCursor)
    {
        if (!Active || !ButtonDown(buttonFlags) || foreground == prompt || underCursor == prompt || outsideSent)
            return null;
        outsideSent = true;
        return OutsideEvent;
    }

    // A null foreground is a switch in progress, not a window.
    internal string Foreground(long foreground)
    {
        if (!Active || foreground == 0 || foreground == prompt || foreground == target || awaySent) return null;
        awaySent = true;
        return AwayEvent;
    }

    internal static string Line(string consentEvent)
    {
        return "{\"type\":\"consent\",\"event\":\"" + consentEvent + "\"}";
    }
}

// Main's "raise <hwnd> <pid>" after an appshot set to bring Hermes forward. The one
// exception to Hermes never taking the foreground (window-focus-policy.ts): honoured
// only within WindowMs of the person's own chord, once per chord. The time is the
// helper's input clock; a chord counts only when it reported a capture target.
internal sealed class RaiseGate
{
    internal const long WindowMs = 3000;
    // The reply's reasons, a fixed set: never a title, class or process name.
    internal const string Ok = "ok", Stale = "stale", WrongWindow = "window", Refused = "refused";
    private long chordAt;
    private bool armed;

    internal void Chord(long now)
    {
        chordAt = now;
        armed = true;
    }

    // Null, and nothing changes, for a line that is not "raise <hwnd> <pid>" (decimal;
    // hwnd 1..0xffffffff, pid > 0). Stale outside the window or after this chord's raise;
    // Ok means the raise may run, and uses the chord up.
    internal string Request(string line, long now, out long window, out uint pid)
    {
        window = 0;
        pid = 0;
        string[] parts = line.Split(' ');
        long windowId;
        uint processId;
        if (parts.Length != 3 || parts[0] != "raise" ||
            !long.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out windowId) ||
            windowId <= 0 || windowId > 0xffffffffL ||
            !uint.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out processId) || processId == 0)
            return null;
        if (!armed || now < chordAt || now - chordAt > WindowMs) return Stale;
        armed = false;
        window = windowId;
        pid = processId;
        return Ok;
    }

    internal static string Line(string reason)
    {
        return "{\"type\":\"raised\",\"ok\":" + (reason == Ok ? "true" : "false") + ",\"reason\":\"" + reason + "\"}";
    }
}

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

internal sealed class CommandScreenshotInput : IRawInputListener, IRawInputCommands
{
    // Filled only by P/Invoke out parameters, which CS0649 cannot see under /warnaserror+.
#pragma warning disable 0649
    [StructLayout(LayoutKind.Sequential)]
    private struct WindowRect
    {
        internal int Left, Top, Right, Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CursorPoint
    {
        internal int X, Y;
    }
#pragma warning restore 0649

    private delegate void WinEventProc(IntPtr hook, uint eventType, IntPtr window, int objectId, int childId,
        uint thread, uint time);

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
    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out CursorPoint point);
    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(CursorPoint point);
    [DllImport("user32.dll")]
    private static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr module, WinEventProc proc,
        uint process, uint thread, uint flags);
    [DllImport("user32.dll")]
    private static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(uint processId);
    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint attach, uint attachTo, bool doAttach);
    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    // GA_ROOT; EVENT_SYSTEM_FOREGROUND; WINEVENT_OUTOFCONTEXT (delivered through this thread's message loop).
    private const uint RootAncestor = 2, ForegroundEvent = 3, OutOfContext = 0;

    private const int MaxProcessChars = 260;
    // The app name is a label for the chip: short, and main drops a longer one.
    internal const int MaxAppChars = 128;
    private static readonly string[] ShellClasses = { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd" };
    private static readonly Func<int, bool> KeyDown = RawInput.IsKeyDown;

    private readonly CommandScreenshotGesture gesture = new CommandScreenshotGesture();
    // GetMessageTime() is the tick count when the input was posted, so a
    // descheduled helper still sees the real gap between AltGr's two halves.
    // Its 49.7-day wraparound is folded into a clock that never runs backwards.
    private int lastTick = Environment.TickCount;
    private long clock;
    private readonly ConsentWatch consent = new ConsentWatch();
    private readonly RaiseGate raise = new RaiseGate();
    // Held while hooked: the hook calls back through this delegate, so it must not be collected.
    private WinEventProc foregroundProc;
    private IntPtr foregroundHook;

    public void Key(int key, bool down, bool synthetic)
    {
        int tick = GetMessageTime();
        int delta = unchecked(tick - lastTick);
        lastTick = tick;
        if (delta > 0) clock += delta;
        long now = clock;
        if (down) gesture.Prune(KeyDown, now);
        int chord = gesture.Update(key, down, synthetic, now);
        if (chord != 0 && Capture(chord == 1 ? "alt" : "ctrl")) raise.Chord(now);
        if (consent.Active) Report(consent.Key(key, down, Root(GetForegroundWindow())));
    }

    // The clock as of a stdin line: the last input's time plus the ticks since, read
    // without moving the clock, so a command never shifts the chord's own timing.
    private long CommandTime()
    {
        return clock + Math.Max(unchecked(Environment.TickCount - lastTick), 0);
    }

    // Ctrl+click multi-select and Ctrl+wheel zoom are not the chord.
    public void Mouse(int buttonFlags)
    {
        if (RawInput.PressOrWheel(buttonFlags)) gesture.Block();
        if (consent.Active && ConsentWatch.ButtonDown(buttonFlags))
            Report(consent.Mouse(buttonFlags, Root(GetForegroundWindow()), RootUnderCursor()));
    }

    // Main's raise line after an appshot, and its watch/unwatch lines for the sensitive-app
    // prompt. The foreground hook lives only while a watch does; out of context, it calls
    // back on this thread.
    public void Command(string line)
    {
        long window;
        uint pid;
        string raised = raise.Request(line, CommandTime(), out window, out pid);
        if (raised != null)
        {
            RawInputMonitor.Emit(RaiseGate.Line(raised == RaiseGate.Ok ? Raise(window, pid) : raised));
            return;
        }
        if (!consent.Command(line)) return;
        if (!consent.Active)
        {
            if (foregroundHook != IntPtr.Zero) UnhookWinEvent(foregroundHook);
            foregroundHook = IntPtr.Zero;
            foregroundProc = null;
            return;
        }
        if (foregroundHook == IntPtr.Zero)
        {
            foregroundProc = OnForeground;
            foregroundHook = SetWinEventHook(ForegroundEvent, ForegroundEvent, IntPtr.Zero, foregroundProc, 0, 0,
                OutOfContext);
        }
        // Something else may already have come to the front before the prompt showed.
        Report(consent.Foreground(Root(GetForegroundWindow())));
    }

    private void OnForeground(IntPtr hook, uint eventType, IntPtr window, int objectId, int childId, uint thread,
        uint time)
    {
        Report(consent.Foreground(Root(window)));
    }

    private static void Report(string consentEvent)
    {
        if (consentEvent != null) RawInputMonitor.Emit(ConsentWatch.Line(consentEvent));
    }

    // Windows lets a process call SetForegroundWindow only when it is the foreground
    // process, received the last input event, or was granted the right by the foreground
    // process through AllowSetForegroundWindow. Hermes, in the background when the chord
    // fires, is none of these, so its own show() and focus() only flash its taskbar button.
    // It is not documented that a Raw Input sink counts as having received the last input
    // event, so AllowSetForegroundWindow from here may not help on its own. Attaching this
    // thread to the foreground window's thread input shares the foreground's input state
    // for the duration of the call: the widely used and reliable way. It runs only within
    // RaiseGate.WindowMs of the person's own chord, exactly the user-initiated case the
    // foreground lock is meant to allow. No synthetic keys (Alt would open menus), no
    // SendInput, no lock-timeout change, no LockSetForegroundWindow; SetFocus is left to
    // Electron's focus() on its own thread.
    private static string Raise(long windowId, uint pid)
    {
        // A 32-bit process would overflow on a large handle; HWNDs carry 32 significant bits.
        IntPtr window = IntPtr.Size == 8 ? new IntPtr(windowId) : new IntPtr(unchecked((int)windowId));
        uint owner;
        // Never a stale or foreign window: only the one Hermes named, still owned by Hermes.
        if (!IsWindow(window) || GetWindowThreadProcessId(window, out owner) == 0 || owner != pid)
            return RaiseGate.WrongWindow;
        // Lets Electron's own focus() right after through too, when this helper holds the right.
        AllowSetForegroundWindow(pid);
        IntPtr front = GetForegroundWindow();
        if (front == window) return RaiseGate.Ok;
        uint frontPid;
        uint self = GetCurrentThreadId();
        uint frontThread = front == IntPtr.Zero ? 0 : GetWindowThreadProcessId(front, out frontPid);
        bool attached = frontThread != 0 && frontThread != self && AttachThreadInput(self, frontThread, true);
        try
        {
            BringWindowToTop(window);
            SetForegroundWindow(window);
        }
        finally
        {
            if (attached) AttachThreadInput(self, frontThread, false);
        }
        return GetForegroundWindow() == window ? RaiseGate.Ok : RaiseGate.Refused;
    }

    private static long Root(IntPtr window)
    {
        return window == IntPtr.Zero ? 0 : GetAncestor(window, RootAncestor).ToInt64();
    }

    private static long RootUnderCursor()
    {
        CursorPoint point;
        return GetCursorPos(out point) ? Root(WindowFromPoint(point)) : 0;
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

    // True when a capture line went out.
    private static bool Capture(string chord)
    {
        // The desktop, the taskbar or a hidden window is not a capture target,
        // and a missed target never broadens into a full-display capture.
        IntPtr window = GetForegroundWindow();
        long id = window.ToInt64();
        if (id <= 0 || id > 0xffffffffL || !IsWindow(window) || !IsWindowVisible(window) || IsIconic(window) ||
            window == GetShellWindow() || window == GetDesktopWindow() || ShellWindow(window) || Cloaked(window))
            return false;
        WindowRect bounds;
        if (DwmGetWindowBounds(window, 9, out bounds, Marshal.SizeOf(typeof(WindowRect))) != 0 &&
            !GetWindowRect(window, out bounds))
            return false;
        int width = bounds.Right - bounds.Left;
        int height = bounds.Bottom - bounds.Top;
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        if (width <= 0 || height <= 0 || pid == 0) return false;
        // The app a UWP frame hosts, not applicationframehost.exe, so main checks
        // the app itself. A limited process query only: no window content is read.
        WindowOwner owner;
        bool found = WindowIdentity.Identify(window, out owner) == WindowLookup.Found;
        RawInputMonitor.Emit(CaptureLine(chord, id, bounds.Left, bounds.Top, width, height, pid,
            found ? owner.Process : null, owner == null ? 0 : owner.Pid, found ? owner.App : null));
        return true;
    }

    // The rect is physical pixels (the helper is per-monitor DPI aware). pid is
    // the window's own owner; process, the resolved app, is left out when
    // unidentified or not a plain name. app, the owner's display name (the chip's
    // label in Hermes, never sent to a model), is left out when unidentified or empty.
    internal static string CaptureLine(string chord, long windowId, int x, int y, int width, int height, uint pid,
        string process, uint ownerPid, string app)
    {
        string line = string.Format(CultureInfo.InvariantCulture,
            "{{\"type\":\"capture\",\"chord\":\"{0}\",\"windowId\":{1},\"x\":{2},\"y\":{3},\"width\":{4},\"height\":{5},\"pid\":{6}",
            chord, windowId, x, y, width, height, pid);
        if (ownerPid > 0) line += ",\"ownerPid\":" + ownerPid.ToString(CultureInfo.InvariantCulture);
        if (PlainProcessName(process)) line += ",\"process\":\"" + process + "\"";
        string name = AppJson(app);
        return line + (name == null ? "}" : ",\"app\":" + name + "}");
    }

    // An app name as a JSON string, or null when nothing is left of it. Control chars are
    // dropped, it is trimmed and cut at MaxAppChars (never between a surrogate pair), and
    // '"', '\\' and everything outside printable ASCII is escaped, so the line stays ASCII
    // whatever the console code page.
    internal static string AppJson(string app)
    {
        if (app == null) return null;
        StringBuilder kept = new StringBuilder();
        foreach (char c in app)
            if (!char.IsControl(c)) kept.Append(c);
        string name = kept.ToString().Trim();
        if (name.Length > MaxAppChars)
            name = name.Substring(0, char.IsHighSurrogate(name[MaxAppChars - 1]) ? MaxAppChars - 1 : MaxAppChars).TrimEnd();
        if (name.Length == 0) return null;
        StringBuilder json = new StringBuilder(name.Length + 2);
        json.Append('"');
        foreach (char c in name)
        {
            if (c == '"') json.Append("\\\"");
            else if (c == '\\') json.Append("\\\\");
            else if (c >= 0x7F) json.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
            else json.Append(c);
        }
        return json.Append('"').ToString();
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
