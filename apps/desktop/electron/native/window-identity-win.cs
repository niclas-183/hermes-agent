// Who owns a top-level window: its process (for ApplicationFrameHost, the UWP
// app it hosts), display name, elevation and package identity, and whether that
// app keeps the window out of screenshots. Shared by the
// Windows screenshot helpers, so every deny check sees the same app. It reads
// no window content and opens processes with PROCESS_QUERY_LIMITED_INFORMATION
// only, so it never blocks on a hung target.
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal enum WindowLookup
{
    Found,
    NoWindow,
    // A higher-privilege process refuses even the limited query, so nothing
    // about it can be checked against a deny list.
    Unidentified
}

internal sealed class WindowOwner
{
    internal readonly uint Pid;
    // The lower-case file name of the executable, e.g. "notepad.exe".
    internal readonly string Process;
    // FileDescription, else the executable's stem.
    internal readonly string App;
    // Null: the token could not be read for lack of access.
    internal readonly bool? Elevated;
    // "PackageFamilyName!AppId" of a packaged app, else "".
    internal readonly string Aumid;

    internal WindowOwner(uint pid, string process, string app, bool? elevated, string aumid)
    {
        Pid = pid;
        Process = process;
        App = app;
        Elevated = elevated;
        Aumid = aumid;
    }
}

internal static class WindowIdentity
{
    internal const string FrameHostProcess = "applicationframehost.exe";
    private const string CoreWindowClass = "Windows.UI.Core.CoreWindow";
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private const uint TokenQuery = 0x0008;
    private const int TokenElevation = 20;
    private const int AccessDenied = 5;
    // APPLICATION_USER_MODEL_ID_MAX_LENGTH, without the terminating null.
    private const int AumidMaxChars = 130;
    // WDA_NONE. The others are WDA_MONITOR (0x1) and WDA_EXCLUDEFROMCAPTURE (0x11).
    private const uint NoAffinity = 0;

    private delegate bool ChildWindowCallback(IntPtr window, IntPtr parameter);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll")]
    private static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
    [DllImport("user32.dll")]
    private static extern bool EnumChildWindows(IntPtr parent, ChildWindowCallback callback, IntPtr parameter);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "QueryFullProcessImageNameW")]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetApplicationUserModelId(IntPtr process, ref uint length, StringBuilder id);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr token, int infoClass, out int info, int length, out int returned);

    // A frame host window whose hosted app was not found (suspended or
    // minimised) keeps the frame host as its owner.
    internal static WindowLookup Identify(IntPtr window, out WindowOwner owner)
    {
        owner = null;
        uint pid;
        if (!IsWindow(window) || GetWindowThreadProcessId(window, out pid) == 0 || pid == 0)
            return WindowLookup.NoWindow;
        owner = Owner(pid);
        if (owner != null && owner.Process == FrameHostProcess)
        {
            uint hosted = HostedPid(window, pid);
            // A hosted app that refuses the query is unidentified, never the frame host.
            if (hosted != 0) owner = Owner(hosted);
        }
        return owner == null ? WindowLookup.Unidentified : WindowLookup.Found;
    }

    internal static bool Matches(IntPtr window, string pid, string ownerPid, string process)
    {
        WindowOwner owner;
        uint frame;
        return GetWindowThreadProcessId(window, out frame) != 0 && frame.ToString(CultureInfo.InvariantCulture) == pid &&
            Identify(window, out owner) == WindowLookup.Found && owner.Pid.ToString(CultureInfo.InvariantCulture) == ownerPid &&
            owner.Process == process && process != FrameHostProcess;
    }

    // UI Automation from a process that is not elevated cannot read an elevated window.
    internal static bool SelfElevated()
    {
        return Elevated(GetCurrentProcess()) == true;
    }

    // Whether the app blocks screenshots of this top-level window (SetWindowDisplayAffinity), now. False
    // when Windows cannot say: unknown, not protected.
    internal static bool Protected(IntPtr window)
    {
        uint affinity;
        return GetWindowDisplayAffinity(window, out affinity) && affinity != NoAffinity;
    }

    internal static string ClassName(IntPtr window)
    {
        StringBuilder name = new StringBuilder(256);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    private static WindowOwner Owner(uint pid)
    {
        IntPtr handle = OpenProcess(ProcessQueryLimitedInformation, false, pid);
        if (handle == IntPtr.Zero) return null;
        string path, aumid;
        bool? elevated;
        try
        {
            StringBuilder name = new StringBuilder(1024);
            uint size = (uint)name.Capacity;
            if (!QueryFullProcessImageName(handle, 0, name, ref size)) return null;
            path = name.ToString();
            elevated = Elevated(handle);
            aumid = Aumid(handle);
        }
        finally
        {
            CloseHandle(handle);
        }
        return new WindowOwner(pid, Path.GetFileName(path).ToLowerInvariant(), AppName(path), elevated, aumid);
    }

    // A running UWP app draws into a CoreWindow of its own process, parented to
    // the frame host's window; suspended or minimised, it leaves the frame. 0: none.
    private static uint HostedPid(IntPtr frame, uint framePid)
    {
        uint hosted = 0;
        EnumChildWindows(frame, delegate(IntPtr child, IntPtr parameter)
        {
            uint pid;
            if (ClassName(child) != CoreWindowClass || GetWindowThreadProcessId(child, out pid) == 0 ||
                pid == 0 || pid == framePid)
                return true;
            hosted = pid;
            return false;
        }, IntPtr.Zero);
        return hosted;
    }

    // True: the token says elevated. False: not elevated, or unknown for a
    // reason other than access denied. Null: access denied.
    private static bool? Elevated(IntPtr process)
    {
        IntPtr token;
        if (!OpenProcessToken(process, TokenQuery, out token))
            return Marshal.GetLastWin32Error() == AccessDenied ? (bool?)null : false;
        try
        {
            int elevated, returned;
            if (!GetTokenInformation(token, TokenElevation, out elevated, 4, out returned))
                return Marshal.GetLastWin32Error() == AccessDenied ? (bool?)null : false;
            return elevated != 0;
        }
        finally
        {
            CloseHandle(token);
        }
    }

    // An unpackaged process answers APPMODEL_ERROR_NO_APPLICATION; that, and
    // any other error, is "".
    private static string Aumid(IntPtr process)
    {
        StringBuilder id = new StringBuilder(AumidMaxChars + 1);
        uint length = (uint)id.Capacity;
        return GetApplicationUserModelId(process, ref length, id) == 0 ? id.ToString() : "";
    }

    private static string AppName(string path)
    {
        try
        {
            string description = FileVersionInfo.GetVersionInfo(path).FileDescription;
            if (!string.IsNullOrWhiteSpace(description)) return description.Trim();
        }
        catch (FileNotFoundException) { }
        return Path.GetFileNameWithoutExtension(path);
    }
}
