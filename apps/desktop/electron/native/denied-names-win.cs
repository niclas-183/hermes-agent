// Which windows are denied: the process list, and the name rules over a window's
// title, app name and package id. Shared by both Windows screenshot helpers, so
// the resident one asks before a picture (WindowGuard) by exactly the rules the
// per-gesture one refuses text by. The lists themselves come from Hermes as
// arguments (command-screenshot-text.ts holds them).
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

// The name deny-list's one rule, mirrored by nameMatcher in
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

internal static class WindowDenial
{
    private const int TitleMaxChars = 512;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder text, int capacity);

    // For another process's window GetWindowText reads the stored caption without
    // sending WM_GETTEXT, so a hung target cannot block it.
    internal static string Title(IntPtr window)
    {
        StringBuilder title = new StringBuilder(TitleMaxChars + 1);
        GetWindowText(window, title, title.Capacity);
        return title.ToString().Trim();
    }

    // A comma-separated list of executable names.
    internal static HashSet<string> Processes(string value)
    {
        HashSet<string> processes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string name in value.Split(','))
            if (name.Trim().Length > 0) processes.Add(name.Trim());
        return processes;
    }

    // "process" for the hosted app's process for a UWP window, else "name" for
    // its title, app name or package id: a password manager in a browser tab
    // or a frame host window is denied too. Null: not denied.
    internal static string By(WindowOwner owner, string title, HashSet<string> processes, HashSet<string> names)
    {
        if (processes.Contains(owner.Process)) return "process";
        bool named = DeniedNames.Matches(names, title) || DeniedNames.Matches(names, owner.App) ||
            DeniedNames.Matches(names, owner.Aumid);
        return named ? "name" : null;
    }
}
