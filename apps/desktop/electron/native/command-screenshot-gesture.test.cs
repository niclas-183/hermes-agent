// Replays input scripts against command-screenshot-gesture.cs, and Raw Input
// events through raw-input-win.cs's normaliser into it. Built with the helper's
// own sources and run on Windows by command-screenshot-gesture-native.test.ts
// with the in-box csc.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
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
        gate.Chord(now);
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
        once.Chord(5000);
        Expect("the next chord allows one raise again", "ok 4660 42", Gate(once, "raise 4660 42", 5010));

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
        Expect("an overlong line is dropped whole", "|unwatch", Lines("\n" + new string('x', 129) + "\nunwatch\n"));
        Expect("128 characters are kept", new string('x', 128), Lines(new string('x', 128) + "\n"));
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

    private static int Main()
    {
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
            "Notepad");
        Expect("the capture line carries the rect, the resolved process and its app name",
            "{\"type\":\"capture\",\"chord\":\"alt\",\"windowId\":4660,\"x\":-8,\"y\":-8,\"width\":1936," +
            "\"height\":1056,\"pid\":42,\"ownerPid\":43,\"process\":\"notepad.exe\",\"app\":\"Notepad\"}", line);
        Expect("an unidentified owner leaves process and app out",
            "{\"type\":\"capture\",\"chord\":\"ctrl\",\"windowId\":1,\"x\":0,\"y\":0,\"width\":1," +
            "\"height\":1,\"pid\":1}", CommandScreenshotInput.CaptureLine("ctrl", 1, 0, 0, 1, 1, 1, null, 0, null));
        Expect("an app name is kept when the process is not a plain name",
            "{\"type\":\"capture\",\"chord\":\"alt\",\"windowId\":1,\"x\":0,\"y\":0,\"width\":1," +
            "\"height\":1,\"pid\":1,\"app\":\"Caf\\u00e9\"}",
            CommandScreenshotInput.CaptureLine("alt", 1, 0, 0, 1, 1, 1, "caf\u00e9.exe", 0, "Caf\u00e9"));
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
        ForegroundWaitCases();
        ReadLinesCases();

        foreach (string failure in Failures) Console.WriteLine("FAIL " + failure);
        if (Failures.Count > 0) return 1;
        Console.WriteLine("assertions passed");
        return 0;
    }
}
