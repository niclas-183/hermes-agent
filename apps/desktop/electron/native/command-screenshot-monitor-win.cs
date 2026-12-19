// Built by the C# compiler included with Windows' .NET Framework. Raw Input is
// passive: no hooks, event suppression, input injection, or recorded characters.
// It reports which window is in front when the chord fires and never captures
// pixels; Electron's desktopCapturer does that in the main process.
using System;
using System.Collections.Concurrent;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal sealed class CommandScreenshotWindow : NativeWindow, IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct RawDevice
    {
        internal ushort Page, Usage;
        internal uint Flags;
        internal IntPtr Target;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RawHeader
    {
        internal uint Type, Size;
        internal IntPtr Device, WParam;
    }

    // Filled only by P/Invoke out parameters, which CS0649 cannot see under /warnaserror+.
#pragma warning disable 0649
    [StructLayout(LayoutKind.Sequential)]
    private struct WindowRect
    {
        internal int Left, Top, Right, Bottom;
    }
#pragma warning restore 0649

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterRawInputDevices(RawDevice[] devices, uint count, uint size);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint GetRawInputData(IntPtr input, uint command, IntPtr data, ref uint size, uint headerSize);
    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")]
    private static extern int GetMessageTime();
    [DllImport("user32.dll")]
    internal static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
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
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr window, out WindowRect rect);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmGetWindowBounds(IntPtr window, int attribute, out WindowRect value, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmGetWindowFlag(IntPtr window, int attribute, out int value, int size);

    private static readonly string[] ShellClasses = { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd" };
    private static readonly Func<int, bool> KeyDown = IsKeyDown;

    private readonly CommandScreenshotGesture gesture = new CommandScreenshotGesture();
    // GetMessageTime() is the tick count when the input was posted, so a
    // descheduled helper still sees the real gap between AltGr's two halves.
    // Its 49.7-day wraparound is folded into a clock that never runs backwards.
    private int lastTick = Environment.TickCount;
    private long clock;
    private readonly IntPtr buffer = Marshal.AllocHGlobal(64);
    private readonly int headerSize = Marshal.SizeOf(typeof(RawHeader));

    internal CommandScreenshotWindow()
    {
        CreateHandle(new CreateParams { Caption = "Hermes screenshot chord input", Parent = new IntPtr(-3) });
        RawDevice[] devices = {
            new RawDevice { Page = 1, Usage = 6, Flags = 0x100 | 0x2000, Target = Handle },
            new RawDevice { Page = 1, Usage = 2, Flags = 0x100 | 0x2000, Target = Handle }
        };
        if (!RegisterRawInputDevices(devices, 2, (uint)Marshal.SizeOf(typeof(RawDevice))))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        Snapshot();
    }

    private static bool IsKeyDown(int key)
    {
        return (GetAsyncKeyState(key) & 0x8000) != 0;
    }

    private void Snapshot()
    {
        // The generic Shift/Ctrl/Alt codes never arrive from Raw Input after
        // normalization, so they would never be released.
        bool[] keys = new bool[256];
        for (int key = 8; key < 255; key++)
            if (key < 0x10 || key > 0x12) keys[key] = IsKeyDown(key);
        gesture.Reset(keys);
    }

    private void ReadInput(IntPtr input)
    {
        uint size = 64;
        uint read = GetRawInputData(input, 0x10000003, buffer, ref size, (uint)headerSize);
        if (read == uint.MaxValue || read < headerSize)
        {
            CommandScreenshotMonitor.Emit("{\"type\":\"error\",\"code\":\"unavailable\"}");
            Application.ExitThread();
            return;
        }
        uint type = (uint)Marshal.ReadInt32(buffer);
        IntPtr data = IntPtr.Add(buffer, headerSize);
        if (type == 0 && read >= headerSize + 24)
        {
            // Any button down (0x155) or wheel (0x400, 0x800) cancels; a bare move does not.
            if ((Marshal.ReadInt16(data, 4) & 0xD55) != 0) gesture.Block();
            return;
        }
        if (type != 1 || read < headerSize + 16) return;
        int makeCode = (ushort)Marshal.ReadInt16(data);
        int flags = (ushort)Marshal.ReadInt16(data, 2);
        int key = (ushort)Marshal.ReadInt16(data, 6);
        bool extended = (flags & 2) != 0;
        // AltGr's synthetic Ctrl: a real Ctrl key always has scan code 0x1D, but
        // the AltGr half arrives as 0x21D, or (seen on de-DE) with Right Alt's
        // scan code 0x38 plus the E0 flag, which would otherwise read as Right Ctrl.
        bool synthetic = key == 0x11 && (makeCode & 0xFF) != 0x1D;
        if (key == 0x11) key = extended && !synthetic ? 0xA3 : 0xA2;
        if (key == 0x12) key = extended ? 0xA5 : 0xA4;
        if (key == 0x10) key = makeCode == 0x36 ? 0xA1 : 0xA0;
        if (key < 8 || key >= 255) return;
        bool down = (flags & 1) == 0;
        int tick = GetMessageTime();
        int delta = unchecked(tick - lastTick);
        lastTick = tick;
        if (delta > 0) clock += delta;
        long now = clock;
        if (down) gesture.Prune(KeyDown, now);
        int chord = gesture.Update(key, down, synthetic, now);
        if (chord != 0) Capture(chord == 1 ? "alt" : "ctrl");
    }

    private static bool ShellWindow(IntPtr window)
    {
        StringBuilder name = new StringBuilder(256);
        GetClassName(window, name, name.Capacity);
        return Array.IndexOf(ShellClasses, name.ToString()) >= 0;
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
        CommandScreenshotMonitor.Emit(string.Format(CultureInfo.InvariantCulture,
            "{{\"type\":\"capture\",\"chord\":\"{0}\",\"windowId\":{1},\"width\":{2},\"height\":{3},\"pid\":{4}}}",
            chord, id, width, height, pid));
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == 0x00FF) ReadInput(message.LParam);
        else if (message.Msg == 0x00FE) Snapshot();
        else if (message.Msg == 0x0010)
        {
            Application.ExitThread();
            return;
        }
        base.WndProc(ref message);
    }

    public void Dispose()
    {
        DestroyHandle();
        Marshal.FreeHGlobal(buffer);
    }
}

internal static class CommandScreenshotMonitor
{
    // Pipe writes never block the input loop, and a stalled parent cannot grow
    // an unbounded queue. Stdin EOF tears down Raw Input registration on exit.
    private static readonly BlockingCollection<string> Output = new BlockingCollection<string>(16);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    internal static void Emit(string message)
    {
        if (!Output.TryAdd(message)) Environment.Exit(3);
    }

    // Per-monitor DPI awareness makes window sizes physical pixels, matching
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

    [STAThread]
    private static int Main(string[] args)
    {
        Thread writer = new Thread(delegate()
        {
            try
            {
                foreach (string message in Output.GetConsumingEnumerable())
                {
                    Console.Out.WriteLine(message);
                    Console.Out.Flush();
                }
            }
            catch (IOException) { Environment.Exit(3); }
        });
        writer.IsBackground = true;
        writer.Start();
        int exitCode = 0;
        try
        {
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            MakeDpiAware();
            // Unknown arguments (the macOS --request-permission) are ignored:
            // Raw Input needs no permission prompt.
            using (CommandScreenshotWindow window = new CommandScreenshotWindow())
            {
                Emit("{\"type\":\"ready\"}");
                if (Array.IndexOf(args, "--check") < 0)
                {
                    IntPtr handle = window.Handle;
                    Thread parent = new Thread(delegate()
                    {
                        try
                        {
                            using (Stream input = Console.OpenStandardInput())
                                while (input.ReadByte() >= 0) { }
                        }
                        catch (IOException) { }
                        CommandScreenshotWindow.PostMessage(handle, 0x0010, IntPtr.Zero, IntPtr.Zero);
                    });
                    parent.IsBackground = true;
                    parent.Start();
                    Application.Run();
                }
            }
        }
        catch (Exception)
        {
            Emit("{\"type\":\"error\",\"code\":\"unavailable\"}");
            exitCode = 1;
        }
        Output.CompleteAdding();
        return writer.Join(1000) ? exitCode : 3;
    }
}
