// Checks command-screenshot-text-win.cs's JSON escaper, window-handle parser,
// address-bar URL check and result line. Built with /main:CommandScreenshotTextTest and run on Windows by
// command-screenshot-text-native.test.ts with the in-box csc.
using System;
using System.Collections.Generic;

internal static class CommandScreenshotTextTest
{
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
        string url = CommandScreenshotText.AddressUrl(value);
        return url == null ? "omitted" : url;
    }

    private static int Main()
    {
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

        foreach (string failure in Failures) Console.WriteLine("FAIL " + failure);
        if (Failures.Count > 0) return 1;
        Console.WriteLine("all assertions passed");
        return 0;
    }
}
