// Built by the C# compiler included with Windows' .NET Framework, together with
// raw-input-win.cs (the passive Raw Input plumbing) and hud-modifier-gesture.cs.
// Only readiness, errors and "summon" leave this process; no key data does.
using System;
using System.Diagnostics;

internal sealed class HudModifierInput : IRawInputListener
{
    private readonly HudModifierKeys keys = new HudModifierKeys();
    private readonly Stopwatch clock = Stopwatch.StartNew();

    public void Key(int key, bool down, bool synthetic)
    {
        Summon(keys.Key(key, down, clock.ElapsedMilliseconds));
    }

    public void Mouse(int buttonFlags)
    {
        Summon(keys.Mouse(buttonFlags, clock.ElapsedMilliseconds));
    }

    public void Resync()
    {
        bool[] down = new bool[256];
        for (int key = 8; key < 255; key++) down[key] = RawInput.IsKeyDown(key);
        keys.Reset(down, RawInput.HeldButtons(), clock.ElapsedMilliseconds);
    }

    private static void Summon(bool summon)
    {
        if (summon) RawInputMonitor.Emit("{\"type\":\"summon\"}");
    }

    [STAThread]
    private static int Main(string[] args)
    {
        return RawInputMonitor.Run(args, "Hermes HUD modifier input", delegate() { return new HudModifierInput(); });
    }
}
