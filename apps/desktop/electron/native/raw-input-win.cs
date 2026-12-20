// Raw Input plumbing shared by the Windows gesture helpers (the appshot chord
// and the HUD modifier tap), each still its own process so either can stop
// without the other. Raw Input is passive: no hooks, event suppression, input
// injection, or recorded characters. This file owns the message-only window,
// key normalisation and the bounded stdout protocol; each helper keeps its own
// gesture, clock and output lines behind IRawInputListener.
using System;
using System.Collections.Concurrent;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// Every call arrives on the window's thread, inside the WM_INPUT that carried
// it, so GetMessageTime() is that input's time.
internal interface IRawInputListener
{
    // key: a left/right code (VK_LSHIFT..VK_RMENU), never the generic Shift/Ctrl/Alt.
    void Key(int key, bool down, bool synthetic);
    // RAWMOUSE.usButtonFlags; 0 for a bare move.
    void Mouse(int buttonFlags);
    // At start and after a device change: re-read which keys are down.
    void Resync();
}

internal static class RawInput
{
    internal const int LeftShift = 0xA0, RightShift = 0xA1, LeftCtrl = 0xA2, RightCtrl = 0xA3;
    internal const int LeftAlt = 0xA4, RightAlt = 0xA5;
    private const int Shift = 0x10, Ctrl = 0x11, Alt = 0x12;
    // RI_KEY_BREAK, RI_KEY_E0.
    private const int Break = 1, E0 = 2;
    private const int CtrlScanCode = 0x1D, RightShiftScanCode = 0x36;
    // Button 1-5 down (0x1, 0x4, 0x10, 0x40, 0x100), wheel (0x400), horizontal wheel (0x800).
    private const int PressOrWheelFlags = 0xD55;
    // VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2: button bit i is Raw Input's button i+1.
    private static readonly int[] ButtonKeys = { 0x01, 0x02, 0x04, 0x05, 0x06 };

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);

    // Raw Input reports the generic VK_SHIFT/VK_CONTROL/VK_MENU; the scan code
    // and E0 flag tell left from right. A real Ctrl key always has scan code
    // exactly 0x1D (Right Ctrl adds E0). Anything else on VK_CONTROL is AltGr's
    // synthetic half: 0x21D, or (seen on de-DE) Right Alt's 0x38 plus E0, which
    // would otherwise read as Right Ctrl. It is reported as a synthetic Left Ctrl.
    // False: not a key a gesture tracks.
    internal static bool NormalizeKey(int makeCode, int flags, int vkey, out int key, out bool down, out bool synthetic)
    {
        bool extended = (flags & E0) != 0;
        synthetic = vkey == Ctrl && makeCode != CtrlScanCode;
        down = (flags & Break) == 0;
        key = vkey;
        if (vkey == Ctrl) key = extended && !synthetic ? RightCtrl : LeftCtrl;
        else if (vkey == Alt) key = extended ? RightAlt : LeftAlt;
        else if (vkey == Shift) key = makeCode == RightShiftScanCode ? RightShift : LeftShift;
        return key >= 8 && key < 255;
    }

    // A bare move is not one; a release only ends a press that already counted.
    internal static bool PressOrWheel(int buttonFlags)
    {
        return (buttonFlags & PressOrWheelFlags) != 0;
    }

    // Folds a mouse event into the set of held buttons (bit i: button i+1).
    internal static uint Buttons(uint held, int buttonFlags)
    {
        for (int i = 0; i < ButtonKeys.Length; i++)
        {
            if ((buttonFlags & (1 << (2 * i))) != 0) held |= 1u << i;
            if ((buttonFlags & (2 << (2 * i))) != 0) held &= ~(1u << i);
        }
        return held;
    }

    internal static uint HeldButtons()
    {
        uint held = 0;
        for (int i = 0; i < ButtonKeys.Length; i++)
            if (IsKeyDown(ButtonKeys[i])) held |= 1u << i;
        return held;
    }

    internal static bool IsKeyDown(int key)
    {
        return (GetAsyncKeyState(key) & 0x8000) != 0;
    }
}

internal sealed class RawInputWindow : NativeWindow, IDisposable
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

    private const int WmClose = 0x0010, WmInputDeviceChange = 0x00FE, WmInput = 0x00FF;
    // RIDEV_INPUTSINK: input while another app is in front. RIDEV_DEVNOTIFY: WM_INPUT_DEVICE_CHANGE.
    private const uint InputSink = 0x100, DevNotify = 0x2000;
    private const uint RidInput = 0x10000003;
    private const uint TypeMouse = 0, TypeKeyboard = 1;
    // RAWMOUSE and RAWKEYBOARD sizes; the 64-byte buffer holds either after a 64-bit header.
    private const int MouseSize = 24, KeyboardSize = 16;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterRawInputDevices(RawDevice[] devices, uint count, uint size);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint GetRawInputData(IntPtr input, uint command, IntPtr data, ref uint size, uint headerSize);
    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    private readonly IRawInputListener listener;
    private readonly IntPtr buffer = Marshal.AllocHGlobal(64);
    private readonly int headerSize = Marshal.SizeOf(typeof(RawHeader));

    internal RawInputWindow(string caption, IRawInputListener listener)
    {
        this.listener = listener;
        // HWND_MESSAGE: never shown, never focused.
        CreateHandle(new CreateParams { Caption = caption, Parent = new IntPtr(-3) });
        RawDevice[] devices = {
            new RawDevice { Page = 1, Usage = 6, Flags = InputSink | DevNotify, Target = Handle },
            new RawDevice { Page = 1, Usage = 2, Flags = InputSink | DevNotify, Target = Handle }
        };
        if (!RegisterRawInputDevices(devices, 2, (uint)Marshal.SizeOf(typeof(RawDevice))))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        listener.Resync();
    }

    // Safe from any thread: ends the message loop on the window's own.
    internal static void Close(IntPtr window)
    {
        PostMessage(window, WmClose, IntPtr.Zero, IntPtr.Zero);
    }

    private void ReadInput(IntPtr input)
    {
        uint size = 64;
        uint read = GetRawInputData(input, RidInput, buffer, ref size, (uint)headerSize);
        if (read == uint.MaxValue || read < headerSize)
        {
            RawInputMonitor.Emit(RawInputMonitor.Unavailable);
            Application.ExitThread();
            return;
        }
        uint type = (uint)Marshal.ReadInt32(buffer);
        IntPtr data = IntPtr.Add(buffer, headerSize);
        if (type == TypeMouse && read >= headerSize + MouseSize)
        {
            listener.Mouse((ushort)Marshal.ReadInt16(data, 4));
            return;
        }
        if (type != TypeKeyboard || read < headerSize + KeyboardSize) return;
        int key;
        bool down, synthetic;
        // RAWKEYBOARD: MakeCode at 0, Flags at 2, VKey at 6.
        if (RawInput.NormalizeKey((ushort)Marshal.ReadInt16(data), (ushort)Marshal.ReadInt16(data, 2),
                (ushort)Marshal.ReadInt16(data, 6), out key, out down, out synthetic))
            listener.Key(key, down, synthetic);
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == WmInput) ReadInput(message.LParam);
        else if (message.Msg == WmInputDeviceChange) listener.Resync();
        else if (message.Msg == WmClose)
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

internal static class RawInputMonitor
{
    internal const string Unavailable = "{\"type\":\"error\",\"code\":\"unavailable\"}";

    // Pipe writes never block the input loop, and a stalled parent cannot grow
    // an unbounded queue. Stdin EOF tears down Raw Input registration on exit.
    private static readonly BlockingCollection<string> Output = new BlockingCollection<string>(16);

    internal static void Emit(string message)
    {
        if (!Output.TryAdd(message)) Environment.Exit(3);
    }

    // Prints "ready" once input is registered, then serves until stdin closes.
    // --check exits right after "ready". Unknown arguments (the macOS
    // --request-permission) are ignored: Raw Input needs no permission prompt.
    // createListener runs inside the error handling, before the window exists.
    internal static int Run(string[] args, string caption, Func<IRawInputListener> createListener)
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
            using (RawInputWindow window = new RawInputWindow(caption, createListener()))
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
                        RawInputWindow.Close(handle);
                    });
                    parent.IsBackground = true;
                    parent.Start();
                    Application.Run();
                }
            }
        }
        catch (Exception)
        {
            Emit(Unavailable);
            exitCode = 1;
        }
        Output.CompleteAdding();
        return writer.Join(1000) ? exitCode : 3;
    }
}
