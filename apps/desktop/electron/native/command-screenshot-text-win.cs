// Built by the C# compiler included with Windows' .NET Framework. One run per
// screenshot gesture, only when the user opted in to window text: it reads the
// text one window exposes through UI Automation and prints ONE JSON line.
// Passive and read-only: no window, no focus change, no scrolling, no input,
// and no pattern that acts. It only reads Current properties,
// TextPattern.DocumentRange.GetText and ValuePattern.Current.Value.
// A UIA call into a hung app cannot be cancelled in-process, so this runs in
// its own short-lived process that Hermes kills past its deadline, never in
// the resident Raw Input monitor.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

internal sealed class WindowTextCollector
{
    private readonly object gate = new object();
    private readonly StringBuilder text = new StringBuilder();
    private readonly HashSet<string> seen = new HashSet<string>(StringComparer.Ordinal);
    private readonly int maxChars;
    private bool truncated, fromPattern, fromTree, failed;

    internal WindowTextCollector(int maxChars)
    {
        this.maxChars = maxChars;
    }

    internal bool Full
    {
        get { lock (gate) return truncated; }
    }

    // One more than what still fits, so an over-long document reads as truncated.
    internal int Request
    {
        get { lock (gate) return Math.Max(1, maxChars - text.Length) + 1; }
    }

    internal int Length
    {
        get { lock (gate) return text.Length; }
    }

    internal void Fail()
    {
        lock (gate) failed = true;
    }

    // Trimmed, exact duplicates dropped, joined by "\n" in document order.
    internal void Add(string value, bool pattern)
    {
        if (value == null) return;
        value = value.Trim();
        if (value.Length == 0) return;
        lock (gate)
        {
            if (truncated || !seen.Add(value)) return;
            int separator = text.Length > 0 ? 1 : 0;
            int room = maxChars - text.Length - separator;
            int take = Math.Min(value.Length, Math.Max(room, 0));
            // Never split a surrogate pair at the cut.
            if (take > 0 && take < value.Length && char.IsHighSurrogate(value[take - 1])) take--;
            if (take < value.Length) truncated = true;
            if (take == 0) return;
            if (separator == 1) text.Append('\n');
            text.Append(value, 0, take);
            if (pattern) fromPattern = true;
            else fromTree = true;
        }
    }

    internal string Result(string process, string app, bool partial)
    {
        lock (gate)
        {
            // Nothing by the deadline is a hung or slow app, not an empty window.
            if (text.Length == 0 && (partial || failed))
                return "{\"status\":\"unavailable\",\"reason\":\"" + (partial ? "timeout" : "uia-error") +
                    "\",\"process\":" + CommandScreenshotText.Quote(process) + "}";
            if (text.Length == 0)
                return "{\"status\":\"empty\",\"process\":" + CommandScreenshotText.Quote(process) +
                    ",\"app\":" + CommandScreenshotText.Quote(app) + "}";
            string source = fromPattern && fromTree ? "mixed" : fromPattern ? "text-pattern" : "tree";
            return "{\"status\":\"ok\",\"process\":" + CommandScreenshotText.Quote(process) +
                ",\"app\":" + CommandScreenshotText.Quote(app) +
                ",\"text\":" + CommandScreenshotText.Quote(text.ToString()) +
                ",\"truncated\":" + (truncated ? "true" : "false") +
                ",\"partial\":" + (partial ? "true" : "false") +
                ",\"source\":\"" + source + "\"}";
        }
    }
}

internal sealed class WindowTextWalker
{
    private const int MaxNodes = 5000;
    private const int MaxDepth = 64;

    private readonly WindowTextCollector collector;
    private readonly Stopwatch clock;
    private readonly long deadline;
    private readonly TreeWalker walker = TreeWalker.ControlViewWalker;
    private int nodes;

    internal WindowTextWalker(WindowTextCollector collector, Stopwatch clock, long deadline)
    {
        this.collector = collector;
        this.clock = clock;
        this.deadline = deadline;
    }

    internal bool Expired
    {
        get { return clock.ElapsedMilliseconds >= deadline; }
    }

    internal void Walk(AutomationElement root)
    {
        nodes = 0;
        Visit(root, 0);
    }

    private static bool Collects(ControlType type)
    {
        return type == ControlType.Text || type == ControlType.Edit || type == ControlType.Document ||
            type == ControlType.ListItem || type == ControlType.DataItem;
    }

    // False stops the whole walk: node cap, deadline or max-chars.
    private bool Visit(AutomationElement element, int depth)
    {
        if (nodes++ >= MaxNodes || Expired || collector.Full) return false;
        try
        {
            AutomationElement.AutomationElementInformation current = element.Current;
            // A password field and everything under it is never read.
            if (current.IsPassword) return true;
            ControlType type = current.ControlType;
            object pattern;
            if ((type == ControlType.Document || type == ControlType.Edit) &&
                element.TryGetCurrentPattern(TextPattern.Pattern, out pattern))
            {
                collector.Add(((TextPattern)pattern).DocumentRange.GetText(collector.Request), true);
                return !collector.Full;
            }
            if (Collects(type))
            {
                collector.Add(current.Name, false);
                if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
                    collector.Add(((ValuePattern)pattern).Current.Value, false);
            }
        }
        catch (ElementNotAvailableException)
        {
            // The element went away mid-walk; its siblings may still be there.
            return true;
        }
        if (depth >= MaxDepth) return true;
        try
        {
            AutomationElement child = walker.GetFirstChild(element);
            while (child != null)
            {
                if (!Visit(child, depth + 1)) return false;
                child = walker.GetNextSibling(child);
            }
        }
        catch (ElementNotAvailableException)
        {
            // This subtree changed under the walk; keep going with the rest.
        }
        return true;
    }
}

internal static class CommandScreenshotText
{
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private const uint TokenQuery = 0x0008;
    private const int TokenElevation = 20;
    private const int AccessDenied = 5;
    // Chromium builds its accessibility tree on the first UIA query.
    private const int ChromiumNearlyEmpty = 32;
    private const int ChromiumSettleMs = 300;

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "QueryFullProcessImageNameW")]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr token, int infoClass, out int info, int length, out int returned);

    // Pure ASCII whatever the console code page: '"', '\\' and every char
    // outside 0x20..0x7E become escapes, so lone surrogates survive too.
    internal static string Quote(string value)
    {
        StringBuilder json = new StringBuilder(value.Length + 2);
        json.Append('"');
        foreach (char c in value)
        {
            if (c == '"') json.Append("\\\"");
            else if (c == '\\') json.Append("\\\\");
            else if (c < 0x20 || c >= 0x7F) json.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
            else json.Append(c);
        }
        return json.Append('"').ToString();
    }

    internal static bool TryParseWindow(string value, out long window)
    {
        bool hex = value.StartsWith("0x", StringComparison.OrdinalIgnoreCase);
        bool parsed = hex
            ? long.TryParse(value.Substring(2), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out window)
            : long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out window);
        return parsed && window > 0 && window <= 0xffffffffL;
    }

    private static bool TryParseCount(string value, int max, out int count)
    {
        return int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out count) && count > 0 && count <= max;
    }

    private static string Unavailable(string reason, string process)
    {
        return "{\"status\":\"unavailable\",\"reason\":\"" + reason + "\"" +
            (process == null ? "" : ",\"process\":" + Quote(process)) + "}";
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

    private static string ClassName(IntPtr window)
    {
        StringBuilder name = new StringBuilder(256);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    private static void Extract(IntPtr window, WindowTextCollector collector, WindowTextWalker walker)
    {
        try
        {
            AutomationElement root = AutomationElement.FromHandle(window);
            walker.Walk(root);
            if (collector.Length < ChromiumNearlyEmpty && !walker.Expired &&
                ClassName(window).StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal))
            {
                Thread.Sleep(ChromiumSettleMs);
                if (!walker.Expired) walker.Walk(root);
            }
        }
        catch (Exception)
        {
            // ElementNotAvailableException, COMException, a dead target: keep
            // what was read, or report uia-error when nothing was.
            collector.Fail();
        }
    }

    private static string Run(IntPtr window, int maxChars, int timeoutMs, HashSet<string> deny)
    {
        Stopwatch clock = Stopwatch.StartNew();
        uint pid;
        if (!IsWindow(window) || GetWindowThreadProcessId(window, out pid) == 0 || pid == 0)
            return Unavailable("no-window", null);

        // An unidentifiable process cannot be checked against the deny list,
        // and only a higher-privilege process refuses the limited query.
        IntPtr handle = OpenProcess(ProcessQueryLimitedInformation, false, pid);
        if (handle == IntPtr.Zero) return Unavailable("elevated", null);
        string path;
        bool? elevated;
        try
        {
            StringBuilder name = new StringBuilder(1024);
            uint size = (uint)name.Capacity;
            if (!QueryFullProcessImageName(handle, 0, name, ref size)) return Unavailable("elevated", null);
            path = name.ToString();
            elevated = Elevated(handle);
        }
        finally
        {
            CloseHandle(handle);
        }

        string process = Path.GetFileName(path).ToLowerInvariant();
        string app = AppName(path);
        // Before any UIA call: a denied app's tree is never touched.
        if (deny.Contains(process))
            return "{\"status\":\"denied\",\"process\":" + Quote(process) + ",\"app\":" + Quote(app) + "}";
        if (process == "applicationframehost.exe") return Unavailable("frame-host", process);
        if (Elevated(GetCurrentProcess()) != true && elevated != false) return Unavailable("elevated", process);

        WindowTextCollector collector = new WindowTextCollector(maxChars);
        WindowTextWalker walker = new WindowTextWalker(collector, clock, timeoutMs);
        Thread worker = new Thread(delegate() { Extract(window, collector, walker); });
        worker.SetApartmentState(ApartmentState.MTA);
        worker.IsBackground = true;
        worker.Start();
        long left = timeoutMs - clock.ElapsedMilliseconds;
        bool finished = worker.Join((int)Math.Max(0, left));
        return collector.Result(process, app, !finished);
    }

    private static int Usage(string message)
    {
        Console.Error.WriteLine(message);
        Console.Error.WriteLine(
            "Usage: command-screenshot-text.exe --dump-text <hwnd> [--max-chars N] [--timeout-ms N] [--deny a.exe,b.exe]");
        return 2;
    }

    // Exit 0 with one JSON line, or 2 with usage on stderr for bad arguments.
    [MTAThread]
    private static int Main(string[] args)
    {
        long window = 0;
        bool hasWindow = false;
        int maxChars = 200000;
        int timeoutMs = 1500;
        HashSet<string> deny = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < args.Length; i++)
        {
            string value = i + 1 < args.Length ? args[i + 1] : null;
            if (value == null) return Usage("Missing value for " + args[i]);
            switch (args[i])
            {
                case "--dump-text":
                    if (!TryParseWindow(value, out window)) return Usage("Bad window handle: " + value);
                    hasWindow = true;
                    break;
                case "--max-chars":
                    if (!TryParseCount(value, 10000000, out maxChars)) return Usage("Bad --max-chars: " + value);
                    break;
                case "--timeout-ms":
                    if (!TryParseCount(value, 60000, out timeoutMs)) return Usage("Bad --timeout-ms: " + value);
                    break;
                case "--deny":
                    foreach (string name in value.Split(','))
                        if (name.Trim().Length > 0) deny.Add(name.Trim());
                    break;
                default:
                    return Usage("Unknown argument: " + args[i]);
            }
            i++;
        }
        if (!hasWindow) return Usage("--dump-text <hwnd> is required");

        string line = Run(new IntPtr(window), maxChars, timeoutMs, deny);
        Console.Out.Write(line + "\n");
        Console.Out.Flush();
        // A worker stuck in a UIA call into a hung app must not hold the exit.
        Environment.Exit(0);
        return 0;
    }
}
