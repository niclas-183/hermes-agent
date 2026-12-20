// Replays Raw Input events through raw-input-win.cs's normaliser and
// HudModifierKeys, the path the Windows HUD helper runs. Built with the
// helper's own sources and run on Windows by command-screenshot-gesture-native.test.ts with
// the in-box csc.
using System;
using System.Collections.Generic;

internal static class HudModifierGestureTest
{
    // RI_KEY_BREAK, RI_KEY_E0; VK_SHIFT, VK_CONTROL, VK_MENU.
    private const int Break = 1, E0 = 2, VkShift = 0x10, VkCtrl = 0x11, VkAlt = 0x12;
    private const int MouseEvent = -1;

    // { MakeCode, Flags, VKey } as Raw Input reports each physical key.
    private static readonly int[] LCtrl = { 0x1D, 0, VkCtrl };
    private static readonly int[] RCtrl = { 0x1D, E0, VkCtrl };
    private static readonly int[] LAlt = { 0x38, 0, VkAlt };
    private static readonly int[] RAlt = { 0x38, E0, VkAlt };
    private static readonly int[] LShift = { 0x2A, 0, VkShift };
    // AltGr's synthetic Ctrl half: marked 0x21D, or (de-DE) Right Alt's scan code with E0.
    private static readonly int[] AltGrCtrlMarked = { 0x21D, 0, VkCtrl };
    private static readonly int[] AltGrCtrlScan38 = { 0x38, E0, VkCtrl };
    // Ctrl injected without a scan code (on-screen keyboards, remote-desktop tools); E0 for Right Ctrl.
    private static readonly int[] InjectedLCtrl = { 0, 0, VkCtrl };
    private static readonly int[] InjectedRCtrl = { 0, E0, VkCtrl };

    private static readonly List<string> Failures = new List<string>();

    private static int[] Down(int[] key, int time) { return new[] { key[0], key[1], key[2], time }; }
    private static int[] Up(int[] key, int time) { return new[] { key[0], key[1] | Break, key[2], time }; }
    // RAWMOUSE.usButtonFlags: 0x1 left down, 0x2 left up, 0 a bare move.
    private static int[] Mouse(int buttonFlags, int time) { return new[] { MouseEvent, buttonFlags, 0, time }; }

    // Each summon as "summon@step", comma separated; "" when nothing fired.
    private static string Run(params int[][] steps)
    {
        HudModifierKeys keys = new HudModifierKeys();
        keys.Reset(new bool[256], 0, 0);
        List<string> fired = new List<string>();
        for (int i = 0; i < steps.Length; i++)
        {
            int[] step = steps[i];
            bool summon;
            if (step[0] == MouseEvent) summon = keys.Mouse(step[1], step[3]);
            else
            {
                int key;
                bool down, synthetic;
                if (!RawInput.NormalizeKey(step[0], step[1], step[2], out key, out down, out synthetic)) continue;
                summon = keys.Key(key, down, step[3]);
            }
            if (summon) fired.Add("summon@" + i);
        }
        return string.Join(",", fired);
    }

    private static void Expect(string name, string expected, string actual)
    {
        if (expected != actual) Failures.Add(name + ": expected \"" + expected + "\", got \"" + actual + "\"");
    }

    private static int Main()
    {
        // The cross-trigger table, HUD side; command-screenshot-gesture.test.cs has the appshot side.
        Expect("cross-trigger: Left Ctrl + Left Alt tap summons", "summon@3",
            Run(Down(LCtrl, 0), Down(LAlt, 30), Up(LAlt, 100), Up(LCtrl, 120)));
        Expect("cross-trigger: AltGr (marked 0x21D) does not summon", "",
            Run(Down(AltGrCtrlMarked, 0), Down(RAlt, 0), Up(AltGrCtrlMarked, 80), Up(RAlt, 80)));
        Expect("cross-trigger: AltGr (0x38 + E0) does not summon", "",
            Run(Down(AltGrCtrlScan38, 0), Down(RAlt, 0), Up(AltGrCtrlScan38, 80), Up(RAlt, 80)));
        Expect("cross-trigger: Left Alt + Right Alt does not summon", "",
            Run(Down(LAlt, 0), Down(RAlt, 30), Up(LAlt, 100), Up(RAlt, 120)));
        Expect("cross-trigger: Left Ctrl + Right Ctrl does not summon", "",
            Run(Down(LCtrl, 0), Down(RCtrl, 30), Up(RCtrl, 100), Up(LCtrl, 120)));
        Expect("cross-trigger: Left Alt + AltGr (marked 0x21D) does not summon", "",
            Run(Down(LAlt, 0), Down(AltGrCtrlMarked, 40), Down(RAlt, 40), Up(LAlt, 100), Up(AltGrCtrlMarked, 120),
                Up(RAlt, 120)));
        Expect("cross-trigger: Left Alt + AltGr (0x38 + E0) does not summon", "",
            Run(Down(LAlt, 0), Down(AltGrCtrlScan38, 40), Down(RAlt, 40), Up(LAlt, 100), Up(AltGrCtrlScan38, 120),
                Up(RAlt, 120)));

        Expect("Right Ctrl + Left Alt, released Ctrl first, summons", "summon@3",
            Run(Down(RCtrl, 0), Down(LAlt, 30), Up(RCtrl, 100), Up(LAlt, 120)));
        Expect("a tap longer than 500 ms does not summon", "",
            Run(Down(LCtrl, 0), Down(LAlt, 30), Up(LAlt, 450), Up(LCtrl, 501)));
        Expect("Shift during the tap blocks it", "",
            Run(Down(LCtrl, 0), Down(LAlt, 30), Down(LShift, 50), Up(LShift, 60), Up(LAlt, 100), Up(LCtrl, 120)));
        Expect("a click during the tap blocks it", "",
            Run(Down(LCtrl, 0), Down(LAlt, 30), Mouse(0x1, 50), Mouse(0x2, 60), Up(LAlt, 100), Up(LCtrl, 120)));
        Expect("a bare mouse move during the tap does not block it", "summon@4",
            Run(Down(LCtrl, 0), Down(LAlt, 30), Mouse(0, 50), Up(LAlt, 100), Up(LCtrl, 120)));
        Expect("auto-repeat during the tap blocks it", "",
            Run(Down(LCtrl, 0), Down(LAlt, 30), Down(LAlt, 60), Up(LAlt, 100), Up(LCtrl, 120)));
        Expect("a blocked attempt does not stop the next tap", "summon@7",
            Run(Down(LAlt, 0), Down(RAlt, 30), Up(LAlt, 100), Up(RAlt, 120),
                Down(LCtrl, 200), Down(LAlt, 230), Up(LAlt, 300), Up(LCtrl, 320)));

        // Ctrl injected without a scan code reads as Left Ctrl: it still makes the tap with Left Alt,
        // and next to another Ctrl it never summons or leaves a key held.
        Expect("injected Ctrl without a scan code + Left Alt tap summons", "summon@3",
            Run(Down(InjectedLCtrl, 0), Down(LAlt, 30), Up(LAlt, 100), Up(InjectedLCtrl, 120)));
        Expect("injected Right Ctrl (E0) without a scan code + Left Alt tap summons", "summon@3",
            Run(Down(InjectedRCtrl, 0), Down(LAlt, 30), Up(InjectedRCtrl, 100), Up(LAlt, 120)));
        Expect("Left Ctrl + injected Right Ctrl does not summon", "",
            Run(Down(LCtrl, 0), Down(InjectedRCtrl, 30), Up(InjectedRCtrl, 100), Up(LCtrl, 120)));
        Expect("injected Left + Right Ctrl does not summon, and the next tap still does", "summon@7",
            Run(Down(InjectedLCtrl, 0), Down(InjectedRCtrl, 30), Up(InjectedRCtrl, 100), Up(InjectedLCtrl, 120),
                Down(LCtrl, 200), Down(LAlt, 230), Up(LAlt, 300), Up(LCtrl, 320)));

        foreach (string failure in Failures) Console.WriteLine("FAIL " + failure);
        if (Failures.Count > 0) return 1;
        Console.WriteLine("assertions passed");
        return 0;
    }
}
