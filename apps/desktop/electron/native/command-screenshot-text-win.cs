// Built by the C# compiler included with Windows' .NET Framework. One run per
// screenshot gesture, only when the user opted in to window text: it reads the
// text one window exposes through UI Automation and prints ONE JSON line,
// with the window's context: process, app name, title and, for a browser, the
// address bar's value. With --level site (a browser, before the sensitive-site
// question, at every level) it prints only the address bar's value. Passive
// and read-only: no window, no focus change, no scrolling, no input, and no
// pattern that acts. It only reads Current properties,
// TextPattern.DocumentRange.GetText and ValuePattern.Current.Value.
// A UIA call into a hung app cannot be cancelled in-process, so this runs in
// its own short-lived process that Hermes kills past its deadline, never in
// the resident Raw Input monitor. Built together with window-identity-win.cs.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

// What is known about the window before its text is read, so a read cut off
// at the deadline still reports it. Never built for a denied window.
internal sealed class WindowContext
{
    private readonly object gate = new object();
    private readonly string process, app, title;
    private string url;

    internal WindowContext(string process, string app, string title)
    {
        this.process = process;
        this.app = app;
        this.title = title;
    }

    // Set by the worker thread, read by the main thread at the deadline.
    internal string Url
    {
        get { lock (gate) return url; }
        set { lock (gate) url = value; }
    }

    internal string Json()
    {
        string address = Url;
        return "\"process\":" + CommandScreenshotText.Quote(process) +
            ",\"app\":" + CommandScreenshotText.Quote(app) +
            ",\"title\":" + CommandScreenshotText.Quote(title) +
            (address == null ? "" : ",\"url\":" + CommandScreenshotText.Quote(address));
    }
}

internal sealed class WindowTextCollector
{
    private readonly object gate = new object();
    private readonly StringBuilder text = new StringBuilder();
    private readonly HashSet<string> seen = new HashSet<string>(StringComparer.Ordinal);
    private readonly HashSet<string> targets = new HashSet<string>(StringComparer.Ordinal);
    private readonly List<string> links = new List<string>();

    internal void AddLink(string name, string url)
    {
        url = CommandScreenshotText.AddressUrl(url);
        if (url == null || !(url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
            url.StartsWith("http://", StringComparison.OrdinalIgnoreCase))) return;
        url = url.Split('#')[0];
        lock (gate)
        {
            if (links.Count >= 32 || !targets.Add(url)) return;
            if (name == null || name.Length > 260) name = "";
            links.Add("{\"name\":" + CommandScreenshotText.Quote(name) + ",\"url\":" + CommandScreenshotText.Quote(url) + "}");
        }
    }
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

    // Some of the window could not be read: the result is partial.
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

    // Always ok once the window is identified: no text (a hung, slow or
    // text-less app) is an empty body, and the context still goes out.
    internal string Result(WindowContext context, bool expired)
    {
        lock (gate)
        {
            string source = fromPattern && fromTree ? "mixed" : fromPattern ? "text-pattern" : fromTree ? "tree" : "none";
            return "{\"status\":\"ok\"," + context.Json() +
                (links.Count > 0 ? ",\"links\":[" + string.Join(",", links) + "]" : "") +
                ",\"text\":" + CommandScreenshotText.Quote(text.ToString()) +
                ",\"truncated\":" + (truncated ? "true" : "false") +
                ",\"partial\":" + (expired || failed ? "true" : "false") +
                ",\"source\":\"" + source + "\"}";
        }
    }
}

internal sealed class WindowTextWalker
{
    private const int MaxNodes = 5000;
    private const int MaxDepth = 64;
    private static readonly Condition PasswordCondition =
        new PropertyCondition(AutomationElement.IsPasswordProperty, true);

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

    // documentsOnly (a browser): collect inside Document elements only, so the
    // tab strip, toolbar and bookmark names never become page text.
    internal void Walk(AutomationElement root, bool documentsOnly)
    {
        nodes = 0;
        Visit(root, 0, !documentsOnly, false);
    }

    private static bool Collects(ControlType type)
    {
        return type == ControlType.Text || type == ControlType.Edit || type == ControlType.Document ||
            type == ControlType.ListItem || type == ControlType.DataItem;
    }

    // A document's whole text would include any password field inside it.
    private static bool HidesPassword(AutomationElement element)
    {
        return element.FindFirst(TreeScope.Descendants, PasswordCondition) != null;
    }

    // False stops the whole walk: node cap, deadline or max-chars.
    private bool Visit(AutomationElement element, int depth, bool collect, bool linksOnly)
    {
        if (nodes++ >= MaxNodes || Expired || collector.Full) return false;
        try
        {
            AutomationElement.AutomationElementInformation current = element.Current;
            // A password field and everything under it is never read.
            if (current.IsPassword) return true;
            ControlType type = current.ControlType;
            if (type == ControlType.TabItem || (depth > 0 && type == ControlType.Window)) return true;
            if (!collect && type == ControlType.Document && current.IsOffscreen) return true;
            if (type == ControlType.Document) collect = true;
            object pattern;
            if (collect && type == ControlType.Hyperlink && element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
                collector.AddLink(current.Name, ((ValuePattern)pattern).Current.Value);
            if (!linksOnly && collect && (type == ControlType.Document || type == ControlType.Edit) &&
                element.TryGetCurrentPattern(TextPattern.Pattern, out pattern) && !HidesPassword(element))
            {
                collector.Add(((TextPattern)pattern).DocumentRange.GetText(collector.Request), true);
                // The range covers descendant text, but not hyperlink destinations.
                linksOnly = true;
            }
            if (!linksOnly && collect && Collects(type))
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
        catch (Exception)
        {
            // E_FAIL and friends from one element: skip it, keep its siblings.
            collector.Fail();
            return true;
        }
        if (depth >= MaxDepth) return true;
        try
        {
            AutomationElement child = walker.GetFirstChild(element);
            while (child != null)
            {
                if (!Visit(child, depth + 1, collect, linksOnly)) return false;
                child = walker.GetNextSibling(child);
            }
        }
        catch (ElementNotAvailableException)
        {
            // This subtree changed under the walk; keep going with the rest.
        }
        catch (Exception)
        {
            collector.Fail();
        }
        return true;
    }
}

// The name deny-list's one rule, mirrored by isWindowNameDenied in
// command-screenshot-text.ts against the same samples: a value splits into
// words (runs of letters and digits; anything else separates), ASCII letters
// fold to lower case, and a name matches when one or more consecutive words
// joined spell the name's own words joined, alone or with a plural "s". A
// name marked "=" matches only when ALL the value's words joined spell it. So
// "Proton Pass", "ProtonPass" and "Proton-Pass" match Proton Pass,
// "Credentials" matches =Credential but "Managing credentials - GitHub" does
// not, and "Zookeeper" and "The Keeper" do not match =Keeper. Linear: no run
// grows past the longest name.
internal static class DeniedNames
{
    internal static List<string> Words(string value)
    {
        List<string> words = new List<string>();
        StringBuilder word = new StringBuilder();
        foreach (char c in value)
        {
            if (char.IsLetterOrDigit(c))
            {
                word.Append(c >= 'A' && c <= 'Z' ? (char)(c + 32) : c);
            }
            else if (word.Length > 0)
            {
                words.Add(word.ToString());
                word.Clear();
            }
        }
        if (word.Length > 0) words.Add(word.ToString());
        return words;
    }

    // --deny-names: comma-separated names, each in the form it is matched in. A
    // whole-value name keeps its "=", which no run of words can spell.
    internal static HashSet<string> Keys(string names)
    {
        HashSet<string> keys = new HashSet<string>(StringComparer.Ordinal);
        foreach (string name in names.Split(','))
        {
            string key = string.Concat(Words(name));
            if (key.Length > 0) keys.Add(name[0] == '=' ? "=" + key : key);
        }
        return keys;
    }

    private static bool IsKey(HashSet<string> keys, string key)
    {
        return keys.Contains(key) ||
            (key[key.Length - 1] == 's' && keys.Contains(key.Substring(0, key.Length - 1)));
    }

    internal static bool Matches(HashSet<string> keys, string value)
    {
        int longest = 0;
        foreach (string key in keys) longest = Math.Max(longest, key.Length);
        List<string> words = Words(value);
        if (IsKey(keys, "=" + string.Concat(words))) return true;
        for (int i = 0; i < words.Count; i++)
        {
            string joined = "";
            for (int j = i; j < words.Count && joined.Length <= longest; j++)
            {
                joined += words[j];
                if (IsKey(keys, joined)) return true;
            }
        }
        return false;
    }
}

internal static class CommandScreenshotText
{
    // Chromium builds its accessibility tree on the first UIA query.
    private const int ChromiumNearlyEmpty = 32;
    private const int ChromiumSettleMs = 300;
    private const int TitleMaxChars = 512;
    private const int UrlMaxChars = 2048;
    private const string ChromiumWindowClass = "Chrome_WidgetWin_1";
    private const string FirefoxWindowClass = "MozillaWindowClass";

    // For another process's window this reads the stored caption without
    // sending WM_GETTEXT, so a hung target cannot block it.
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder text, int capacity);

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

    // With a context the window is known (main still attaches it), only its text is not.
    private static string Unavailable(string reason, WindowContext context)
    {
        return "{\"status\":\"unavailable\",\"reason\":\"" + reason + "\"" +
            (context == null ? "" : "," + context.Json()) + "}";
    }

    // Never the title: it may name the vault entry that got the window denied.
    // "by" says which list matched (Denial), so Hermes can word its notice.
    internal static string Denied(WindowOwner owner, string by)
    {
        return "{\"status\":\"denied\",\"by\":\"" + by + "\",\"process\":" + Quote(owner.Process) +
            ",\"app\":" + Quote(owner.App) + "}";
    }

    // "process" for the hosted app's process for a UWP window, else "name" for
    // its title, app name or package id: a password manager in a browser tab
    // or a frame host window is denied too. Null: not denied.
    internal static string Denial(WindowOwner owner, string title, HashSet<string> processes, HashSet<string> names)
    {
        if (processes.Contains(owner.Process)) return "process";
        bool named = DeniedNames.Matches(names, title) || DeniedNames.Matches(names, owner.App) ||
            DeniedNames.Matches(names, owner.Aumid);
        return named ? "name" : null;
    }

    private static string Title(IntPtr window)
    {
        StringBuilder title = new StringBuilder(TitleMaxChars + 1);
        GetWindowText(window, title, title.Capacity);
        return title.ToString().Trim();
    }

    // The browser's address bar, found structurally by the top-level window
    // class: Chromium (Chrome, Edge, Brave, Helium, ...; an Electron app shares
    // the class but has no omnibox) or Firefox and its forks. Null: no browser.
    private static AutomationElement AddressBar(AutomationElement root, string windowClass)
    {
        Condition bar;
        if (windowClass == ChromiumWindowClass)
            bar = new PropertyCondition(AutomationElement.ClassNameProperty, "OmniboxViewViews");
        else if (windowClass == FirefoxWindowClass)
            bar = new PropertyCondition(AutomationElement.AutomationIdProperty, "urlbar-input");
        else
            return null;
        return root.FindFirst(TreeScope.Descendants,
            new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit), bar));
    }

    // The address bar's value as shown (it may lack a scheme), or null. Typed
    // search text, which has whitespace, and anything implausibly long is no URL.
    internal static string AddressUrl(string value)
    {
        if (value == null) return null;
        value = value.Trim();
        if (value.Length == 0 || value.Length > UrlMaxChars) return null;
        foreach (char c in value)
            if (char.IsWhiteSpace(c) || char.IsControl(c)) return null;
        return value;
    }

    private static string AddressValue(AutomationElement bar)
    {
        object pattern;
        return bar.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)
            ? AddressUrl(((ValuePattern)pattern).Current.Value)
            : null;
    }

    private static void Extract(IntPtr window, string windowClass, WindowContext context,
        WindowTextCollector collector, WindowTextWalker walker, bool infoOnly)
    {
        try
        {
            AutomationElement root = AutomationElement.FromHandle(window);
            bool browser = false;
            try
            {
                AutomationElement bar = AddressBar(root, windowClass);
                if (bar != null && !bar.Current.IsPassword)
                {
                    browser = true;
                    context.Url = AddressValue(bar);
                }
            }
            catch (Exception)
            {
                // Only the URL is lost; the window is still read as a whole.
            }
            if (infoOnly) return;
            walker.Walk(root, browser);
            if (collector.Length < ChromiumNearlyEmpty && !walker.Expired &&
                windowClass.StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal))
            {
                Thread.Sleep(ChromiumSettleMs);
                if (!walker.Expired) walker.Walk(root, browser);
            }
        }
        catch (Exception)
        {
            // ElementNotAvailableException, COMException, a dead target: keep
            // what was read and report it as partial.
            collector.Fail();
        }
    }

    // Time this process already spent before Run: the CLR start and loading
    // the UI Automation assemblies count against Hermes's deadline too.
    private static long SinceStart()
    {
        try
        {
            return Math.Max(0L, (long)(DateTime.Now - Process.GetCurrentProcess().StartTime).TotalMilliseconds);
        }
        catch (Exception)
        {
            return 0L;
        }
    }

    // --level site: only the address bar's value, so Hermes can tell a
    // sensitive site before it asks. No title, no tree walk, no text; no "url"
    // when the window has no address bar or it could not be read in time.
    private static string SiteUrl(IntPtr window, string windowClass, long left)
    {
        if (windowClass != ChromiumWindowClass && windowClass != FirefoxWindowClass) return Site(null);
        string[] url = new string[1];
        Thread worker = new Thread(delegate()
        {
            try
            {
                AutomationElement bar = AddressBar(AutomationElement.FromHandle(window), windowClass);
                if (bar != null && !bar.Current.IsPassword) url[0] = AddressValue(bar);
            }
            catch (Exception)
            {
                // ElementNotAvailableException, COMException, a dead target: no URL.
            }
        });
        worker.SetApartmentState(ApartmentState.MTA);
        worker.IsBackground = true;
        worker.Start();
        return Site(worker.Join((int)Math.Max(0, left)) ? url[0] : null);
    }

    internal static string Site(string url)
    {
        return "{\"status\":\"site\"" + (url == null ? "" : ",\"url\":" + Quote(url)) + "}";
    }

    private static string Run(IntPtr window, int maxChars, int timeoutMs, HashSet<string> deny, HashSet<string> denyNames,
        bool infoOnly, bool siteOnly, string[] identity)
    {
        Stopwatch clock = Stopwatch.StartNew();
        long budget = timeoutMs - SinceStart();
        WindowOwner owner;
        WindowLookup lookup = WindowIdentity.Identify(window, out owner);
        if (lookup == WindowLookup.NoWindow) return Unavailable("no-window", null);
        // An unidentifiable process cannot be checked against the deny list.
        if (lookup == WindowLookup.Unidentified) return Unavailable("elevated", null);
        // The exact window the gesture approved, never a later one of the same app.
        if (identity != null && !WindowIdentity.Matches(window, identity[0], identity[1], identity[2]))
            return Unavailable("no-window", null);

        // Before any UIA call and before the title leaves: a denied app's tree
        // is never touched, and its title (an entry name) never leaves this process.
        string by = Denial(owner, "", deny, denyNames);
        if (by != null) return Denied(owner, by);
        string title = Title(window);
        by = Denial(owner, title, deny, denyNames);
        if (by != null) return Denied(owner, by);
        // A site probe reports no context: the title only ever served the deny check.
        WindowContext context = siteOnly ? null : new WindowContext(owner.Process, owner.App, title);
        // A UWP app that is suspended or minimised: identified by name only, and its text is not read.
        if (owner.Process == WindowIdentity.FrameHostProcess) return Unavailable("frame-host", context);
        if (!WindowIdentity.SelfElevated() && owner.Elevated != false) return Unavailable("elevated", context);

        string windowClass = WindowIdentity.ClassName(window);
        if (siteOnly) return SiteUrl(window, windowClass, budget - clock.ElapsedMilliseconds);
        WindowTextCollector collector = new WindowTextCollector(maxChars);
        WindowTextWalker walker = new WindowTextWalker(collector, clock, budget);
        Thread worker = new Thread(delegate() { Extract(window, windowClass, context, collector, walker, infoOnly); });
        worker.SetApartmentState(ApartmentState.MTA);
        worker.IsBackground = true;
        worker.Start();
        long left = budget - clock.ElapsedMilliseconds;
        bool finished = worker.Join((int)Math.Max(0, left));
        return collector.Result(context, !finished);
    }

    private static int Usage(string message)
    {
        Console.Error.WriteLine(message);
        Console.Error.WriteLine(
            "Usage: command-screenshot-text.exe --dump-text <hwnd> [--level site|info|full] [--identity pid,ownerPid,exe]" +
            " [--max-chars N] [--timeout-ms N] [--deny a.exe,b.exe] [--deny-names \"Name One,Name Two\"]");
        return 2;
    }

    // Exit 0 with one JSON line, or 2 with usage on stderr for bad arguments.
    [MTAThread]
    private static int Main(string[] args)
    {
        long window = 0;
        bool hasWindow = false;
        bool infoOnly = false;
        bool siteOnly = false;
        string[] identity = null;
        int maxChars = 200000;
        int timeoutMs = 1500;
        HashSet<string> deny = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        HashSet<string> denyNames = new HashSet<string>(StringComparer.Ordinal);
        for (int i = 0; i < args.Length; i++)
        {
            string value = i + 1 < args.Length ? args[i + 1] : null;
            if (value == null) return Usage("Missing value for " + args[i]);
            switch (args[i])
            {
                case "--level":
                    if (value != "site" && value != "info" && value != "full") return Usage("Bad context level");
                    infoOnly = value == "info";
                    siteOnly = value == "site";
                    break;
                case "--identity":
                    identity = value.Split(',');
                    if (identity.Length != 3) return Usage("Bad identity");
                    break;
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
                case "--deny-names":
                    denyNames.UnionWith(DeniedNames.Keys(value));
                    break;
                default:
                    return Usage("Unknown argument: " + args[i]);
            }
            i++;
        }
        if (!hasWindow) return Usage("--dump-text <hwnd> is required");

        string line = Run(new IntPtr(window), maxChars, timeoutMs, deny, denyNames, infoOnly, siteOnly, identity);
        Console.Out.Write(line + "\n");
        Console.Out.Flush();
        // A worker stuck in a UIA call into a hung app must not hold the exit.
        Environment.Exit(0);
        return 0;
    }
}
