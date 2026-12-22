// Replays input scripts against command-screenshot-gesture.cs, and Raw Input
// events through raw-input-win.cs's normaliser into it, and checks the early
// grab's testable parts (WindowGuard, GrabGate, SiteMatch, BlankCheck, the grab directory, ChordClock, the lines),
// --verify's answer (TargetCheck) and whether a window blocks screenshots (WindowIdentity.Protected).
// Built with the helper's own sources and run on Windows by
// command-screenshot-gesture-native.test.ts with the in-box csc, which passes
// site-match.samples.tsv, the default sensitive list ('|'-joined), denied-names.samples.tsv
// and then the arguments main starts the helper with (the four deny lists).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class CommandScreenshotGestureTest
{
    private const int LCtrl = 0xA2, RCtrl = 0xA3, LAlt = 0xA4, RAlt = 0xA5, LShift = 0xA0, Q = 0x51;
    private const int Mouse = -1, Prune = -2, HeldAtStart = -3;

    // RI_KEY_BREAK, RI_KEY_E0; VK_SHIFT, VK_CONTROL, VK_MENU.
    private const int Break = 1, E0 = 2, VkShift = 0x10, VkCtrl = 0x11, VkAlt = 0x12;

    // { MakeCode, Flags, VKey } as Raw Input reports each physical key.
    private static readonly int[] LeftCtrlKey = { 0x1D, 0, VkCtrl };
    private static readonly int[] RightCtrlKey = { 0x1D, E0, VkCtrl };
    private static readonly int[] LeftAltKey = { 0x38, 0, VkAlt };
    private static readonly int[] RightAltKey = { 0x38, E0, VkAlt };
    private static readonly int[] LeftShiftKey = { 0x2A, 0, VkShift };
    private static readonly int[] RightShiftKey = { 0x36, 0, VkShift };
    // AltGr's synthetic Ctrl half: marked 0x21D, or (de-DE) Right Alt's scan code with E0.
    private static readonly int[] AltGrCtrlMarked = { 0x21D, 0, VkCtrl };
    private static readonly int[] AltGrCtrlScan38 = { 0x38, E0, VkCtrl };
    // Ctrl injected without a scan code (on-screen keyboards, remote-desktop tools); E0 for Right Ctrl.
    private static readonly int[] InjectedLeftCtrl = { 0, 0, VkCtrl };
    private static readonly int[] InjectedRightCtrl = { 0, E0, VkCtrl };

    private static readonly List<string> Failures = new List<string>();

    private static int[] Down(int key, int time) { return new[] { key, 1, 0, time }; }
    private static int[] Up(int key, int time) { return new[] { key, 0, 0, time }; }
    // AltGr's Left Ctrl as Raw Input marks it (scan code 0x21D).
    private static int[] MarkedDown(int key, int time) { return new[] { key, 1, 1, time }; }
    private static int[] MarkedUp(int key, int time) { return new[] { key, 0, 1, time }; }
    // A mouse button down or wheel event.
    private static int[] Click(int time) { return new[] { Mouse, 0, 0, time }; }
    // Every release was lost: GetAsyncKeyState reports nothing down.
    private static int[] PruneAll(int time) { return new[] { Prune, 0, 0, time }; }
    private static int[] Held(int key) { return new[] { HeldAtStart, key, 0, 0 }; }

    private static bool NothingDown(int key)
    {
        return false;
    }

    // Each fire as "chord@step", comma separated; "" when nothing fired.
    private static string Run(params int[][] steps)
    {
        CommandScreenshotGesture gesture = new CommandScreenshotGesture();
        gesture.Reset(new bool[256]);
        List<string> fired = new List<string>();
        for (int i = 0; i < steps.Length; i++)
        {
            int[] step = steps[i];
            if (step[0] == Mouse) gesture.Block();
            else if (step[0] == Prune) gesture.Prune(NothingDown, step[3]);
            else if (step[0] == HeldAtStart)
            {
                bool[] keys = new bool[256];
                keys[step[1]] = true;
                gesture.Reset(keys);
            }
            else
            {
                int chord = gesture.Update(step[0], step[1] != 0, step[2] != 0, step[3]);
                if (chord != 0) fired.Add(chord + "@" + i);
            }
        }
        return string.Join(",", fired);
    }

    private static int[] Press(int[] key, int time) { return new[] { key[0], key[1], key[2], time }; }
    private static int[] Release(int[] key, int time) { return new[] { key[0], key[1] | Break, key[2], time }; }

    // The same as Run, fed through the normaliser the helper's window uses.
    private static string RunRaw(params int[][] events)
    {
        CommandScreenshotGesture gesture = new CommandScreenshotGesture();
        gesture.Reset(new bool[256]);
        List<string> fired = new List<string>();
        for (int i = 0; i < events.Length; i++)
        {
            int key;
            bool down, synthetic;
            if (!RawInput.NormalizeKey(events[i][0], events[i][1], events[i][2], out key, out down, out synthetic))
                continue;
            int chord = gesture.Update(key, down, synthetic, events[i][3]);
            if (chord != 0) fired.Add(chord + "@" + i);
        }
        return string.Join(",", fired);
    }

    // "A2 down", "A2 up synthetic", or "ignored".
    private static string Normalized(int[] raw)
    {
        int key;
        bool down, synthetic;
        if (!RawInput.NormalizeKey(raw[0], raw[1], raw[2], out key, out down, out synthetic)) return "ignored";
        return key.ToString("X2", CultureInfo.InvariantCulture) + (down ? " down" : " up") +
            (synthetic ? " synthetic" : "");
    }

    private static void Expect(string name, string expected, string actual)
    {
        if (expected != actual) Failures.Add(name + ": expected \"" + expected + "\", got \"" + actual + "\"");
    }

    private const long Prompt = 0x100, Target = 0x200, Other = 0x300;
    private const int LeftButtonDown = 0x1, LeftButtonUp = 0x2, Wheel = 0x400, X2Down = 0x100;

    private static ConsentWatch Watching()
    {
        ConsentWatch watch = new ConsentWatch();
        watch.Command("watch 256 512");
        return watch;
    }

    private static string Show(string consentEvent)
    {
        return consentEvent ?? "none";
    }

    private static void ConsentWatchCases()
    {
        ConsentWatch idle = new ConsentWatch();
        Expect("no watch, no key event", "none", Show(idle.Key(Q, true, Target)));
        Expect("no watch, no click event", "none", Show(idle.Mouse(LeftButtonDown, Target, Other)));
        Expect("no watch, no foreground event", "none", Show(idle.Foreground(Other)));

        foreach (string bad in new[] { "watch 256", "watch 256 256", "watch 0 512", "watch -1 512", "watch 256 4294967296",
            "watch 256 0x200", "watch  256 512", "WATCH 256 512", "unwatch now", "" })
        {
            ConsentWatch watch = new ConsentWatch();
            Expect("rejects \"" + bad + "\"", "False", watch.Command(bad).ToString());
            Expect("\"" + bad + "\" starts no watch", "False", watch.Active.ToString());
        }
        Expect("the largest HWND is accepted", "True", new ConsentWatch().Command("watch 4294967295 1").ToString());

        ConsentWatch keys = Watching();
        foreach (int modifier in new[] { LShift, 0xA1, LCtrl, RCtrl, LAlt, RAlt, 0x5B, 0x5C })
        {
            Expect("modifier " + modifier.ToString("X2", CultureInfo.InvariantCulture) + " down never cancels", "none",
                Show(keys.Key(modifier, true, Target)));
        }
        Expect("a key release never cancels", "none", Show(keys.Key(Q, false, Target)));
        Expect("a key while the prompt is in front belongs to the prompt", "none", Show(keys.Key(Q, true, Prompt)));
        Expect("Esc (or any other key) while the prompt is not in front", "key", Show(keys.Key(0x1B, true, Target)));
        Expect("the key event is sent once per watch", "none", Show(keys.Key(Q, true, Target)));
        keys.Command("watch 256 512");
        Expect("a new watch reports keys again", "key", Show(keys.Key(Q, true, Other)));

        int key;
        bool down, synthetic;
        RawInput.NormalizeKey(AltGrCtrlMarked[0], AltGrCtrlMarked[1], AltGrCtrlMarked[2], out key, out down, out synthetic);
        Expect("AltGr's synthetic Ctrl never cancels", "none", Show(Watching().Key(key, down, Target)));

        ConsentWatch clicks = Watching();
        Expect("a move is not a click", "none", Show(clicks.Mouse(0, Target, Other)));
        Expect("a release is not a click", "none", Show(clicks.Mouse(LeftButtonUp, Target, Other)));
        Expect("a wheel is not a click", "none", Show(clicks.Mouse(Wheel, Target, Other)));
        Expect("a click on the prompt is not outside", "none", Show(clicks.Mouse(LeftButtonDown, Target, Prompt)));
        Expect("a click outside while the prompt is in front is left to its blur", "none",
            Show(clicks.Mouse(LeftButtonDown, Prompt, Target)));
        Expect("a click on the target is outside", "outside", Show(clicks.Mouse(X2Down, Target, Target)));
        Expect("the outside event is sent once per watch", "none", Show(clicks.Mouse(LeftButtonDown, Target, Other)));
        Expect("a click with no window under the cursor is outside", "outside",
            Show(Watching().Mouse(LeftButtonDown, Target, 0)));

        ConsentWatch front = Watching();
        Expect("the target in front is not away", "none", Show(front.Foreground(Target)));
        Expect("the prompt in front is not away", "none", Show(front.Foreground(Prompt)));
        Expect("no window in front (a switch in progress) is not away", "none", Show(front.Foreground(0)));
        Expect("another window in front is away", "away", Show(front.Foreground(Other)));
        Expect("the away event is sent once per watch", "none", Show(front.Foreground(Other)));

        // As the helper calls it: a repeat is no press.
        CommandScreenshotGesture held = new CommandScreenshotGesture();
        held.Reset(new bool[256]);
        held.Update(LCtrl, true, false, 0);
        held.Update(Q, true, false, 10);
        ConsentWatch shortcutHeld = Watching();
        List<string> events = new List<string>();
        foreach (bool isDown in new[] { true, true, false, true })
        {
            events.Add(Show(shortcutHeld.Key(Q, isDown && !held.Down(Q), Target)));
            held.Update(Q, isDown, false, 20);
        }
        Expect("a shortcut's key still down when the prompt came never cancels, only a new press of it",
            "none|none|none|key", string.Join("|", events));

        ConsentWatch ended = Watching();
        Expect("unwatch is accepted", "True", ended.Command("unwatch").ToString());
        Expect("after unwatch nothing is reported", "none|none|none",
            Show(ended.Key(Q, true, Target)) + "|" + Show(ended.Mouse(LeftButtonDown, Target, Other)) + "|" +
            Show(ended.Foreground(Other)));

        Expect("the event line carries only the kind", "{\"type\":\"consent\",\"event\":\"away\"}",
            ConsentWatch.Line(ConsentWatch.AwayEvent));
    }

    // "ok <hwnd> <pid>", "stale", or "refused" for a line that is not a raise.
    private static string Gate(RaiseGate gate, string line, long now)
    {
        long window;
        uint pid;
        string reason = gate.Request(line, now, out window, out pid);
        if (reason == null) return "refused";
        if (reason != RaiseGate.Ok) return reason;
        return reason + " " + window.ToString(CultureInfo.InvariantCulture) + " " +
            pid.ToString(CultureInfo.InvariantCulture);
    }

    private static RaiseGate ChordAt(long now)
    {
        RaiseGate gate = new RaiseGate();
        gate.Chord(null, now);
        return gate;
    }

    private static void RaiseGateCases()
    {
        Expect("no chord, no raise", "stale", Gate(new RaiseGate(), "raise 4660 42", 0));
        Expect("a raise 2999 ms after the chord", "ok 4660 42", Gate(ChordAt(1000), "raise 4660 42", 3999));
        Expect("a raise 3000 ms after the chord", "ok 4660 42", Gate(ChordAt(1000), "raise 4660 42", 4000));
        Expect("a raise 3001 ms after the chord is stale", "stale", Gate(ChordAt(1000), "raise 4660 42", 4001));
        Expect("a raise timed before the chord is stale", "stale", Gate(ChordAt(1000), "raise 4660 42", 999));

        RaiseGate once = ChordAt(1000);
        Expect("the first raise for a chord", "ok 4660 42", Gate(once, "raise 4660 42", 1100));
        Expect("a second raise for the same chord is stale", "stale", Gate(once, "raise 4660 42", 1200));
        once.Chord(null, 5000);
        Expect("the next chord allows one raise again", "ok 4660 42", Gate(once, "raise 4660 42", 5010));

        RaiseGate skipped = new RaiseGate();
        skipped.Chord(GrabGate.Skip, 1000);
        Expect("a skipped chord allows no raise", "stale", Gate(skipped, "raise 4660 42", 1010));
        skipped.Chord(GrabGate.Consent, 2000);
        skipped.Chord(GrabGate.Skip, 4000);
        Expect("a skipped chord does not extend an earlier one's time", "stale", Gate(skipped, "raise 4660 42", 5001));
        Expect("a skipped chord does not use an earlier one up", "ok 4660 42", Gate(skipped, "raise 4660 42", 5000));

        foreach (string bad in new[] { "raise", "raise 4660", "raise 0 42", "raise -1 42", "raise 4294967296 42",
            "raise 4660 0", "raise 4660 -1", "raise 4660 +42", "raise 4660 4294967296", "raise 0x1234 42",
            "raise  4660 42", "RAISE 4660 42", "raise 4660 42 1", "raise 4660 4.2", "watch 256 512", "unwatch", "" })
        {
            RaiseGate gate = ChordAt(1000);
            Expect("refuses \"" + bad + "\"", "refused", Gate(gate, bad, 1010));
            Expect("\"" + bad + "\" leaves the chord unused", "ok 4660 42", Gate(gate, "raise 4660 42", 1020));
        }
        Expect("the largest HWND and pid are accepted", "ok 4294967295 4294967295",
            Gate(ChordAt(0), "raise 4294967295 4294967295", 0));

        Expect("the reply carries only the outcome", "{\"type\":\"raised\",\"ok\":true,\"reason\":\"ok\"}",
            RaiseGate.Line(RaiseGate.Ok));
        Expect("a refused reply", "{\"type\":\"raised\",\"ok\":false,\"reason\":\"stale\"}",
            RaiseGate.Line(RaiseGate.Stale));
    }

    private static string Still(string line)
    {
        long window;
        uint pid;
        if (!WindowCommand.Parse(line, StillWindow.Verb, out window, out pid)) return "refused";
        return window.ToString(CultureInfo.InvariantCulture) + " " + pid.ToString(CultureInfo.InvariantCulture);
    }

    private static void StillWindowCases()
    {
        Expect("a still line needs no chord", "4660 42", Still("still 4660 42"));
        Expect("still takes the largest HWND and pid", "4294967295 4294967295", Still("still 4294967295 4294967295"));
        foreach (string bad in new[] { "still", "still 4660", "still 0 42", "still -1 42", "still 4294967296 42",
            "still 4660 0", "still 4660 -1", "still 4660 4294967296", "still 0x1234 42", "still  4660 42",
            "STILL 4660 42", "still 4660 42 1", "raise 4660 42", "" })
            Expect("still refuses \"" + bad + "\"", "refused", Still(bad));

        Expect("transitions off", "{\"type\":\"still\",\"ok\":true,\"code\":\"ok\"}", StillWindow.Line(StillWindow.Code(0)));
        Expect("a refused attribute reports its HRESULT", "{\"type\":\"still\",\"ok\":false,\"code\":\"0x80070005\"}",
            StillWindow.Line(StillWindow.Code(unchecked((int)0x80070005))));
        Expect("a stale or foreign window", "{\"type\":\"still\",\"ok\":false,\"code\":\"window\"}",
            StillWindow.Line(StillWindow.WrongWindow));
    }

    // Replays --verify's poll against a fake clock: polls (where the check passes), sleeps, result.
    private static string Wait(int passAt, int clockStepMs)
    {
        int polls = 0;
        long now = 0;
        List<string> sleeps = new List<string>();
        bool result = ForegroundWait.Until(delegate() { return ++polls == passAt; },
            delegate() { return now; },
            delegate(int ms) { sleeps.Add(ms.ToString(CultureInfo.InvariantCulture)); now += Math.Max(ms, clockStepMs); });
        return polls + " polls, slept " + string.Join("+", sleeps) + ", " + result;
    }

    private static void ForegroundWaitCases()
    {
        Expect("the target already in front passes at once", "1 polls, slept , True", Wait(1, 0));
        Expect("the target back in front on the third poll", "3 polls, slept 25+25, True", Wait(3, 0));
        Expect("never back in front: gives up at 400 ms", "17 polls, slept " + string.Join("+",
            new[] { "25", "25", "25", "25", "25", "25", "25", "25", "25", "25", "25", "25", "25", "25", "25", "25" }) +
            ", False", Wait(-1, 0));
        Expect("a slow sleep still ends at the deadline", "3 polls, slept 25+25, False", Wait(-1, 300));
    }

    // --verify's exit code and polls, for a target in front from the frontAt-th poll and protected from the
    // protectedAt-th (0: never), on a clock that only sleeps move.
    private static string Check(int frontAt, int protectedAt)
    {
        int polls = 0;
        long now = 0;
        int code = TargetCheck.Run(delegate() { polls++; return frontAt > 0 && polls >= frontAt; },
            delegate() { return protectedAt > 0 && polls >= protectedAt; },
            delegate() { return now; }, delegate(int ms) { now += ms; });
        return code.ToString(CultureInfo.InvariantCulture) + " after " + polls.ToString(CultureInfo.InvariantCulture);
    }

    private static void TargetCheckCases()
    {
        Expect("in front and capturable", "0 after 1", Check(1, 0));
        Expect("back in front on the third poll", "0 after 3", Check(3, 0));
        Expect("never in front", "1 after 17", Check(0, 0));
        Expect("in front, but it blocks screenshots", "3 after 1", Check(1, 1));
        Expect("behind another window, it blocks screenshots all the same, without a wait", "3 after 1", Check(0, 1));
        Expect("it starts to block screenshots while it is waited for", "3 after 4", Check(0, 4));
        Expect("it blocks screenshots by the poll that finds it in front", "3 after 3", Check(3, 3));
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "CreateWindowExW")]
    private static extern IntPtr CreateWindowEx(uint extendedStyle, string windowClass, string title, uint style, int x,
        int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr parameter);
    [DllImport("user32.dll")]
    private static extern bool DestroyWindow(IntPtr window);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);

    // "set", or why Windows refused: without it the case after it proves nothing, so it fails there.
    private static string SetAffinity(IntPtr window, uint affinity)
    {
        return SetWindowDisplayAffinity(window, affinity) ? "set"
            : "error " + Marshal.GetLastWin32Error().ToString(CultureInfo.InvariantCulture);
    }

    // A hidden top-level window of this process, the only kind whose affinity it may set.
    private static void ProtectedWindowCases()
    {
        Expect("no window: unknown, so not protected", "False", WindowIdentity.Protected(IntPtr.Zero).ToString());
        IntPtr window = CreateWindowEx(0, "STATIC", "", 0, 0, 0, 100, 100, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero,
            IntPtr.Zero);
        try
        {
            Expect("the test's own window exists", "True", (window != IntPtr.Zero).ToString());
            Expect("an ordinary window", "False", WindowIdentity.Protected(window).ToString());
            // WDA_MONITOR, then WDA_EXCLUDEFROMCAPTURE (Windows 10 2004). Both need the desktop compositor.
            foreach (uint affinity in new uint[] { 0x1, 0x11 })
            {
                string name = "affinity 0x" + affinity.ToString("X", CultureInfo.InvariantCulture);
                Expect("Windows takes " + name, "set", SetAffinity(window, affinity));
                Expect("a window with " + name, "True", WindowIdentity.Protected(window).ToString());
            }
            Expect("Windows takes the affinity back", "set", SetAffinity(window, 0));
            Expect("a window whose app allows screenshots again", "False", WindowIdentity.Protected(window).ToString());
        }
        finally
        {
            if (window != IntPtr.Zero) DestroyWindow(window);
        }
    }

    private static string Lines(string input)
    {
        List<string> lines = new List<string>();
        RawInputMonitor.ReadLines(new MemoryStream(Encoding.UTF8.GetBytes(input)), lines.Add);
        return string.Join("|", lines);
    }

    private static void ReadLinesCases()
    {
        Expect("stdin lines, CRLF or LF", "watch 1 2|unwatch", Lines("watch 1 2\r\nunwatch\n"));
        Expect("an unterminated last line is dropped", "unwatch", Lines("unwatch\nwatch 1"));
        int max = RawInputMonitor.MaxLineChars;
        Expect("an overlong line is dropped whole", "|unwatch", Lines("\n" + new string('x', max + 1) + "\nunwatch\n"));
        Expect(max + " characters are kept", "True", (Lines(new string('x', max) + "\n") == new string('x', max)).ToString());
        Expect("EOF without input reads nothing", "", Lines(""));
    }

    // The app name on a capture line: a JSON string main parses, ASCII only, or nothing.
    private static void AppNameCases()
    {
        Expect("quotes and backslashes are escaped", "\"A \\\"B\\\" \\\\ C\"",
            CommandScreenshotInput.AppJson("A \"B\" \\ C"));
        Expect("non-ASCII is escaped, a surrogate pair as two escapes", "\"\\u65e5\\u672c \\ud83d\\ude00\"",
            CommandScreenshotInput.AppJson("\u65e5\u672c \ud83d\ude00"));
        Expect("control chars are dropped and the name trimmed", "\"MyApp\"",
            CommandScreenshotInput.AppJson(" My\tApp\r\n\u0000\u007f\u0085 "));
        Expect("an empty name is left out", "null", CommandScreenshotInput.AppJson("") ?? "null");
        Expect("a name of only control chars and spaces is left out", "null",
            CommandScreenshotInput.AppJson(" \t\u0001 ") ?? "null");
        Expect("no name is left out", "null", CommandScreenshotInput.AppJson(null) ?? "null");
        Expect("128 chars are kept", "\"" + new string('a', 128) + "\"",
            CommandScreenshotInput.AppJson(new string('a', 128)));
        Expect("a longer name is cut at 128 chars", "\"" + new string('a', 128) + "\"",
            CommandScreenshotInput.AppJson(new string('a', 129)));
        Expect("the cut never splits a surrogate pair", "\"" + new string('a', 127) + "\"",
            CommandScreenshotInput.AppJson(new string('a', 127) + "\ud83d\ude00"));
    }

    // Hermes is process 500; the person set the Alt chord.
    private const string Policy =
        "policy 3\talt\t500\tsignal.exe|web.whatsapp.com|discord.com/channels\tchrome.exe|firefox.exe";
    private const uint App = 42, Hermes = 500;

    private static GrabPolicy Parsed(string line)
    {
        GrabGate gate = new GrabGate();
        gate.Command(line);
        return gate.Policy;
    }

    // The gate's whole answer for an Alt chord on an app's window, and how often it read the address bar.
    private static string Decide(GrabPolicy policy, string process, Func<string> readUrl)
    {
        return Decide(policy, "alt", App, App, process, null, readUrl);
    }

    private static string Decide(GrabPolicy policy, string chord, uint pid, uint ownerPid, string process,
        string guard, Func<string> readUrl)
    {
        return Decide(policy, chord, pid, ownerPid, process, guard, false, readUrl);
    }

    private static string Decide(GrabPolicy policy, string chord, uint pid, uint ownerPid, string process,
        string guard, bool isProtected, Func<string> readUrl)
    {
        int reads = 0;
        string decision = GrabGate.Decide(policy, chord, pid, ownerPid, process, guard, isProtected,
            delegate() { reads++; return readUrl(); }, delegate(string url) { return url == "vault.example/"; });
        return decision + " read " + reads;
    }

    private static string Url(string value)
    {
        return value;
    }

    private static string Throws()
    {
        throw new InvalidOperationException("UI Automation failed");
    }

    private static string Show(string decision, string fallback)
    {
        return decision ?? fallback;
    }

    private static void GrabGateCases()
    {
        Func<string> never = delegate() { return Throws(); };
        Expect("no policy yet: consent, nothing read", "consent read 0", Decide(null, "notepad.exe", never));
        GrabPolicy policy = Parsed(Policy);
        Expect("the policy's gen, chord and Hermes's pid", "3 alt 500",
            policy.Generation.ToString(CultureInfo.InvariantCulture) + " " + policy.Chord + " " +
            policy.HermesPid.ToString(CultureInfo.InvariantCulture));
        Expect("a sensitive process is never read", "consent read 0", Decide(policy, "signal.exe", never));
        Expect("an unidentified owner is left to main", "consent read 0", Decide(policy, null, never));
        Expect("a frame host is left to main", "consent read 0", Decide(policy, "applicationframehost.exe", never));
        foreach (string guard in new[] { WindowGuard.PasswordManager, WindowGuard.SystemWindow })
        {
            Expect("a guarded window is left to main, unread: " + guard, "consent read 0",
                Decide(policy, "alt", App, App, "notepad.exe", guard, never));
            Expect("a guarded browser tab is left to main, unread: " + guard, "consent read 0",
                Decide(policy, "alt", App, App, "chrome.exe", guard, never));
            Expect("a guarded window never reaches a worker: " + guard, "consent",
                Show(GrabGate.Prefilter(policy, "alt", App, App, "notepad.exe", guard, false), "worker"));
        }
        foreach (string process in new[] { "notepad.exe", "signal.exe", "chrome.exe", "keepassxc.exe" })
        {
            Expect("a window that blocks screenshots is left to main, unread: " + process, "protected read 0",
                Decide(policy, "alt", App, App, process, null, true, never));
            Expect("a window that blocks screenshots never reaches a worker: " + process, "protected",
                Show(GrabGate.Prefilter(policy, "alt", App, App, process, null, true), "worker"));
        }
        Expect("a guarded window that blocks screenshots is not grabbed either", "protected read 0",
            Decide(policy, "alt", App, App, "keepassxc.exe", WindowGuard.PasswordManager, true, never));
        Expect("a skipped chord stays skipped over a window that blocks screenshots", "skip read 0",
            Decide(policy, "ctrl", App, App, "signal.exe", null, true, never));
        Expect("no policy yet: main decides about a window that blocks screenshots too", "consent read 0",
            Decide(null, "alt", App, App, "signal.exe", null, true, never));
        Expect("an app off the list is allowed without a read", "allowed read 0", Decide(policy, "notepad.exe", never));

        Expect("the other chord is skipped, unread", "skip read 0",
            Decide(policy, "ctrl", App, App, "chrome.exe", null, never));
        Expect("Hermes's own window is skipped, unread", "skip read 0",
            Decide(policy, "alt", Hermes, Hermes, "hermes.exe", null, never));
        Expect("a window Hermes's process owns is skipped", "skip read 0", Decide(policy, "alt", Hermes, App, "notepad.exe", null, never));
        Expect("an app Hermes's process resolves to is skipped", "skip read 0",
            Decide(policy, "alt", App, Hermes, "notepad.exe", null, never));
        Expect("skip comes before the sensitive list", "skip read 0", Decide(policy, "ctrl", App, App, "signal.exe", null, never));
        Expect("without a policy nothing is skipped: main decides", "consent read 0",
            Decide(null, "ctrl", Hermes, Hermes, "hermes.exe", null, never));
        Expect("the input thread answers what needs no read", "skip|consent|consent|worker",
            Show(GrabGate.Prefilter(policy, "ctrl", App, App, "notepad.exe", null, false), "worker") + "|" +
            Show(GrabGate.Prefilter(null, "alt", App, App, "notepad.exe", null, false), "worker") + "|" +
            Show(GrabGate.Prefilter(policy, "alt", App, App, "signal.exe", null, false), "worker") + "|" +
            Show(GrabGate.Prefilter(policy, "alt", App, App, "chrome.exe", null, false), "worker"));

        Expect("a browser on a sensitive site", "consent read 1",
            Decide(policy, "chrome.exe", delegate() { return Url("web.whatsapp.com/"); }));
        Expect("a browser on a sensitive site's path", "consent read 1",
            Decide(policy, "firefox.exe", delegate() { return Url("https://discord.com/channels/1/2"); }));
        Expect("a browser elsewhere is allowed after the read", "allowed read 1",
            Decide(policy, "chrome.exe", delegate() { return Url("discord.com/app"); }));
        Expect("a browser on a password manager's host", "consent read 1",
            Decide(policy, "chrome.exe", delegate() { return Url("vault.example/"); }));
        Expect("no URL in time (or no bar, a password field, a busy reader)", "consent read 1",
            Decide(policy, "chrome.exe", delegate() { return Url(null); }));
        Expect("a failed read", "consent read 1", Decide(policy, "chrome.exe", never));
        foreach (string unclear in new[] { "web%2ewhatsapp.com", "WEB.WHATSAPP.COM\u0131", "discord.com/./channels",
            "discord.com/%63hannels", "web.whatsapp.com:99999", "[::1]/", "discord.com/x/../channels",
            "discord.com/x/y/../../channels?q=1", "discord.com/x/%2E%2e/channels", "discord.com/x/.%2e/channels",
            "discord.com/x\\..\\channels", "discord.com\\x/news", "example.com/news/." })
            Expect("an address this parser may misread: " + unclear, "consent read 1",
                Decide(policy, "chrome.exe", delegate() { return Url(unclear); }));
        foreach (string clear in new[] { "example.com/v1.2/.well-known/a..b", "example.com/news?next=/x/../y%2e\\z",
            "example.com#/../a", "example.com/x/M%C3%BCnchen" })
            Expect("dots that change no path: " + clear, "allowed read 1",
                Decide(policy, "chrome.exe", delegate() { return Url(clear); }));
        Expect("an unlisted browser is not read", "allowed read 0", Decide(policy, "msedge.exe", never));
        Expect("no sensitive site still asks: no read", "allowed read 0",
            Decide(Parsed("policy 4\talt\t500\tsignal.exe\tchrome.exe"), "chrome.exe", never));
        GrabPolicy custom = Parsed("policy 5\tcustom\t500\tsignal.exe\t");
        Expect("under a custom shortcut both chords are skipped", "skip read 0|skip read 0",
            Decide(custom, "alt", App, App, "notepad.exe", null, never) + "|" +
            Decide(custom, "ctrl", App, App, "notepad.exe", null, never));
        Expect("the shortcut passes the same gate as a chord", "allowed|consent|consent|protected|skip",
            string.Join("|", new[] {
                GrabGate.Prefilter(custom, "custom", App, App, "notepad.exe", null, false) ?? "allowed",
                GrabGate.Prefilter(custom, "custom", App, App, "signal.exe", null, false),
                GrabGate.Prefilter(custom, "custom", App, App, "keepassxc.exe", WindowGuard.PasswordManager, false),
                GrabGate.Prefilter(custom, "custom", App, App, "notepad.exe", null, true),
                GrabGate.Prefilter(custom, "custom", Hermes, Hermes, "hermes.exe", null, false) }));
        Expect("a shortcut's line counts under its own policy, or before any", "True|True|False",
            ShortcutFire.Counts(custom) + "|" + ShortcutFire.Counts(null) + "|" + ShortcutFire.Counts(policy));
        Expect("under a chord the shortcut is skipped", "skip read 0",
            Decide(policy, "custom", App, App, "notepad.exe", null, never));
        Expect("an empty pending list", "allowed read 0", Decide(Parsed("policy 9\tctrl\t1\t\t"), "ctrl", App, App,
            "signal.exe", null, never));

        foreach (string bad in new[] { "policy", "policy 0\talt\t1\t\t", "policy -1\talt\t1\t\t",
            "policy 3\talt\t1\t\t\t", "policy 3\t\t", "policy 3\tshift\t1\t\t", "policy 3\tALT\t1\t\t",
            "policy 3\talt\t0\t\t", "policy 3\talt\t-1\t\t", "policy 3\talt\t4294967296\t\t",
            "policy 3\talt\t1\tSignal.exe\t", "policy 3\talt\t1\ta||b\t", "policy x\talt\t1\t\t",
            "policy  3\talt\t1\t\t" })
        {
            GrabGate cleared = new GrabGate();
            cleared.Command(Policy);
            Expect("\"" + bad + "\" is a policy line", "True", cleared.Command(bad).ToString());
            Expect("\"" + bad + "\" clears the policy", "True", (cleared.Policy == null).ToString());
        }
        GrabGate gate = new GrabGate();
        gate.Command(Policy);
        GrabPolicy snapshot = gate.Policy;
        foreach (string other in new[] { "raise 1 2", "watch 1 2", "unwatch", "policies 3\t\t", "" })
            Expect("\"" + other + "\" is not a policy line", "False|True",
                gate.Command(other) + "|" + (gate.Policy == snapshot).ToString());
        gate.Command("policy 5\tctrl\t500\t\t");
        Expect("a newer policy leaves a worker's snapshot as it was", "3 alt 5 ctrl",
            snapshot.Generation + " " + snapshot.Chord + " " + gate.Policy.Generation + " " + gate.Policy.Chord);
        gate.Clear();
        Expect("a dropped line clears the policy", "True", (gate.Policy == null).ToString());

        WorkerSlot slot = new WorkerSlot();
        Expect("one chord worker at a time", "True False True",
            slot.TryEnter() + " " + slot.TryEnter() + " " + ExitThenEnter(slot));
    }

    private static string Guard(WindowGuard guard, string process, string app, string aumid, string title,
        string windowClass)
    {
        return guard.Class(new WindowOwner(App, process, app, false, aumid), title, windowClass) ?? "none";
    }

    private static string Guard(WindowGuard guard, string process, string app, string aumid, string title)
    {
        return Guard(guard, process, app, aumid, title, "#32770");
    }

    // lists: main's arguments. denied-names.samples.tsv: "<password, system or allow>\t<title or name>".
    private static void WindowGuardCases(string samples, string[] lists)
    {
        WindowGuard guard = WindowGuard.Parse(lists);
        Expect("the four lists are accepted", "True", (guard != null).ToString());
        if (guard == null) return;
        int count = 0;
        foreach (string line in File.ReadAllLines(samples, Encoding.UTF8))
        {
            if (line.Length == 0 || line[0] == '#') continue;
            string[] sample = line.Split(new char[] { '\t' }, 2);
            string expected = sample[0] == "allow" ? "none" : sample[0];
            Expect("title " + sample[1], expected, Guard(guard, "app.exe", "App", "", sample[1]));
            Expect("app name " + sample[1], expected, Guard(guard, "app.exe", sample[1], "", "Main"));
            Expect("package id " + sample[1], expected, Guard(guard, "app.exe", "App", sample[1], "Main"));
            Expect("unidentified owner, title " + sample[1], expected,
                guard.Class(null, sample[1], "#32770") ?? "none");
            if (expected != "system")
                Expect("browser tab " + sample[1], expected, Guard(guard, "chrome.exe", "Google Chrome", "",
                    sample[1], AddressBar.ChromiumWindowClass));
            count++;
        }
        Expect("name samples were read", "True", (count >= 60).ToString());

        Expect("a password manager's process", "password", Guard(guard, "keepassxc.exe", "App", "", "Main"));
        Expect("a system window's process", "system", Guard(guard, "consent.exe", "App", "", "Main"));
        Expect("the stricter class wins: system process, password title", "system",
            Guard(guard, "consent.exe", "App", "", "KeePass"));
        Expect("the stricter class wins: password process, system title", "system",
            Guard(guard, "keepassxc.exe", "KeePassXC", "", "Windows Security"));

        string page = "Windows Security | Microsoft Learn";
        foreach (string browser in new[] { AddressBar.ChromiumWindowClass, AddressBar.FirefoxWindowClass })
        {
            Expect("a page about Windows Security, " + browser, "none",
                Guard(guard, "browser.exe", "Browser", "", page, browser));
            Expect("the same, unidentified owner, " + browser, "none", guard.Class(null, page, browser) ?? "none");
            Expect("a web vault, " + browser, "password",
                Guard(guard, "browser.exe", "Browser", "", "Vaults | Bitwarden Web vault", browser));
            Expect("a web vault whose title names a system window too, " + browser, "password",
                Guard(guard, "browser.exe", "Browser", "", "KeePass - Windows Security", browser));
            Expect("a system window's process, " + browser, "system",
                Guard(guard, "consent.exe", "App", "", "Main", browser));
        }
        foreach (string window in new[] { "ApplicationFrameWindow", "#32770" })
            Expect("the same title on " + window, "system", Guard(guard, "app.exe", "App", "", page, window));

        foreach (string vault in new[] { "vault.bitwarden.com/#/login", "https://my.1password.com/home",
            "HTTPS://Keepersecurity.com.", "vault.bitwarden.com:443" })
            Expect("a vault's address " + vault, "True", guard.Vault(vault).ToString());
        foreach (string other in new[] { "github.com/bitwarden/clients?q=keeper", "zookeeper.apache.org",
            "windows-security.example.com", "chrome://settings/", "[::1]/", "" })
            Expect("no vault's address " + other, "False", guard.Vault(other).ToString());

        foreach (string pair in new[] { "none none True", "none password False", "none system False",
            "password none True", "password password True", "password system False", "system system False" })
        {
            string[] step = pair.Split(' ');
            Expect("a yes for class " + step[0] + ", now " + step[1], step[2],
                WindowGuard.Covers(step[0], step[1] == "none" ? null : step[1]).ToString());
        }

        for (int i = 0; i < lists.Length; i += 2)
        {
            string[] missing = new string[lists.Length - 2];
            Array.Copy(lists, 0, missing, 0, i);
            Array.Copy(lists, i + 2, missing, i, lists.Length - i - 2);
            Expect("no helper without " + lists[i], "True", (WindowGuard.Parse(missing) == null).ToString());
            foreach (string empty in new[] { "", " , ", "--check" })
            {
                string[] blank = (string[])lists.Clone();
                blank[i + 1] = empty;
                Expect("no helper with " + lists[i] + " \"" + empty + "\"", "True",
                    (WindowGuard.Parse(blank) == null).ToString());
            }
        }
        Expect("no helper without arguments", "True", (WindowGuard.Parse(new string[0]) == null).ToString());
        string[] cut = new string[lists.Length - 1];
        Array.Copy(lists, cut, cut.Length);
        Expect("no helper when the last list has no value", "True", (WindowGuard.Parse(cut) == null).ToString());

        string secret = "Bank login - Bitwarden";
        string captured = CommandScreenshotInput.CaptureLine("alt", 1, 0, 0, 1, 1, 1, "chrome.exe", 2, "Google Chrome",
            guard.Class(new WindowOwner(2, "chrome.exe", "Google Chrome", false, ""), secret, AddressBar.ChromiumWindowClass),
            false);
        Expect("the capture line carries the class, never the title or the name that matched",
            "{\"type\":\"capture\",\"chord\":\"alt\",\"windowId\":1,\"x\":0,\"y\":0,\"width\":1," +
            "\"height\":1,\"pid\":1,\"ownerPid\":2,\"process\":\"chrome.exe\",\"app\":\"Google Chrome\"," +
            "\"guard\":\"password\",\"gate\":\"consent\",\"gen\":3,\"seq\":7,\"inputNs\":1,\"lineNs\":2}",
            CommandScreenshotInput.GatedLine(captured, GrabGate.Consent, 3, 7, 1, 2));
        Expect("an unnamed system window's line", "{\"type\":\"capture\",\"chord\":\"alt\",\"windowId\":1," +
            "\"x\":0,\"y\":0,\"width\":1,\"height\":1,\"pid\":1,\"guard\":\"system\"}",
            CommandScreenshotInput.CaptureLine("alt", 1, 0, 0, 1, 1, 1, null, 0, null, WindowGuard.SystemWindow,
                false));
    }

    private static bool ExitThenEnter(WorkerSlot slot)
    {
        slot.Exit();
        return slot.TryEnter();
    }

    // site-match.samples.tsv: "<entry or ->\t<address bar value>", against the default list.
    private static void SiteMatchCases(string samples, string defaults)
    {
        string[] entries = defaults.Split('|');
        int count = 0;
        foreach (string line in File.ReadAllLines(samples, Encoding.UTF8))
        {
            if (line.Length == 0 || line[0] == '#') continue;
            string[] sample = line.Split(new char[] { '\t' }, 2);
            bool plain;
            string matched = SiteMatch.Find(sample[1], entries, out plain);
            Expect("site sample " + sample[1], sample[0], matched ?? "-");
            count++;
        }
        Expect("site samples were read", "True", (count >= 25).ToString());
        bool unused;
        Expect("matches only entries still on the list", "-",
            SiteMatch.Find("web.whatsapp.com", new[] { "signal.exe" }, out unused) ?? "-");
        Expect("an entry with a path", "example.com/notes",
            SiteMatch.Find("example.com/notes/1", new[] { "example.com/notes" }, out unused));
        Expect("an exe name is no site", "False", SiteMatch.IsSite("web.whatsapp.exe").ToString());
    }

    private static string Blank(int width, int height, Func<int, int, int> pixel)
    {
        return BlankCheck.Blank(width, height, pixel) ? "blank" : "picture";
    }

    private static void BlankCheckCases()
    {
        Expect("all black", "blank", Blank(1920, 1080, delegate(int x, int y) { return 0; }));
        Expect("all black, alpha ignored", "blank",
            Blank(1920, 1080, delegate(int x, int y) { return x % 2 == 0 ? unchecked((int)0xFF000000) : 0; }));
        Expect("one flat colour", "blank", Blank(800, 600, delegate(int x, int y) { return 0x336699; }));
        int dx = BlankCheck.Sample(5, 800), dy = BlankCheck.Sample(11, 600);
        Expect("one sampled pixel 1 off is a picture", "picture",
            Blank(800, 600, delegate(int x, int y) { return x == dx && y == dy ? 0x000001 : 0; }));
        Expect("a gradient", "picture", Blank(800, 600, delegate(int x, int y) { return x; }));
        Expect("a 1 x 1 window", "blank", Blank(1, 1, delegate(int x, int y) { return 7; }));
        Expect("samples are cell centres, inside", "25 775 0 1",BlankCheck.Sample(0, 800) + " " + BlankCheck.Sample(15, 800) + " " +
            BlankCheck.Sample(0, 1) + " " + BlankCheck.Sample(15, 2));
    }

    private static string GrabDirectory(params string[] args)
    {
        return CommandScreenshotInput.GrabDirectory(args) ?? "none";
    }

    private static void GrabDirectoryCases()
    {
        string root = Path.Combine(Path.GetTempPath(), Path.GetRandomFileName());
        string missing = Path.Combine(root, "4321");
        Expect("a grab directory that is missing at launch is kept", missing, GrabDirectory("--grab-dir", missing));
        Expect("a relative grab directory is refused", "none", GrabDirectory("--grab-dir", "grabs"));
        Expect("no grab directory", "none|none", GrabDirectory() + "|" + GrabDirectory("--grab-dir"));
        try
        {
            string name;
            WindowGrabber grabber = new WindowGrabber(null, missing);
            Expect("the first grab makes the directory", "True", grabber.Write(new byte[] { 1 }, out name).ToString());
            string first = Path.Combine(missing, name);
            Expect("the grab is in it", "True", File.Exists(first).ToString());
            Directory.Delete(missing, true);
            Expect("a directory removed since is made again", "True", grabber.Write(new byte[] { 1 }, out name).ToString());
            Expect("a directory that cannot be made fails the grab", "False",
                new WindowGrabber(null, Path.Combine(missing, name)).Write(new byte[] { 1 }, out name).ToString());
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }

    private static void ClockAndLineCases()
    {
        Expect("QPC ticks at 10 MHz in ns", "12345678900",
            ChordClock.Nanoseconds(123456789, 10000000).ToString(CultureInfo.InvariantCulture));
        Expect("a year of uptime at 3 GHz does not overflow", "31536000000000001",
            ChordClock.Nanoseconds(94608000000000003L, 3000000000L).ToString(CultureInfo.InvariantCulture));
        Expect("the input time is the key's age before detection", "958000000",
            ChordClock.InputNs(1000000000, 42).ToString(CultureInfo.InvariantCulture));
        Expect("a tick from the future counts as no age", "1000000000",
            ChordClock.InputNs(1000000000, -5).ToString(CultureInfo.InvariantCulture));

        string line = CommandScreenshotInput.CaptureLine("alt", 0x1234, -8, -8, 1936, 1056, 42, "notepad.exe", 43, "Notepad", null, false);
        Expect("the gate's fields follow the identity",
            "{\"type\":\"capture\",\"chord\":\"alt\",\"windowId\":4660,\"x\":-8,\"y\":-8,\"width\":1936," +
            "\"height\":1056,\"pid\":42,\"ownerPid\":43,\"process\":\"notepad.exe\",\"app\":\"Notepad\"," +
            "\"gate\":\"allowed\",\"gen\":3,\"seq\":7,\"inputNs\":958000000,\"lineNs\":1003000000}",
            CommandScreenshotInput.GatedLine(line, GrabGate.Allowed, 3, 7, 958000000, 1003000000));
        Expect("a window that blocks screenshots says so, after its guard",
            "{\"type\":\"capture\",\"chord\":\"alt\",\"windowId\":1,\"x\":0,\"y\":0,\"width\":1,\"height\":1,\"pid\":1," +
            "\"ownerPid\":2,\"process\":\"keepassxc.exe\",\"app\":\"KeePassXC\",\"guard\":\"password\",\"protected\":true," +
            "\"gate\":\"protected\",\"gen\":3,\"seq\":7,\"inputNs\":1,\"lineNs\":2}",
            CommandScreenshotInput.GatedLine(CommandScreenshotInput.CaptureLine("alt", 1, 0, 0, 1, 1, 1, "keepassxc.exe",
                2, "KeePassXC", WindowGuard.PasswordManager, true), GrabGate.Protected, 3, 7, 1, 2));
        Expect("a grab refused for a window that blocks screenshots by then",
            "{\"type\":\"grab\",\"seq\":8,\"failed\":\"protected\"}", GrabLine.Failed(8, GrabLine.Protected));
        Expect("a grab line names only its file", "{\"type\":\"grab\",\"seq\":7,\"file\":\"" + new string('a', 32) +
            ".png\",\"grabNs\":1050000000}", GrabLine.Saved(7, new string('a', 32) + ".png", 1050000000));
        Expect("a failed grab carries only its code", "{\"type\":\"grab\",\"seq\":8,\"failed\":\"blank\"}",
            GrabLine.Failed(8, GrabLine.Blank));
    }

    private static int Main(string[] args)
    {
        if (args.Length != 11)
        {
            Console.WriteLine("Usage: gesture-test.exe <site-match.samples.tsv> <default sensitive list, |-joined> " +
                "<denied-names.samples.tsv> <the helper's four deny flags, each with its list>");
            return 2;
        }
        Expect("both Alt fires once, at the second press", "1@1",
            Run(Down(LAlt, 0), Down(RAlt, 30), Up(LAlt, 100), Up(RAlt, 120), Up(RAlt, 130)));
        Expect("both Ctrl fires the Ctrl chord, on the last release", "2@3",
            Run(Down(LCtrl, 0), Down(RCtrl, 30), Up(RCtrl, 100), Up(LCtrl, 120)));
        Expect("Left Alt + AltGr with a marked Left Ctrl", "1@2",
            Run(Down(LAlt, 0), MarkedDown(LCtrl, 40), Down(RAlt, 40), Up(LAlt, 100), MarkedUp(LCtrl, 120),
                Up(RAlt, 120)));
        Expect("Left Alt + AltGr with an unmarked Left Ctrl 20 ms before Right Alt", "1@2",
            Run(Down(LAlt, 0), Down(LCtrl, 40), Down(RAlt, 60), Up(LAlt, 100), Up(LCtrl, 120), Up(RAlt, 120)));
        Expect("AltGr (unmarked, 50 ms) then Left Alt", "1@2",
            Run(Down(LCtrl, 0), Down(RAlt, 50), Down(LAlt, 80), Up(LAlt, 100), Up(LCtrl, 110), Up(RAlt, 110)));

        Expect("lone AltGr, marked", "",
            Run(MarkedDown(LCtrl, 0), Down(RAlt, 0), MarkedUp(LCtrl, 80), Up(RAlt, 80)));
        Expect("lone AltGr, unmarked", "",
            Run(Down(LCtrl, 0), Down(RAlt, 5), Up(LCtrl, 80), Up(RAlt, 80)));
        Expect("AltGr+Q, marked", "",
            Run(MarkedDown(LCtrl, 0), Down(RAlt, 0), Down(Q, 50), Up(Q, 80), MarkedUp(LCtrl, 100), Up(RAlt, 100)));
        Expect("AltGr+Q, unmarked", "",
            Run(Down(LCtrl, 0), Down(RAlt, 5), Down(Q, 50), Up(Q, 80), Up(LCtrl, 100), Up(RAlt, 100)));
        Expect("Left Ctrl + Left Alt (the HUD chord)", "",
            Run(Down(LCtrl, 0), Down(LAlt, 30), Up(LAlt, 100), Up(LCtrl, 110)));
        Expect("Shift after both Alt are down does not undo the capture", "1@1",
            Run(Down(LAlt, 0), Down(RAlt, 20), Down(LShift, 40), Up(LShift, 60), Up(LAlt, 80), Up(RAlt, 90)));
        Expect("a key pressed before the second Alt blocks the Alt chord", "",
            Run(Down(LAlt, 0), Down(LShift, 20), Down(RAlt, 40), Up(LShift, 60), Up(RAlt, 80), Up(LAlt, 90)));
        Expect("both Ctrl plus Shift", "",
            Run(Down(LCtrl, 0), Down(RCtrl, 20), Down(LShift, 40), Up(LShift, 60), Up(LCtrl, 80), Up(RCtrl, 90)));
        Expect("both Alt held longer than 1.5 s already fired at the second press", "1@1",
            Run(Down(LAlt, 0), Down(RAlt, 20), Up(LAlt, 1600), Up(RAlt, 1610)));
        Expect("a second Alt more than 1.5 s after the first does not fire", "",
            Run(Down(LAlt, 0), Down(RAlt, 1501), Up(RAlt, 1550), Up(LAlt, 1560)));
        Expect("both Ctrl held longer than 1.5 s", "",
            Run(Down(LCtrl, 0), Down(RCtrl, 20), Up(LCtrl, 1600), Up(RCtrl, 1610)));
        Expect("two separate taps", "",
            Run(Down(LAlt, 0), Up(LAlt, 50), Down(RAlt, 100), Up(RAlt, 150)));

        Expect("the Alt chord fires once per episode while both keys auto-repeat", "1@1",
            Run(Down(LAlt, 0), Down(RAlt, 20), Down(LAlt, 300), Down(RAlt, 300), Down(LAlt, 330), Down(RAlt, 330),
                Up(LAlt, 400), Up(RAlt, 410)));
        Expect("releasing one Alt and pressing it again does not fire again", "1@1",
            Run(Down(LAlt, 0), Down(RAlt, 20), Up(LAlt, 100), Down(LAlt, 150), Up(RAlt, 200), Up(LAlt, 210)));
        Expect("a key after the chord fired does not undo it, and auto-repeat does not fire again", "1@1",
            Run(Down(LAlt, 0), Down(RAlt, 20), Down(Q, 40), Up(Q, 60), Down(LAlt, 300), Down(RAlt, 330),
                Up(LAlt, 400), Up(RAlt, 410)));
        Expect("auto-repeat does not re-arm a blocked episode", "",
            Run(Down(LAlt, 0), Down(Q, 10), Up(Q, 30), Down(RAlt, 40), Down(LAlt, 300), Down(RAlt, 330),
                Up(LAlt, 400), Up(RAlt, 410)));
        Expect("auto-repeat of a key held at start does not re-arm", "",
            Run(Held(LAlt), Down(LAlt, 100), Down(RAlt, 120), Up(RAlt, 200), Up(LAlt, 210)));
        Expect("a key held at start blocks only its episode", "1@5",
            Run(Held(LAlt), Down(RAlt, 120), Up(RAlt, 200), Up(LAlt, 210), Down(LAlt, 300), Down(RAlt, 320),
                Up(LAlt, 400), Up(RAlt, 410)));

        Expect("a mouse click during the episode cancels it", "",
            Run(Down(LCtrl, 0), Down(RCtrl, 20), Click(50), Up(RCtrl, 100), Up(LCtrl, 110)));
        Expect("a mouse button or wheel before the second Alt cancels the Alt chord", "",
            Run(Down(LAlt, 0), Click(10), Down(RAlt, 20), Up(LAlt, 100), Up(RAlt, 110)));
        Expect("a mouse button or wheel after the Alt chord fired does not undo it", "1@1",
            Run(Down(LAlt, 0), Down(RAlt, 20), Click(30), Up(LAlt, 100), Up(RAlt, 110)));
        Expect("a mouse click before the episode does not cancel it", "1@2",
            Run(Click(0), Down(LAlt, 10), Down(RAlt, 20), Up(LAlt, 100), Up(RAlt, 110)));

        Expect("a lost release keeps the next chord from firing without Prune", "",
            Run(Down(LAlt, 0), Down(LAlt, 2000), Down(RAlt, 2020), Up(LAlt, 2100), Up(RAlt, 2110)));
        Expect("after Prune a stuck key clears and the next chord fires", "1@4",
            Run(Down(LAlt, 0), PruneAll(2000), Down(LAlt, 2000), PruneAll(2020), Down(RAlt, 2020), Up(LAlt, 2100),
                Up(RAlt, 2110)));
        Expect("Prune leaves a recent episode alone", "1@2",
            Run(Down(LAlt, 0), PruneAll(20), Down(RAlt, 20), Up(LAlt, 100), Up(RAlt, 110)));
        Expect("a marked release of a Left Ctrl tracked normally clears it", "1@5",
            Run(Down(LCtrl, 0), Down(RAlt, 200), MarkedUp(LCtrl, 300), Up(RAlt, 300), Down(LAlt, 400), Down(RAlt, 420),
                Up(LAlt, 500), Up(RAlt, 510)));

        Expect("normalise Left Ctrl (0x1D)", "A2 down", Normalized(Press(LeftCtrlKey, 0)));
        Expect("normalise Right Ctrl (0x1D + E0)", "A3 up", Normalized(Release(RightCtrlKey, 0)));
        Expect("normalise AltGr's Ctrl marked 0x21D", "A2 down synthetic", Normalized(Press(AltGrCtrlMarked, 0)));
        Expect("normalise AltGr's Ctrl marked 0x21D, released", "A2 up synthetic",
            Normalized(Release(AltGrCtrlMarked, 0)));
        Expect("normalise AltGr's Ctrl as 0x38 + E0 (not Right Ctrl)", "A2 down synthetic",
            Normalized(Press(AltGrCtrlScan38, 0)));
        Expect("normalise Ctrl injected without a scan code as a synthetic Left Ctrl", "A2 down synthetic",
            Normalized(Press(InjectedLeftCtrl, 0)));
        Expect("normalise Right Ctrl injected without a scan code as a synthetic Left Ctrl", "A2 up synthetic",
            Normalized(Release(InjectedRightCtrl, 0)));
        Expect("normalise Left Alt", "A4 down", Normalized(Press(LeftAltKey, 0)));
        Expect("normalise Right Alt", "A5 up", Normalized(Release(RightAltKey, 0)));
        Expect("normalise Left Shift", "A0 down", Normalized(Press(LeftShiftKey, 0)));
        Expect("normalise Right Shift", "A1 down", Normalized(Press(RightShiftKey, 0)));
        Expect("a letter keeps its virtual key", "51 down", Normalized(new[] { 0x10, 0, Q, 0 }));
        Expect("VK 0xFF (no virtual key) is ignored", "ignored", Normalized(new[] { 0x45, 0, 0xFF, 0 }));

        Expect("a button press blocks", "True", RawInput.PressOrWheel(0x1).ToString());
        Expect("an X2 press blocks", "True", RawInput.PressOrWheel(0x100).ToString());
        Expect("a wheel blocks", "True", RawInput.PressOrWheel(0x400).ToString());
        Expect("a horizontal wheel blocks", "True", RawInput.PressOrWheel(0x800).ToString());
        Expect("a button release does not block", "False", RawInput.PressOrWheel(0x2).ToString());
        Expect("a bare move does not block", "False", RawInput.PressOrWheel(0).ToString());

        // The cross-trigger table, appshot side; hud-modifier-gesture.test.cs has the HUD side.
        Expect("cross-trigger: Left Ctrl + Left Alt tap (the HUD) captures nothing", "",
            RunRaw(Press(LeftCtrlKey, 0), Press(LeftAltKey, 30), Release(LeftAltKey, 100),
                Release(LeftCtrlKey, 120)));
        Expect("cross-trigger: AltGr (marked 0x21D) captures nothing", "",
            RunRaw(Press(AltGrCtrlMarked, 0), Press(RightAltKey, 0), Release(AltGrCtrlMarked, 80),
                Release(RightAltKey, 80)));
        Expect("cross-trigger: AltGr (0x38 + E0) captures nothing", "",
            RunRaw(Press(AltGrCtrlScan38, 0), Press(RightAltKey, 0), Release(AltGrCtrlScan38, 80),
                Release(RightAltKey, 80)));
        Expect("cross-trigger: Left Alt + Right Alt is the Alt chord", "1@1",
            RunRaw(Press(LeftAltKey, 0), Press(RightAltKey, 30), Release(LeftAltKey, 100), Release(RightAltKey, 120)));
        Expect("cross-trigger: Left Ctrl + Right Ctrl is the Ctrl chord", "2@3",
            RunRaw(Press(LeftCtrlKey, 0), Press(RightCtrlKey, 30), Release(RightCtrlKey, 100),
                Release(LeftCtrlKey, 120)));
        Expect("cross-trigger: Left Alt + AltGr (marked 0x21D) is the Alt chord", "1@2",
            RunRaw(Press(LeftAltKey, 0), Press(AltGrCtrlMarked, 40), Press(RightAltKey, 40), Release(LeftAltKey, 100),
                Release(AltGrCtrlMarked, 120), Release(RightAltKey, 120)));
        Expect("cross-trigger: Left Alt + AltGr (0x38 + E0) is the Alt chord", "1@2",
            RunRaw(Press(LeftAltKey, 0), Press(AltGrCtrlScan38, 40), Press(RightAltKey, 40), Release(LeftAltKey, 100),
                Release(AltGrCtrlScan38, 120), Release(RightAltKey, 120)));
        // A marked Ctrl needs no timing: it is AltGr's however late its Right Alt comes.
        Expect("Left Alt + AltGr (marked 0x21D) with Right Alt 80 ms later is the Alt chord", "1@2",
            RunRaw(Press(LeftAltKey, 0), Press(AltGrCtrlMarked, 40), Press(RightAltKey, 120), Release(LeftAltKey, 200),
                Release(AltGrCtrlMarked, 220), Release(RightAltKey, 220)));

        // Ctrl injected without a scan code reads as AltGr's synthetic Ctrl, which the chord ignores:
        // it can never complete the both-Ctrl chord, and leaves nothing held behind.
        Expect("injected Left + Right Ctrl without a scan code captures nothing", "",
            RunRaw(Press(InjectedLeftCtrl, 0), Press(InjectedRightCtrl, 30), Release(InjectedRightCtrl, 100),
                Release(InjectedLeftCtrl, 120)));
        Expect("physical Left Ctrl + injected Right Ctrl captures nothing, then a real Ctrl chord fires", "2@7",
            RunRaw(Press(LeftCtrlKey, 0), Press(InjectedRightCtrl, 30), Release(LeftCtrlKey, 100),
                Release(InjectedRightCtrl, 120), Press(LeftCtrlKey, 300), Press(RightCtrlKey, 330),
                Release(RightCtrlKey, 400), Release(LeftCtrlKey, 420)));
        Expect("an injected Ctrl tap leaves no key held: the next both-Ctrl chord fires", "2@5",
            RunRaw(Press(InjectedLeftCtrl, 0), Release(InjectedLeftCtrl, 50), Press(LeftCtrlKey, 200),
                Press(RightCtrlKey, 230), Release(RightCtrlKey, 300), Release(LeftCtrlKey, 320)));

        string line = CommandScreenshotInput.CaptureLine("alt", 0x1234, -8, -8, 1936, 1056, 42, "notepad.exe", 43,
            "Notepad", null, false);
        Expect("the capture line carries the rect, the resolved process and its app name",
            "{\"type\":\"capture\",\"chord\":\"alt\",\"windowId\":4660,\"x\":-8,\"y\":-8,\"width\":1936," +
            "\"height\":1056,\"pid\":42,\"ownerPid\":43,\"process\":\"notepad.exe\",\"app\":\"Notepad\"}", line);
        Expect("an unidentified owner leaves process and app out",
            "{\"type\":\"capture\",\"chord\":\"ctrl\",\"windowId\":1,\"x\":0,\"y\":0,\"width\":1," +
            "\"height\":1,\"pid\":1}", CommandScreenshotInput.CaptureLine("ctrl", 1, 0, 0, 1, 1, 1, null, 0, null, null,
                false));
        Expect("an app name is kept when the process is not a plain name",
            "{\"type\":\"capture\",\"chord\":\"alt\",\"windowId\":1,\"x\":0,\"y\":0,\"width\":1," +
            "\"height\":1,\"pid\":1,\"app\":\"Caf\\u00e9\"}",
            CommandScreenshotInput.CaptureLine("alt", 1, 0, 0, 1, 1, 1, "caf\u00e9.exe", 0, "Caf\u00e9", null,
                false));
        AppNameCases();
        Expect("a name needing escaping is left out", "False",
            CommandScreenshotInput.PlainProcessName("a\"b.exe").ToString());
        Expect("a non-ASCII name is left out", "False",
            CommandScreenshotInput.PlainProcessName("caf\u00e9.exe").ToString());
        Expect("a plain name with space, dash and underscore is kept", "True",
            CommandScreenshotInput.PlainProcessName("My App_2-x.exe").ToString());
        Expect("260 characters are kept", "True", CommandScreenshotInput.PlainProcessName(new string('a', 260)).ToString());
        Expect("261 characters are left out", "False",
            CommandScreenshotInput.PlainProcessName(new string('a', 261)).ToString());
        Expect("an empty name is left out", "False", CommandScreenshotInput.PlainProcessName("").ToString());

        ConsentWatchCases();
        RaiseGateCases();
        StillWindowCases();
        ForegroundWaitCases();
        TargetCheckCases();
        ProtectedWindowCases();
        ReadLinesCases();
        GrabGateCases();
        SiteMatchCases(args[0], args[1]);
        string[] lists = new string[8];
        Array.Copy(args, 3, lists, 0, lists.Length);
        WindowGuardCases(args[2], lists);
        BlankCheckCases();
        GrabDirectoryCases();
        ClockAndLineCases();

        foreach (string failure in Failures) Console.WriteLine("FAIL " + failure);
        if (Failures.Count > 0) return 1;
        Console.WriteLine("assertions passed");
        return 0;
    }
}
