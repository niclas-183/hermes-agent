// Checks command-screenshot-text-win.cs's JSON escaper, window-handle parser,
// address-bar URL checks, result line, what makes a read partial, deny checks and its refusal of a window that blocks screenshots. Built with /main:CommandScreenshotTextTest and run on
// Windows by command-screenshot-text-native.test.ts with the in-box csc, which passes the shared
// denied-names.samples.tsv and WINDOW_TEXT_DENIED_NAME_RULES as its two arguments.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

internal static class CommandScreenshotTextTest
{
    private static readonly HashSet<string> NoProcesses = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

    private static readonly List<string> Failures = new List<string>();

    private static void Expect(string name, string actual, string expected)
    {
        if (actual != expected) Failures.Add(name + ": expected " + expected + ", got " + actual);
    }

    private static string Window(string value)
    {
        long window;
        return CommandScreenshotText.TryParseWindow(value, out window) ? window.ToString() : "invalid";
    }

    private static string Url(string value)
    {
        string url = AddressBar.Url(value);
        return url == null ? "omitted" : url;
    }

    private static void ExpectHostOnly()
    {
        foreach (string bar in new string[] { "youtube.com", "youtube.com/", "https://youtube.com", "http://youtube.com:8080/",
            "localhost:5173", "m\u00fcller.de" })
            Expect("only a host: " + bar, AddressBar.HostOnly(bar) ? "host" : "more", "host");
        foreach (string bar in new string[] { null, "", "/", "youtube.com/watch", "youtube.com?v=abc", "youtube.com#top", "youtube.com//",
            "user@youtube.com", "youtube.com\\", "youtube.com:", "youtube.com:123456", "youtube.com\n", "chrome://settings", "about:blank" })
            Expect("no plain host: " + bar, AddressBar.HostOnly(bar) ? "host" : "more", "more");
        Expect("Chromium shortens", AddressBar.Shortened(AddressBar.ChromiumWindowClass, "youtube.com") ? "yes" : "no", "yes");
        Expect("Chromium shows all", AddressBar.Shortened(AddressBar.ChromiumWindowClass, "youtube.com/watch") ? "yes" : "no", "no");
        Expect("Firefox never shortens", AddressBar.Shortened(AddressBar.FirefoxWindowClass, "youtube.com") ? "yes" : "no", "no");
    }

    // The same table command-screenshot-text.test.ts checks isWindowNameDenied against.
    private static void ExpectSharedSamples(string samples, HashSet<string> names)
    {
        foreach (string line in File.ReadAllLines(samples, Encoding.UTF8))
        {
            if (line.Length == 0 || line[0] == '#') continue;
            string[] sample = line.Split(new char[] { '\t' }, 2);
            Expect("name sample " + sample[1], DeniedNames.Matches(names, sample[1]) ? "deny" : "allow",
                sample[0] == "allow" ? "allow" : "deny");
        }
    }

    private static string Verdict(WindowOwner owner, string title, HashSet<string> processes, HashSet<string> names)
    {
        string by = WindowDenial.By(owner, title, processes, names);
        return by == null ? "allowed" : CommandScreenshotText.Denied(owner, by);
    }

    private static void ExpectDenyChecks(HashSet<string> names)
    {
        HashSet<string> processes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "sechealthui.exe" };
        WindowOwner frameHost = new WindowOwner(7, "applicationframehost.exe", "Application Frame Host", false, "");
        Expect("unresolved frame host, plain title", Verdict(frameHost, "Calculator", processes, names), "allowed");
        Expect("unresolved frame host, denied title", Verdict(frameHost, "Windows Security", processes, names),
            "{\"status\":\"denied\",\"by\":\"name\",\"process\":\"applicationframehost.exe\"," +
            "\"app\":\"Application Frame Host\"}");
        WindowOwner hosted = new WindowOwner(8, "sechealthui.exe", "SecHealthUI", false,
            "Microsoft.SecHealthUI_8wekyb3d8bbwe!SecHealthUI");
        Expect("hosted app on the process list", Verdict(hosted, "Home", processes, names),
            "{\"status\":\"denied\",\"by\":\"process\",\"process\":\"sechealthui.exe\",\"app\":\"SecHealthUI\"}");
        Expect("hosted app off the process list", Verdict(hosted, "Home", NoProcesses, names), "allowed");
        Expect("process list wins over a denied title", Verdict(hosted, "Windows Security", processes, names),
            "{\"status\":\"denied\",\"by\":\"process\",\"process\":\"sechealthui.exe\",\"app\":\"SecHealthUI\"}");
        WindowOwner chrome = new WindowOwner(9, "chrome.exe", "Google Chrome", false, "");
        Expect("browser tab by title", Verdict(chrome, "Vaults | Bitwarden Web vault - Google Chrome", NoProcesses, names),
            "{\"status\":\"denied\",\"by\":\"name\",\"process\":\"chrome.exe\",\"app\":\"Google Chrome\"}");
        Expect("browser tab, plain title", Verdict(chrome, "Zookeeper - Google Chrome", NoProcesses, names), "allowed");
        Expect("browser tab, credentials in context", Verdict(chrome,
            "Managing credentials - GitHub - Google Chrome", NoProcesses, names), "allowed");
        WindowOwner packaged = new WindowOwner(10, "app.exe", "App", false, "AgileBits.1Password_8wekyb3d8bbwe!1Password");
        Expect("package id", Verdict(packaged, "Main", NoProcesses, names),
            "{\"status\":\"denied\",\"by\":\"name\",\"process\":\"app.exe\",\"app\":\"App\"}");
        WindowOwner named = new WindowOwner(11, "pm.exe", "Proton Pass", false, "");
        Expect("app name", Verdict(named, "Main", NoProcesses, names),
            "{\"status\":\"denied\",\"by\":\"name\",\"process\":\"pm.exe\",\"app\":\"Proton Pass\"}");
        // A password manager by its process, whatever its title says: the check takes no level, it runs before
        // any is looked at (CommandScreenshotText.Run), so an always allowed one is denied here all the same.
        HashSet<string> vaults = WindowDenial.Processes("1password.exe,keepassxc.exe");
        foreach (string vault in vaults)
            Expect("password manager " + vault, Verdict(new WindowOwner(12, vault, "Vault", false, ""), "Main", vaults, names),
                "{\"status\":\"denied\",\"by\":\"process\",\"process\":\"" + vault + "\",\"app\":\"Vault\"}");
        Expect("no names given", Verdict(named, "Main", NoProcesses, DeniedNames.Keys("")), "allowed");
    }

    // What leaves the helper, and how often it read, for a window protected before the read, after it or never.
    private static string Guarded(bool before, bool after)
    {
        int reads = 0;
        string line = CommandScreenshotText.Unprotected(delegate() { return reads == 0 ? before : after; },
            delegate() { reads++; return "line"; });
        return line + " read " + reads;
    }

    private static void ExpectProtectedChecks()
    {
        string refused = "{\"status\":\"unavailable\",\"reason\":\"protected\"}";
        Expect("a window that allows screenshots", Guarded(false, false), "line read 1");
        Expect("a window that blocks screenshots is never read", Guarded(true, true), refused + " read 0");
        Expect("one that stops blocking them is not read after all", Guarded(true, false), refused + " read 0");
        Expect("one that started to while it was read gives nothing", Guarded(false, true), refused + " read 1");
    }

    // Whether a read of `text` counts as partial once something failed or the deadline passed, by whether the
    // walker was still reading text then.
    private static string Partial(string text, bool reading, bool fail, bool expired)
    {
        WindowTextCollector collector = new WindowTextCollector(100);
        collector.Add(text, true);
        collector.Reading = reading;
        if (fail) collector.Fail();
        // The walk goes on elsewhere: what was lost stays lost.
        if (!expired) collector.Reading = !reading;
        return collector.Result(new WindowContext("helium.exe", "Helium", "Page"), expired)
            .Contains("\"partial\":true") ? "partial" : "whole";
    }

    private static void ExpectPartialChecks()
    {
        Expect("a failure while reading text", Partial("page", true, true, false), "partial");
        Expect("the deadline while reading text", Partial("page", true, false, true), "partial");
        Expect("a failure while looking for links", Partial("page", false, true, false), "whole");
        Expect("the deadline while looking for links", Partial("page", false, false, true), "whole");
        Expect("the deadline before any text", Partial("", false, false, true), "partial");
    }

    private static int Main(string[] args)
    {
        if (args.Length != 2)
        {
            Console.WriteLine("Usage: command-screenshot-text-test.exe <denied-names.samples.tsv> <names,comma,separated>");
            return 2;
        }
        HashSet<string> names = DeniedNames.Keys(args[1]);
        ExpectSharedSamples(args[0], names);
        ExpectDenyChecks(names);
        ExpectProtectedChecks();
        ExpectPartialChecks();
        ExpectHostOnly();

        Expect("plain", CommandScreenshotText.Quote("Notepad"), "\"Notepad\"");
        Expect("quote and backslash", CommandScreenshotText.Quote("a\"b\\c"), "\"a\\\"b\\\\c\"");
        Expect("controls", CommandScreenshotText.Quote("1\n2\r\t\u0000\u007f"), "\"1\\u000a2\\u000d\\u0009\\u0000\\u007f\"");
        Expect("non-ASCII", CommandScreenshotText.Quote("Gr\u00fc\u00dfe \u2013 \u65e5\u672c"), "\"Gr\\u00fc\\u00dfe \\u2013 \\u65e5\\u672c\"");
        Expect("surrogate pair", CommandScreenshotText.Quote("\ud83d\ude00"), "\"\\ud83d\\ude00\"");
        Expect("lone surrogate", CommandScreenshotText.Quote("x\ud800y"), "\"x\\ud800y\"");
        Expect("decimal window", Window("1234"), "1234");
        Expect("hex window", Window("0x1A2b"), "6699");
        Expect("max window", Window("0xffffffff"), "4294967295");
        Expect("zero window", Window("0"), "invalid");
        Expect("negative window", Window("-5"), "invalid");
        Expect("wide window", Window("0x100000000"), "invalid");
        Expect("bare prefix", Window("0x"), "invalid");
        Expect("junk window", Window("12ab"), "invalid");
        Expect("url as shown", Url(" youtube.com/watch?v=abc "), "youtube.com/watch?v=abc");
        Expect("url with scheme", Url("https://example.com/a?b=c#d"), "https://example.com/a?b=c#d");
        Expect("typed search", Url("weather in berlin"), "omitted");
        Expect("empty url", Url(""), "omitted");
        Expect("missing url", Url(null), "omitted");
        Expect("long url", Url("a" + new string('b', 2047)), "a" + new string('b', 2047));
        Expect("too long url", Url(new string('b', 2049)), "omitted");
        Expect("site probe: only the url", CommandScreenshotText.Site("web.whatsapp.com/"),
            "{\"status\":\"site\",\"url\":\"web.whatsapp.com/\"}");
        Expect("site probe: no address bar", CommandScreenshotText.Site(null), "{\"status\":\"site\"}");

        WindowContext context = new WindowContext("helium.exe", "Helium", "YouTube \u2013 Helium");
        WindowTextCollector empty = new WindowTextCollector(10);
        Expect("empty read keeps its context", empty.Result(context, true),
            "{\"status\":\"ok\",\"process\":\"helium.exe\",\"app\":\"Helium\",\"title\":\"YouTube \\u2013 Helium\"," +
            "\"text\":\"\",\"truncated\":false,\"partial\":true,\"source\":\"none\"}");
        context.Url = "youtube.com/watch?v=abc";
        WindowTextCollector read = new WindowTextCollector(10);
        read.Add("page", false);
        read.Fail();
        Expect("url and a failed element", read.Result(context, false),
            "{\"status\":\"ok\",\"process\":\"helium.exe\",\"app\":\"Helium\",\"title\":\"YouTube \\u2013 Helium\"," +
            "\"url\":\"youtube.com/watch?v=abc\",\"text\":\"page\",\"truncated\":false,\"partial\":true,\"source\":\"tree\"}");

        context.Url = "youtube.com";
        context.Shortened = true;
        context.ReadPage(delegate { return "devtools://devtools/bundled/devtools_app.html"; }, null);
        Expect("developer tools are no page", context.Page == null ? "omitted" : context.Page, "omitted");
        context.ReadPage(delegate { return "https://www.youtube.com/watch?v=abc"; }, null);
        context.ReadPage(delegate { return "https://later.example/"; }, null);
        Expect("the page's address beside the bar's", context.Json(),
            "\"process\":\"helium.exe\",\"app\":\"Helium\",\"title\":\"YouTube \\u2013 Helium\"," +
            "\"url\":\"youtube.com\",\"page\":\"https://www.youtube.com/watch?v=abc\"");

        read.AddLink("Doc", "https://example.test/a#one");
        read.AddLink("duplicate", "https://example.test/a#two");
        read.AddLink("local", "file:///example");
        Expect("one web target", read.Result(context, false).Contains(
            "\"links\":[{\"name\":\"Doc\",\"url\":\"https://example.test/a\"}]").ToString(), "True");
        foreach (string failure in Failures) Console.WriteLine("FAIL " + failure);
        if (Failures.Count > 0) return 1;
        Console.WriteLine("all assertions passed");
        return 0;
    }
}
