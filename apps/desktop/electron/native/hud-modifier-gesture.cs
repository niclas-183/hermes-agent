// The same bounded, release-only gesture contract as hud-modifier-gesture.h.
// No key history is retained, only which keys are down and the current
// chord's summary.
internal sealed class HudModifierGesture
{
    private uint modifiers;
    private bool started, both, blocked, releasing;
    private long began;

    internal bool Update(uint next, bool held, bool interrupted, long now)
    {
        if (held || interrupted || (next & ~3u) != 0) blocked = true;
        uint pressed = next & ~modifiers;
        if (releasing && pressed != 0) blocked = true;
        if ((modifiers & ~next) != 0) releasing = true;
        if (modifiers == 0 && !blocked && (next == 1 || next == 2))
        {
            started = true;
            began = now;
        }
        if (next != 0 && !started) blocked = true;
        if (next == 3 && started) both = true;
        bool summon = next == 0 && both && !blocked && now >= began && now - began <= 500;
        modifiers = next;
        if (next == 0 && !held)
        {
            started = both = blocked = releasing = false;
            began = 0;
        }
        return summon;
    }
}

// Which keys and mouse buttons are down, folded into the gesture's inputs:
// bit 1 is either Ctrl, bit 2 Left Alt, bit 4 anything that rules the tap out.
// Keys are RawInput.NormalizeKey codes. AltGr's synthetic Ctrl counts as Left
// Ctrl, so the Right Alt that always follows it blocks the tap.
internal sealed class HudModifierKeys
{
    private readonly HudModifierGesture gesture = new HudModifierGesture();
    private readonly bool[] keys = new bool[256];
    private uint buttons;

    // Keys or buttons already held (at start, after a device change) block
    // until all are released.
    internal void Reset(bool[] down, uint heldButtons, long now)
    {
        for (int key = 0; key < keys.Length; key++) keys[key] = key < down.Length && down[key];
        buttons = heldButtons;
        gesture.Update(Modifiers(), Held(), true, now);
    }

    internal bool Key(int key, bool down, long now)
    {
        // Auto-repeat, or any key but Ctrl and Left Alt.
        bool interrupted = keys[key] == down ||
            (key != RawInput.LeftCtrl && key != RawInput.RightCtrl && key != RawInput.LeftAlt);
        keys[key] = down;
        return gesture.Update(Modifiers(), Held(), interrupted, now);
    }

    // Any button or wheel event interrupts; a bare move does not.
    internal bool Mouse(int buttonFlags, long now)
    {
        buttons = RawInput.Buttons(buttons, buttonFlags);
        return gesture.Update(Modifiers(), Held(), buttonFlags != 0, now);
    }

    private static bool ModifierKey(int key)
    {
        return (key >= RawInput.LeftShift && key <= RawInput.RightAlt) || key == 0x5B || key == 0x5C ||
            key == 0x10 || key == 0x11 || key == 0x12;
    }

    private uint Modifiers()
    {
        uint value = (keys[RawInput.LeftCtrl] || keys[RawInput.RightCtrl]) ? 1u : 0u;
        if (keys[RawInput.LeftAlt]) value |= 2;
        // Right Alt includes AltGr. It must never summon the HUD while typing.
        if (keys[RawInput.RightAlt] || keys[RawInput.LeftShift] || keys[RawInput.RightShift] || keys[0x5B] ||
            keys[0x5C] || (keys[RawInput.LeftCtrl] && keys[RawInput.RightCtrl])) value |= 4;
        return value;
    }

    private bool Held()
    {
        if (buttons != 0) return true;
        for (int key = 8; key < 255; key++)
            if (keys[key] && !ModifierKey(key)) return true;
        return false;
    }
}
