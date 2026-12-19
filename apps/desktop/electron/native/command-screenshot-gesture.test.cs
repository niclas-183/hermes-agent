// Replays input scripts against command-screenshot-gesture.cs. Built and run on
// Windows by command-screenshot-gesture-native.test.ts with the in-box csc.
using System;
using System.Collections.Generic;

internal static class CommandScreenshotGestureTest
{
    private const int LCtrl = 0xA2, RCtrl = 0xA3, LAlt = 0xA4, RAlt = 0xA5, LShift = 0xA0, Q = 0x51;
    private const int Mouse = -1, Prune = -2, HeldAtStart = -3;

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

    private static void Expect(string name, string expected, string actual)
    {
        if (expected != actual) Failures.Add(name + ": expected \"" + expected + "\", got \"" + actual + "\"");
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

        foreach (string failure in Failures) Console.WriteLine("FAIL " + failure);
        if (Failures.Count > 0) return 1;
        Console.WriteLine("assertions passed");
        return 0;
    }
}
