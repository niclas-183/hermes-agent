// Windows screenshot chord: both Alt keys or both Ctrl keys, nothing else.
//
// The Alt chord fires on the second press, like the macOS helper, so the
// capture happens before an Alt release can open the focused app's menu bar;
// once it has fired, later keys, mouse input or time no longer cancel it. The
// Ctrl chord fires on the final release: with AltGr layouts (German, ...)
// Windows sends a synthetic Left Ctrl just before Right Alt, and when Raw Input
// does not mark it, that Left Ctrl can only be classified once the next event
// is seen.
//
// No Win32 calls and no key history: only which keys are down now and a summary
// of the current episode (first press until every key is released).
using System;

internal sealed class CommandScreenshotGesture
{
    private const int LeftCtrl = 0xA2, RightCtrl = 0xA3, LeftAlt = 0xA4, RightAlt = 0xA5;
    private const int CtrlPair = 1 | 2, AltPair = 4 | 8;
    private const long Limit = 1500, AltGrDelay = 50;

    private readonly bool[] down = new bool[256];
    private int held, pressed;
    private bool blocked, altTogether, ctrlTogether, provisional, provisionalNew, syntheticUp;
    private long began, provisionalAt;

    private static int Bit(int key)
    {
        if (key == LeftCtrl) return 1;
        if (key == RightCtrl) return 2;
        if (key == LeftAlt) return 4;
        if (key == RightAlt) return 8;
        return 0;
    }

    // Whether the key was already down before this event: another key-down of it is auto-repeat.
    internal bool Down(int key)
    {
        return key >= 0 && key < down.Length && down[key];
    }

    // Returns 0 for nothing, 1 for the Alt chord, 2 for the Ctrl chord.
    internal int Update(int key, bool isDown, bool synthetic, long now)
    {
        if (key < 0 || key > 255) return 0;
        if (provisional)
        {
            // An unmarked Left Ctrl followed at once by Right Alt was AltGr's
            // synthetic half: forget it and ignore its release.
            provisional = false;
            if (key == RightAlt && isDown && down[LeftCtrl] && now - provisionalAt <= AltGrDelay)
            {
                down[LeftCtrl] = false;
                held--;
                if (provisionalNew) pressed &= ~1;
                syntheticUp = true;
            }
        }
        if (key == LeftCtrl)
        {
            if (isDown && synthetic)
            {
                syntheticUp = true;
                return 0;
            }
            // Only a release whose press was swallowed is swallowed; a marked
            // release of a press tracked normally must clear the key.
            if (!isDown && syntheticUp)
            {
                syntheticUp = false;
                return 0;
            }
        }
        if (isDown)
        {
            if (down[key]) return 0; // auto-repeat neither blocks nor re-arms
            if (held == 0)
            {
                began = now;
                pressed = 0;
                blocked = altTogether = ctrlTogether = false;
            }
            down[key] = true;
            held++;
            int bit = Bit(key);
            if (bit == 0) blocked = true;
            if (key == LeftCtrl)
            {
                provisional = true;
                provisionalAt = now;
                provisionalNew = (pressed & 1) == 0;
            }
            pressed |= bit;
            if (down[LeftAlt] && down[RightAlt] && !altTogether)
            {
                altTogether = true;
                if (pressed == AltPair && !blocked && now - began <= Limit) return 1;
            }
            if (down[LeftCtrl] && down[RightCtrl]) ctrlTogether = true;
            return 0;
        }
        if (!down[key]) return 0;
        down[key] = false;
        held--;
        if (held > 0 || blocked || now - began > Limit) return 0;
        if (pressed == CtrlPair && ctrlTogether) return 2;
        return 0;
    }

    // A mouse button or wheel during an episode (Ctrl+click multi-select,
    // Ctrl+wheel zoom) cancels it.
    internal void Block()
    {
        if (held > 0) blocked = true;
    }

    // Keys held when listening starts (or after a device change) block until
    // every key is released.
    internal void Reset(bool[] keys)
    {
        held = 0;
        for (int key = 0; key < down.Length; key++)
        {
            down[key] = key < keys.Length && keys[key];
            if (down[key]) held++;
        }
        blocked = held > 0;
        pressed = 0;
        altTogether = ctrlTogether = provisional = syntheticUp = false;
        began = 0;
    }

    // A release Raw Input never delivered (secure desktop after Win+L, an
    // elevated window taking focus) would leave a key held forever. Once the
    // episode is too old to fire anyway, drop keys that are no longer down.
    internal void Prune(Func<int, bool> stillDown, long now)
    {
        if (held == 0 || now - began <= Limit) return;
        for (int key = 0; key < down.Length; key++)
        {
            if (down[key] && !stillDown(key))
            {
                down[key] = false;
                held--;
            }
        }
    }
}
