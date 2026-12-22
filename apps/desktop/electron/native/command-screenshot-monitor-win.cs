// Built by the C# compiler included with Windows' .NET Framework, together with
// raw-input-win.cs (the passive Raw Input plumbing), window-identity-win.cs,
// denied-names-win.cs, address-bar-win.cs and command-screenshot-gesture.cs. It
// reports which window is in front when the chord fires, and whether it is a password
// manager or a Windows sign-in or security window (WindowGuard), or one whose app blocks
// screenshots of it (WindowIdentity.Protected), which is never grabbed. When main's policy
// says the window needs no consent (GrabGate), it grabs that one window at once into
// main's private grab directory (WindowGrabber); everything else is left to main, which
// asks first and captures with Electron's desktopCapturer. While main shows the sensitive-app
// prompt it also reports, content-free, whether the person moved on (ConsentWatch).
// Right after a chord it may bring Hermes's own window forward, when main asks
// (RaiseGate), and it turns off Windows' open transition on main's overlay windows
// (StillWindow). A custom shortcut is registered by main, which only says that it was pressed
// (ShortcutFire); from there it is captured exactly as a chord is. For one with Alt the
// helper injects its only key, which means nothing to any app (MenuMask).
using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// What the sensitive-app prompt's watch reports while the prompt is up but not in
// front (Hermes runs in the background when the chord fires, so the prompt often
// cannot take focus): the person went back to typing, clicked somewhere else, or
// another window came to the front. Consent defaults to no, so main cancels. The
// events carry no key, window or title; each kind is sent at most once per watch.
internal sealed class ConsentWatch
{
    internal const string KeyEvent = "key", OutsideEvent = "outside", AwayEvent = "away";
    // Raw Input button 1-5 down. A release, a wheel or a move is not a click.
    private const int ButtonDownFlags = 0x155;
    private long prompt, target;
    private bool keySent, outsideSent, awaySent;

    internal bool Active
    {
        get { return prompt != 0; }
    }

    // "watch <prompt hwnd> <target hwnd>" (decimal) starts a watch, "unwatch" ends it.
    // False, and nothing changes, for any other line.
    internal bool Command(string line)
    {
        string[] parts = line.Split(' ');
        if (parts.Length == 1 && parts[0] == "unwatch")
        {
            prompt = target = 0;
            return true;
        }
        long promptId, targetId;
        if (parts.Length != 3 || parts[0] != "watch" || !Handle(parts[1], out promptId) ||
            !Handle(parts[2], out targetId) || promptId == targetId)
            return false;
        prompt = promptId;
        target = targetId;
        keySent = outsideSent = awaySent = false;
        return true;
    }

    private static bool Handle(string text, out long value)
    {
        return long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value) && value > 0 &&
            value <= 0xffffffffL;
    }

    // Ctrl, Alt, Shift and Win never cancel: the chord's own releases, a held Ctrl's
    // auto-repeat and AltGr's synthetic Ctrl all arrive while the prompt is up.
    internal static bool Modifier(int key)
    {
        return (key >= 0x10 && key <= 0x12) || (key >= RawInput.LeftShift && key <= RawInput.RightAlt) ||
            key == 0x5B || key == 0x5C;
    }

    internal static bool ButtonDown(int buttonFlags)
    {
        return (buttonFlags & ButtonDownFlags) != 0;
    }

    // pressed: a new key-down. The repeats of a key that was already down when the prompt came, a custom
    // shortcut's own above all, say nothing about the person, and neither does its release.
    // foreground: the root of the window in front when the key arrived.
    internal string Key(int key, bool pressed, long foreground)
    {
        if (!Active || !pressed || Modifier(key) || foreground == prompt || keySent) return null;
        keySent = true;
        return KeyEvent;
    }

    // underCursor: the root window under the cursor, 0 if none. A click on the prompt
    // (even its few pixels of shadow room, which take the click too) is not outside.
    internal string Mouse(int buttonFlags, long foreground, long underCursor)
    {
        if (!Active || !ButtonDown(buttonFlags) || foreground == prompt || underCursor == prompt || outsideSent)
            return null;
        outsideSent = true;
        return OutsideEvent;
    }

    // A null foreground is a switch in progress, not a window.
    internal string Foreground(long foreground)
    {
        if (!Active || foreground == 0 || foreground == prompt || foreground == target || awaySent) return null;
        awaySent = true;
        return AwayEvent;
    }

    internal static string Line(string consentEvent)
    {
        return "{\"type\":\"consent\",\"event\":\"" + consentEvent + "\"}";
    }
}

// A stdin line "<verb> <hwnd> <pid>" naming one of Hermes's own windows (decimal;
// hwnd 1..0xffffffff, pid > 0). Whether the pid really owns the window is checked where
// the window is used.
internal static class WindowCommand
{
    // False for any other line.
    internal static bool Parse(string line, string verb, out long window, out uint pid)
    {
        window = 0;
        pid = 0;
        string[] parts = line.Split(' ');
        return parts.Length == 3 && parts[0] == verb &&
            long.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out window) &&
            window > 0 && window <= 0xffffffffL &&
            uint.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out pid) && pid > 0;
    }
}

// Main's "still <hwnd> <pid>" for each hidden appshot overlay window: Windows must not play
// its open transition (a fade and a scale) over the flash. Electron has no API for it. It only
// changes how Hermes's own window opens, so unlike a raise it needs no chord.
internal static class StillWindow
{
    internal const string Verb = "still";
    // The reply's reasons besides a failing HRESULT: never a title, class or process name.
    internal const string Ok = "ok", WrongWindow = "window";

    internal static string Code(int result)
    {
        return result == 0 ? Ok : "0x" + result.ToString("X8", CultureInfo.InvariantCulture);
    }

    internal static string Line(string code)
    {
        return "{\"type\":\"still\",\"ok\":" + (code == Ok ? "true" : "false") + ",\"code\":\"" + code + "\"}";
    }
}

// Main's "raise <hwnd> <pid>" after an appshot set to bring Hermes forward. The one
// exception to Hermes never taking the foreground (window-focus-policy.ts): honoured
// only within WindowMs of the person's own chord, once per chord. The time is the
// helper's input clock; a chord counts only when it had a capture target and was not skipped.
internal sealed class RaiseGate
{
    internal const long WindowMs = 3000;
    // The reply's reasons, a fixed set: never a title, class or process name.
    internal const string Ok = "ok", Stale = "stale", WrongWindow = "window", Refused = "refused";
    private long chordAt;
    private bool armed;

    // known: GrabGate.Prefilter's answer. Main ignores a skipped chord, so it allows no raise either, and
    // leaves an earlier chord's as it was.
    internal void Chord(string known, long now)
    {
        if (known == GrabGate.Skip) return;
        chordAt = now;
        armed = true;
    }

    // Null, and nothing changes, for a line that is not a WindowCommand "raise". Stale
    // outside the window or after this chord's raise; Ok means the raise may run, and uses
    // the chord up.
    internal string Request(string line, long now, out long window, out uint pid)
    {
        if (!WindowCommand.Parse(line, "raise", out window, out pid)) return null;
        if (!armed || now < chordAt || now - chordAt > WindowMs) return Stale;
        armed = false;
        return Ok;
    }

    internal static string Line(string reason)
    {
        return "{\"type\":\"raised\",\"ok\":" + (reason == Ok ? "true" : "false") + ",\"reason\":\"" + reason + "\"}";
    }
}

// Main's "fire": the person pressed the custom shortcut main registered (RegisterHotKey, through Electron).
// Main has dropped a held key's repeats already. The helper does not look for the press in Raw Input: whether a
// key RegisterHotKey consumed shows up there is not documented, and with Sticky Keys its modifiers are up by then.
internal static class ShortcutFire
{
    // Main's line; the trigger on policy and capture lines.
    internal const string Line = "fire", Trigger = "custom";

    // Under a chord it is a press from before the person changed the trigger: ignored. Without a policy main
    // decides, as it does for a chord.
    internal static bool Counts(GrabPolicy policy)
    {
        return policy == null || policy.Chord == Trigger;
    }
}

// RegisterHotKey keeps the shortcut's own key from the app in front, which then sees Alt go down and up alone
// and opens its menu bar. A key in between prevents that. VK 0xE8 is unassigned: no keyboard sends it and no app
// acts on it, which is why AutoHotkey uses it for the same purpose. It counts only while Alt is still down, so
// it is sent before anything else. Windows keeps it from an elevated window (UIPI), whose menu may then open.
internal static class MenuMask
{
    // Alt: VK_MENU, either one.
    internal const int Key = 0xE8, Alt = 0x12;
    // KEYEVENTF_KEYUP.
    private const uint KeyUp = 2;

    [DllImport("user32.dll", EntryPoint = "keybd_event")]
    private static extern void SendKey(byte key, byte scanCode, uint flags, UIntPtr extra);

    internal static void Send()
    {
        SendKey((byte)Key, 0, 0, UIntPtr.Zero);
        SendKey((byte)Key, 0, KeyUp, UIntPtr.Zero);
    }
}

// Main's "policy <gen>\t<chord>\t<hermesPid>\t<pending>\t<browsers>": the chord the person set
// ("alt" or "ctrl", or "custom" for main's own shortcut, which skips both chords), Hermes's own
// process id, the sensitive entries that still ask plus the allowed sites that may give less than the
// level says (exe names and site entries, '|'-joined, lower case) and the browsers whose address bar is
// checked for such a site. gen > 0 numbers it; capture lines echo it. Never changed once parsed: the
// input thread hands the same instance to a chord's worker.
internal sealed class GrabPolicy
{
    internal const string Prefix = "policy ";
    internal readonly long Generation;
    internal readonly string Chord;
    internal readonly uint HermesPid;
    internal readonly ReadOnlyCollection<string> Sites;
    private readonly HashSet<string> pending, browsers;

    private GrabPolicy(long generation, string chord, uint hermesPid, List<string> pending, List<string> browsers)
    {
        Generation = generation;
        Chord = chord;
        HermesPid = hermesPid;
        this.pending = new HashSet<string>(pending, StringComparer.Ordinal);
        this.browsers = new HashSet<string>(browsers, StringComparer.Ordinal);
        List<string> sites = new List<string>();
        foreach (string entry in pending)
            if (SiteMatch.IsSite(entry)) sites.Add(entry);
        Sites = sites.AsReadOnly();
    }

    internal bool Asks(string process)
    {
        return pending.Contains(process);
    }

    internal bool Browser(string process)
    {
        return browsers.Contains(process);
    }

    // Null for anything but a well-formed policy line.
    internal static GrabPolicy Parse(string line)
    {
        if (!line.StartsWith(Prefix, StringComparison.Ordinal)) return null;
        string[] parts = line.Substring(Prefix.Length).Split('\t');
        long generation;
        uint hermesPid;
        if (parts.Length != 5 ||
            !long.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out generation) || generation <= 0 ||
            (parts[1] != "alt" && parts[1] != "ctrl" && parts[1] != ShortcutFire.Trigger) ||
            !uint.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out hermesPid) || hermesPid == 0)
            return null;
        List<string> pending = Entries(parts[3]);
        List<string> browsers = Entries(parts[4]);
        return pending == null || browsers == null ? null : new GrabPolicy(generation, parts[1], hermesPid, pending, browsers);
    }

    // "" is no entry; an empty entry, or one that is not lower case, makes the line malformed.
    private static List<string> Entries(string field)
    {
        List<string> entries = new List<string>();
        if (field.Length == 0) return entries;
        foreach (string entry in field.Split('|'))
        {
            if (entry.Length == 0 || entry != entry.ToLowerInvariant()) return null;
            entries.Add(entry);
        }
        return entries;
    }
}

// Which windows never have a picture taken unasked: password managers (main asks first) and
// Windows' own sign-in, UAC and security prompts (never captured). The same rules the text
// helper refuses to read a window by (WindowDenial). The lists are arguments, not part of the
// policy line, so no chord is ever judged without them: without all four the helper does not run.
internal sealed class WindowGuard
{
    internal const string PasswordManager = "password", SystemWindow = "system";
    private const string PasswordProcesses = "--deny-passwords", SystemProcesses = "--deny-system",
        PasswordNames = "--deny-password-names", SystemNames = "--deny-system-names";
    internal const string Usage = "Usage: command-screenshot-monitor.exe " + PasswordProcesses + " a.exe,b.exe " +
        SystemProcesses + " a.exe,b.exe " + PasswordNames + " \"Name One,Name Two\" " + SystemNames +
        " \"Name One,Name Two\" [--grab-dir path]\n   or: command-screenshot-monitor.exe --verify window pid owner-pid " +
        "process none|password <the same four lists>";
    private static readonly HashSet<string> NoNames = new HashSet<string>();
    private readonly HashSet<string> passwordProcesses, systemProcesses, passwordNames, systemNames;

    private WindowGuard(HashSet<string> passwordProcesses, HashSet<string> systemProcesses,
        HashSet<string> passwordNames, HashSet<string> systemNames)
    {
        this.passwordProcesses = passwordProcesses;
        this.systemProcesses = systemProcesses;
        this.passwordNames = passwordNames;
        this.systemNames = systemNames;
    }

    // Null unless all four lists are there, each with an entry.
    internal static WindowGuard Parse(string[] args)
    {
        WindowGuard guard = new WindowGuard(WindowDenial.Processes(Value(args, PasswordProcesses)),
            WindowDenial.Processes(Value(args, SystemProcesses)), DeniedNames.Keys(Value(args, PasswordNames)),
            DeniedNames.Keys(Value(args, SystemNames)));
        return guard.passwordProcesses.Count == 0 || guard.systemProcesses.Count == 0 ||
            guard.passwordNames.Count == 0 || guard.systemNames.Count == 0 ? null : guard;
    }

    // "" when the flag or its value is missing: the next flag is no value.
    private static string Value(string[] args, string flag)
    {
        int index = Array.IndexOf(args, flag);
        return index < 0 || index + 1 >= args.Length || args[index + 1].StartsWith("--", StringComparison.Ordinal)
            ? "" : args[index + 1];
    }

    // PasswordManager, SystemWindow or null; a window on both lists is the stricter SystemWindow.
    // owner is null for a window whose process could not be identified: its title still counts.
    // The system names do not count in a browser's (or an Electron app's) window: Windows' own
    // windows are never one, and a page may well be titled "Windows Security | Microsoft Learn".
    // The text helper still denies such a page by its name: it costs only text, title and URL,
    // while this class would refuse the picture too, with nothing the person could allow.
    // They are not narrowed further, to Explorer's and unidentified windows say, though that also
    // catches a Word document called "Windows Security": the credential dialog Windows draws inside
    // any app's own process has exactly that title, and only its title tells it apart.
    internal string Class(WindowOwner owner, string title, string windowClass)
    {
        if (Matches(owner, title, systemProcesses, AddressBar.Browser(windowClass) ? NoNames : systemNames))
            return SystemWindow;
        return Matches(owner, title, passwordProcesses, passwordNames) ? PasswordManager : null;
    }

    // The window's class as it is now: a browser keeps its window and process when the tab changes.
    internal string Of(IntPtr window)
    {
        WindowOwner owner;
        WindowIdentity.Identify(window, out owner);
        return Class(owner, WindowDenial.Title(window), WindowIdentity.ClassName(window));
    }

    // Whether what was decided about a window of class expected ("none" or PasswordManager) still
    // covers it, now that its class is now: a password manager needs its own yes, a system window has none.
    internal static bool Covers(string expected, string now)
    {
        return now == null || (now == PasswordManager && expected == PasswordManager);
    }

    // Whether an address bar's value is on a password manager's host, as main checks it
    // (approveAppshot): a web vault whose tab title does not name it. False when the host is unclear.
    internal bool Vault(string url)
    {
        string host = SiteMatch.Host(url);
        return host != null && DeniedNames.Matches(passwordNames, host);
    }

    private static bool Matches(WindowOwner owner, string title, HashSet<string> processes, HashSet<string> names)
    {
        return owner == null ? DeniedNames.Matches(names, title)
            : WindowDenial.By(owner, title, processes, names) != null;
    }
}

// Whether the helper may grab the chord's window at once, before main has seen the chord.
// "consent" does NOT mean "show a prompt": it means "no early grab", and main's own path
// decides as it always has (approveAppshot: its own site probe, the prompt for a sensitive
// entry, then the capture). A window WindowGuard names is always "consent" too: main asks about it,
// or refuses it. So everything this gate cannot tell for sure (no policy yet, an unidentified
// owner, a browser whose address bar is unreadable, password-protected, still busy with an earlier
// read or not read within ReadMs) costs only the old, slower path, and no pixel of a sensitive app
// or site is ever taken before it is known not to be one.
// "skip": a chord that is not the one the person set, or Hermes's own window. Main ignores it as
// it always has: no read, no grab, no request, no prompt.
// "protected": the window's app blocks screenshots of it, which PrintWindow may not honour. No read and
// no grab; main's own path refuses it by name, before any prompt.
// The input thread keeps the current policy and answers Prefilter (no waiting); a chord's worker
// answers Decide on the snapshot it was handed.
internal sealed class GrabGate
{
    internal const string Allowed = "allowed", Consent = "consent", Protected = "protected", Skip = "skip";
    // How long a chord's worker waits for a browser's address bar.
    internal const int ReadMs = 150;
    private GrabPolicy policy;

    // The current policy, null while there is none. Read and written on the input thread only.
    internal GrabPolicy Policy
    {
        get { return policy; }
    }

    // True for a policy line. A malformed one clears the policy: no early grab until a good one.
    internal bool Command(string line)
    {
        if (line != "policy" && !line.StartsWith(GrabPolicy.Prefix, StringComparison.Ordinal)) return false;
        policy = GrabPolicy.Parse(line);
        return true;
    }

    internal void Clear()
    {
        policy = null;
    }

    // What can be told without reading anything: Skip, Protected, Consent, or null when a worker must decide.
    // process: the owner's lower-case exe as the capture line reports it, null when unidentified;
    // pid and ownerPid: the window's and its resolved owner's (0 when unidentified);
    // guard: the window's WindowGuard class, null for an ordinary window;
    // isProtected: whether its app blocks screenshots of it (WindowIdentity.Protected).
    internal static string Prefilter(GrabPolicy policy, string chord, uint pid, uint ownerPid, string process,
        string guard, bool isProtected)
    {
        if (policy == null) return Consent;
        if (chord != policy.Chord || pid == policy.HermesPid || ownerPid == policy.HermesPid) return Skip;
        if (isProtected) return Protected;
        if (guard != null || process == null || process == WindowIdentity.FrameHostProcess || policy.Asks(process))
            return Consent;
        return null;
    }

    // The whole answer. readUrl: the address bar's value, or null when it cannot tell (bounded by
    // the caller); asked only for a browser while a site is pending (it still asks, or is allowed with
    // a limit), never on Prefilter's. vault: whether that address is a password manager's
    // (WindowGuard.Vault). While no site is pending, nothing is read, so there is no such check before
    // the picture.
    internal static string Decide(GrabPolicy policy, string chord, uint pid, uint ownerPid, string process,
        string guard, bool isProtected, Func<string> readUrl, Func<string, bool> vault)
    {
        string known = Prefilter(policy, chord, pid, ownerPid, process, guard, isProtected);
        if (known != null) return known;
        if (policy.Browser(process) && policy.Sites.Count > 0 && !OffSite(readUrl, policy.Sites, vault))
            return Consent;
        return Allowed;
    }

    // True only for a URL read in time that is on no pending site and no password manager's.
    private static bool OffSite(Func<string> readUrl, IEnumerable<string> sites, Func<string, bool> vault)
    {
        string url;
        try
        {
            url = readUrl();
        }
        catch (Exception)
        {
            return false;
        }
        bool plain;
        return url != null && SiteMatch.Find(url, sites, out plain) == null && plain && !vault(url);
    }
}

// At most one chord worker runs at a time: claimed on the input thread, released by the worker.
internal sealed class WorkerSlot
{
    private int busy;

    internal bool TryEnter()
    {
        return Interlocked.CompareExchange(ref busy, 1, 0) == 0;
    }

    internal void Exit()
    {
        Interlocked.Exchange(ref busy, 0);
    }
}

// What a chord's worker needs, gathered on the input thread and never changed after.
internal sealed class ChordTarget
{
    internal readonly string Chord, Process, Guard, IdentityLine;
    internal readonly bool Protected;
    internal readonly IntPtr Window;
    internal readonly uint Pid, OwnerPid;
    internal readonly long Seq, InputNs;

    internal ChordTarget(string chord, IntPtr window, uint pid, uint ownerPid, string process, string guard,
        bool isProtected, string identityLine, long seq, long inputNs)
    {
        Chord = chord;
        Window = window;
        Pid = pid;
        OwnerPid = ownerPid;
        Process = process;
        Guard = guard;
        Protected = isProtected;
        IdentityLine = identityLine;
        Seq = seq;
        InputNs = inputNs;
    }
}

// matchSite (appshot-policy.ts) for the gate: the site entry an address bar's value is on, or
// null. The scheme is optional and only http(s) can match; the host must equal the entry's
// (case-folded, one trailing dot and one leading "www." ignored, no other subdomain wildcard), and
// an entry's one path segment the URL's first (case-folded). plain is false when the value is one
// this small parser may read differently from a browser's URL parser (a host that is not plain
// ASCII, a port that is not a number, an escape in the first path segment, a dot segment or a
// backslash anywhere in the path): the gate then never grabs early.
// site-match.samples.tsv holds the cases both implementations are checked against.
internal static class SiteMatch
{
    private static readonly Regex Scheme = new Regex("^[a-z][a-z0-9+.-]*://",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex Executable = new Regex("^[a-z0-9_.-][a-z0-9_ .-]{0,255}\\.exe\\z",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex SiteEntry = new Regex(
        "^(?=[^/]{1,253}(?:/|\\z))(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?" +
        "(?:/[a-z0-9._~-]{1,64})?\\z", RegexOptions.CultureInvariant);
    private static readonly char[] AuthorityEnd = { '/', '?', '#', '\\' }, PathEnd = { '?', '#' };

    // A site entry as appshot-policy.ts's site(): no exe name, a lower-case host and at most one segment.
    internal static bool IsSite(string entry)
    {
        return !Executable.IsMatch(entry) && SiteEntry.IsMatch(entry);
    }

    internal static string Find(string url, IEnumerable<string> entries, out bool plain)
    {
        string host, segment;
        plain = Parse(url, out host, out segment);
        if (host == null) return null;
        string bare = Bare(host);
        foreach (string entry in entries)
        {
            if (!IsSite(entry)) continue;
            int slash = entry.IndexOf('/');
            string entryHost = slash < 0 ? entry : entry.Substring(0, slash);
            if (Bare(entryHost) == bare && (slash < 0 || entry.Substring(slash + 1) == segment)) return entry;
        }
        return null;
    }

    // The lower-case host of an http(s) address, or null: another scheme, or not plain.
    internal static string Host(string url)
    {
        string host, segment;
        Parse(url, out host, out segment);
        return host;
    }

    // Chrome's address bar hides a leading "www.", so an entry with one must match without it.
    private static string Bare(string host)
    {
        return host.StartsWith("www.", StringComparison.Ordinal) ? host.Substring(4) : host;
    }

    // host null: nothing can match (another scheme, or not plain).
    private static bool Parse(string url, out string host, out string segment)
    {
        host = segment = null;
        string rest = url;
        if (Scheme.IsMatch(url))
        {
            int colon = url.IndexOf("://", StringComparison.Ordinal);
            string scheme = url.Substring(0, colon).ToLowerInvariant();
            // file:, chrome: and the like: never a site, read exactly as matchSite reads them.
            if (scheme != "http" && scheme != "https") return true;
            rest = url.Substring(colon + 3);
        }
        int end = rest.IndexOfAny(AuthorityEnd);
        string authority = end < 0 ? rest : rest.Substring(0, end);
        string path = end < 0 ? "" : rest.Substring(end);
        int pathEnd = path.IndexOfAny(PathEnd);
        if (pathEnd >= 0) path = path.Substring(0, pathEnd);
        authority = authority.Substring(authority.LastIndexOf('@') + 1);
        int port = authority.IndexOf(':');
        if (port >= 0)
        {
            if (!Port(authority.Substring(port + 1))) return false;
            authority = authority.Substring(0, port);
        }
        string name = authority.ToLowerInvariant();
        if (name.EndsWith(".", StringComparison.Ordinal)) name = name.Substring(0, name.Length - 1);
        // "" or "/first/...": its first segment is the second piece.
        string[] segments = path.ToLowerInvariant().Split('/');
        string first = segments.Length > 1 ? segments[1] : "";
        if (!PlainHost(name) || !PlainPath(segments) || first.IndexOf('%') >= 0) return false;
        host = name;
        segment = first;
        return true;
    }

    // False when a browser would resolve the path to another one, whose first segment may differ
    // ("x/../app" is "app"): a dot segment, "%2e" standing for a dot, or a backslash read as a slash.
    private static bool PlainPath(string[] segments)
    {
        foreach (string segment in segments)
            if (segment == "." || segment == ".." || segment.IndexOf('\\') >= 0 ||
                segment.IndexOf("%2e", StringComparison.Ordinal) >= 0)
                return false;
        return true;
    }

    // Empty, or digits up to 65535: what a URL parser accepts.
    private static bool Port(string value)
    {
        if (value.Length == 0) return true;
        int number;
        return value.Length <= 5 && int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out number) &&
            number <= 65535;
    }

    private static bool PlainHost(string name)
    {
        if (name.Length == 0) return false;
        foreach (char c in name)
            if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '-')) return false;
        return true;
    }
}

// A PrintWindow of a window it cannot render (some GPU surfaces) comes back one flat colour,
// mostly black. A 16 x 16 grid of samples, alpha ignored: all equal is blank.
internal static class BlankCheck
{
    internal const int Grid = 16;

    // The index-th of Grid sample positions along an edge of size pixels: cell centres.
    internal static int Sample(int index, int size)
    {
        return (int)((2L * index + 1) * size / (2 * Grid));
    }

    // pixel(x, y): a 0xAARRGGBB value inside a width x height picture.
    internal static bool Blank(int width, int height, Func<int, int, int> pixel)
    {
        int first = pixel(Sample(0, width), Sample(0, height)) & 0xFFFFFF;
        for (int y = 0; y < Grid; y++)
            for (int x = 0; x < Grid; x++)
                if ((pixel(Sample(x, width), Sample(y, height)) & 0xFFFFFF) != first) return false;
        return true;
    }
}

// The chord's times in nanoseconds of the clock Node's process.hrtime.bigint() reads on
// Windows: libuv's uv_hrtime() is uv__hrtime(UV__NANOSEC) (src/uv-common.c), which in
// src/win/util.c divides QueryPerformanceCounter by QueryPerformanceFrequency / 1e9.
// Stopwatch.GetTimestamp() and Stopwatch.Frequency are that same counter and frequency
// (Stopwatch.IsHighResolution on every supported Windows), so main subtracts directly.
internal static class ChordClock
{
    // Integer math in two parts, so a long uptime never overflows.
    internal static long Nanoseconds(long timestamp, long frequency)
    {
        return timestamp / frequency * 1000000000L + timestamp % frequency * 1000000000L / frequency;
    }

    // The input's own time: when the helper saw it, less the milliseconds GetMessageTime's tick says it waited.
    internal static long InputNs(long detectedNs, int ageMs)
    {
        return detectedNs - Math.Max(0, ageMs) * 1000000L;
    }

    internal static long Now()
    {
        return Nanoseconds(Stopwatch.GetTimestamp(), Stopwatch.Frequency);
    }
}

// The grab worker's one line per allowed chord: a file name in main's grab directory, or a
// failure from a fixed set. Never a title, a path or text.
internal static class GrabLine
{
    internal const string Moved = "moved", Protected = "protected", PrintFailed = "printwindow", Blank = "blank",
        EncodeFailed = "encode", WriteFailed = "write";

    internal static string Saved(long seq, string name, long grabNs)
    {
        return string.Format(CultureInfo.InvariantCulture, "{{\"type\":\"grab\",\"seq\":{0},\"file\":\"{1}\",\"grabNs\":{2}}}",
            seq, name, grabNs);
    }

    internal static string Failed(long seq, string code)
    {
        return string.Format(CultureInfo.InvariantCulture, "{{\"type\":\"grab\",\"seq\":{0},\"failed\":\"{1}\"}}", seq, code);
    }
}

// The gate's address-bar read, on an MTA worker (UI Automation wants one, and a call into a hung
// browser cannot be cancelled, only abandoned). One read at a time: while an abandoned read still
// runs, Read answers null at once.
internal sealed class AddressBarReader
{
    private int busy;

    // The URL, or null: no browser or address bar, one being edited, a password field, an error, or not
    // done in timeoutMs.
    internal string Read(IntPtr window, int timeoutMs)
    {
        string windowClass = WindowIdentity.ClassName(window);
        if (!AddressBar.Browser(windowClass)) return null;
        string[] url = new string[1];
        return Run(delegate() { url[0] = AddressBar.Read(window, windowClass); }, timeoutMs) ? url[0] : null;
    }

    // Started from the input thread and never waited for.
    internal void Warm()
    {
        Run(AddressBar.Warm, 0);
    }

    // False when busy, or not done within timeoutMs (0: not waited for at all).
    private bool Run(Action read, int timeoutMs)
    {
        if (Interlocked.CompareExchange(ref busy, 1, 0) != 0) return false;
        Thread worker = new Thread(delegate()
        {
            try
            {
                read();
            }
            catch (Exception)
            {
                // ElementNotAvailableException, COMException, a dead target: no URL.
            }
            finally
            {
                Interlocked.Exchange(ref busy, 0);
            }
        });
        worker.SetApartmentState(ApartmentState.MTA);
        worker.IsBackground = true;
        worker.Start();
        return timeoutMs > 0 && worker.Join(timeoutMs);
    }
}

// The early grab of a window GrabGate allowed, on that chord's worker (ChordWorker), into main's
// grab directory under a random name: exactly one grab line. It first checks that the exact
// window is still the one in front, as --verify does, and never captures another. The window's class
// is judged again just before and just after its pixels: since the chord, the address bar's read alone
// can take ReadMs, long enough for the person to switch to a vault's tab. So is whether its app blocks
// screenshots, which it can turn on at any time.
internal sealed class WindowGrabber
{
    // The longer edge, as Electron's capture path bounds it (quick-entry-capture-win32.ts).
    private const int MaxEdge = 4096;
    // PW_RENDERFULLCONTENT: DirectComposition content too (Chromium, UWP), Windows 8.1 and later.
    private const uint RenderFullContent = 2;
    // DWMWA_EXTENDED_FRAME_BOUNDS; BI_RGB; DIB_RGB_COLORS.
    private const int ExtendedFrameBounds = 9;
    private const uint Rgb = 0, RgbColors = 0;

    // Filled only by P/Invoke out parameters, which CS0649 cannot see under /warnaserror+.
#pragma warning disable 0649
    [StructLayout(LayoutKind.Sequential)]
    private struct GrabRect
    {
        internal int Left, Top, Right, Bottom;
    }

    // BITMAPINFOHEADER. A BI_RGB 32-bpp DIB has no colour table, so CreateDIBSection reads only this.
    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapInfoHeader
    {
        internal uint Size;
        internal int Width, Height;
        internal ushort Planes, BitCount;
        internal uint Compression, SizeImage;
        internal int XPelsPerMeter, YPelsPerMeter;
        internal uint ClrUsed, ClrImportant;
    }
#pragma warning restore 0649

    [DllImport("user32.dll")]
    private static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr window, out GrabRect rect);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmGetWindowBounds(IntPtr window, int attribute, out GrabRect value, int size);
    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfoHeader info, uint usage, out IntPtr bits,
        IntPtr section, uint offset);
    [DllImport("gdi32.dll")]
    private static extern IntPtr SelectObject(IntPtr dc, IntPtr gdiObject);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr gdiObject);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteDC(IntPtr dc);

    private readonly WindowGuard guard;
    private readonly string directory;

    // directory: main's --grab-dir, null without one (then nothing is ever grabbed).
    internal WindowGrabber(WindowGuard guard, string directory)
    {
        this.guard = guard;
        this.directory = directory;
    }

    internal bool Enabled
    {
        get { return directory != null; }
    }

    // The grab line. process, pid and ownerPid are the capture line's identity.
    internal string Grab(long seq, IntPtr window, uint pid, uint ownerPid, string process)
    {
        if (!CommandScreenshotInput.InFront(window.ToInt64().ToString(CultureInfo.InvariantCulture),
                pid.ToString(CultureInfo.InvariantCulture), ownerPid.ToString(CultureInfo.InvariantCulture), process) ||
            guard.Of(window) != null)
            return GrabLine.Failed(seq, GrabLine.Moved);
        byte[] png;
        string failure = Render(window, out png);
        if (failure != null) return GrabLine.Failed(seq, failure);
        string name;
        return Write(png, out name) ? GrabLine.Saved(seq, name, ChordClock.Now()) : GrabLine.Failed(seq, GrabLine.WriteFailed);
    }

    // The window through PrintWindow into a 32-bpp top-down DIB the size of its window rect, cropped
    // to the DWM extended frame (no invisible resize borders), as PNG; null png with a failure code.
    private string Render(IntPtr window, out byte[] png)
    {
        png = null;
        GrabRect frame, bounds;
        if (!GetWindowRect(window, out frame)) return GrabLine.PrintFailed;
        if (DwmGetWindowBounds(window, ExtendedFrameBounds, out bounds, Marshal.SizeOf(typeof(GrabRect))) != 0)
            bounds = frame;
        int width = frame.Right - frame.Left;
        int height = frame.Bottom - frame.Top;
        Rectangle crop = Rectangle.Intersect(new Rectangle(0, 0, Math.Max(width, 0), Math.Max(height, 0)),
            new Rectangle(bounds.Left - frame.Left, bounds.Top - frame.Top, bounds.Right - bounds.Left,
                bounds.Bottom - bounds.Top));
        if (crop.Width <= 0 || crop.Height <= 0) return GrabLine.PrintFailed;
        IntPtr dc = CreateCompatibleDC(IntPtr.Zero);
        if (dc == IntPtr.Zero) return GrabLine.PrintFailed;
        IntPtr dib = IntPtr.Zero, previous = IntPtr.Zero;
        try
        {
            BitmapInfoHeader header = new BitmapInfoHeader();
            header.Size = (uint)Marshal.SizeOf(typeof(BitmapInfoHeader));
            header.Width = width;
            // Negative: top-down rows, so row y starts at y * width * 4.
            header.Height = -height;
            header.Planes = 1;
            header.BitCount = 32;
            header.Compression = Rgb;
            IntPtr bits;
            dib = CreateDIBSection(dc, ref header, RgbColors, out bits, IntPtr.Zero, 0);
            if (dib == IntPtr.Zero) return GrabLine.PrintFailed;
            previous = SelectObject(dc, dib);
            if (WindowIdentity.Protected(window)) return GrabLine.Protected;
            if (!PrintWindow(window, dc, RenderFullContent)) return GrabLine.PrintFailed;
            // Never encoded or written; the bitmap goes in finally.
            if (guard.Of(window) != null) return GrabLine.Moved;
            if (WindowIdentity.Protected(window)) return GrabLine.Protected;
            if (BlankCheck.Blank(crop.Width, crop.Height, delegate(int x, int y)
                {
                    return Marshal.ReadInt32(bits, ((crop.Top + y) * width + crop.Left + x) * 4);
                }))
                return GrabLine.Blank;
            png = Encode(bits, width, height, crop);
            return png == null ? GrabLine.EncodeFailed : null;
        }
        finally
        {
            if (previous != IntPtr.Zero) SelectObject(dc, previous);
            if (dib != IntPtr.Zero) DeleteObject(dib);
            DeleteDC(dc);
        }
    }

    // Format32bppRgb throughout, so whatever PrintWindow left in the alpha byte never reaches the
    // PNG. Bicubic downscaling to MaxEdge, else an exact copy. Null when GDI+ fails.
    private static byte[] Encode(IntPtr bits, int width, int height, Rectangle crop)
    {
        double scale = Math.Min(1.0, (double)MaxEdge / Math.Max(crop.Width, crop.Height));
        int outWidth = Math.Min(MaxEdge, Math.Max(1, (int)Math.Ceiling(crop.Width * scale)));
        int outHeight = Math.Min(MaxEdge, Math.Max(1, (int)Math.Ceiling(crop.Height * scale)));
        try
        {
            using (Bitmap source = new Bitmap(width, height, width * 4, PixelFormat.Format32bppRgb, bits))
            using (Bitmap picture = scale < 1 ? Scaled(source, crop, outWidth, outHeight)
                : source.Clone(crop, PixelFormat.Format32bppRgb))
            using (MemoryStream stream = new MemoryStream())
            {
                picture.Save(stream, ImageFormat.Png);
                return stream.ToArray();
            }
        }
        catch (Exception)
        {
            // GDI+ reports a failed draw or encode as ExternalException, ArgumentException or OutOfMemoryException.
            return null;
        }
    }

    private static Bitmap Scaled(Bitmap source, Rectangle crop, int width, int height)
    {
        Bitmap picture = new Bitmap(width, height, PixelFormat.Format32bppRgb);
        using (Graphics graphics = Graphics.FromImage(picture))
        using (ImageAttributes edges = new ImageAttributes())
        {
            graphics.CompositingMode = CompositingMode.SourceCopy;
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
            // Mirrors the edge pixels instead of blending in transparent black.
            edges.SetWrapMode(WrapMode.TileFlipXY);
            graphics.DrawImage(source, new Rectangle(0, 0, width, height), crop.X, crop.Y, crop.Width, crop.Height,
                GraphicsUnit.Pixel, edges);
        }
        return picture;
    }

    // "<32 lower-case hex>.png", created new: never an existing file. Main makes the directory, but a
    // temp cleaner may have removed it since; a new one inherits the user's own temp folder's permissions.
    internal bool Write(byte[] png, out string name)
    {
        byte[] random = new byte[16];
        using (RNGCryptoServiceProvider generator = new RNGCryptoServiceProvider())
            generator.GetBytes(random);
        name = BitConverter.ToString(random).Replace("-", "").ToLowerInvariant() + ".png";
        string path = Path.Combine(directory, name);
        bool created = false;
        try
        {
            Directory.CreateDirectory(directory);
            using (FileStream file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                created = true;
                file.Write(png, 0, png.Length);
            }
            return true;
        }
        catch (Exception)
        {
            // IOException, UnauthorizedAccessException: a full disk, a directory that cannot be made. An exception
            // left on this worker would end the helper.
            if (created) Delete(path);
            return false;
        }
    }

    private static void Delete(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (IOException)
        {
            // Main clears leftovers when its monitor next starts.
        }
        catch (UnauthorizedAccessException)
        {
            // As above.
        }
    }
}

// --verify: after "Allow", the prompt hides and Windows hands the foreground back,
// which can take a moment. Poll for the exact target until the deadline; never
// accept another window.
internal static class ForegroundWait
{
    internal const int TimeoutMs = 400, StepMs = 25;

    internal static bool Until(Func<bool> check, Func<long> elapsedMs, Action<int> sleep)
    {
        while (true)
        {
            if (check()) return true;
            long left = TimeoutMs - elapsedMs();
            if (left <= 0) return false;
            sleep((int)Math.Min(StepMs, left));
        }
    }
}

// --verify's answer, as its exit code: verifyForeground (appshot-policy.ts) reads it. 2 is the usage error's.
internal static class TargetCheck
{
    internal const int Ok = 0, NotInFront = 1, Protected = 3;

    // inFront: the exact target, as it was judged, is in front. isProtected: its app blocks screenshots of
    // it, which counts wherever it is by now and ends the wait. Read last in each poll, so an Ok is about
    // the window as it is now.
    internal static int Run(Func<bool> inFront, Func<bool> isProtected, Func<long> elapsedMs, Action<int> sleep)
    {
        bool blocked = false;
        bool found = ForegroundWait.Until(delegate()
            {
                bool front = inFront();
                blocked = isProtected();
                return front || blocked;
            }, elapsedMs, sleep);
        return blocked ? Protected : found ? Ok : NotInFront;
    }
}

// One background thread per chord the input thread cannot answer at once: the gate (with its
// bounded address-bar read), then the capture line, then, when allowed, the grab and its line.
// Both lines come from this one thread, so a chord's capture line always comes before its grab
// line. At most one runs at a time (WorkerSlot), and the input thread never waits for it: it is a
// plain MTA thread, so the read's bounded Join pumps no window messages.
internal sealed class ChordWorker
{
    private readonly WorkerSlot slot = new WorkerSlot();
    private readonly AddressBarReader addressBar;
    private readonly WindowGuard guard;
    private readonly WindowGrabber grabber;

    internal ChordWorker(AddressBarReader addressBar, WindowGuard guard, WindowGrabber grabber)
    {
        this.addressBar = addressBar;
        this.guard = guard;
        this.grabber = grabber;
    }

    // False, and nothing started, while an earlier chord's worker still runs. policy: the input
    // thread's snapshot, which this chord is decided on whatever arrives meanwhile.
    internal bool TryStart(GrabPolicy policy, ChordTarget target)
    {
        if (!slot.TryEnter()) return false;
        Thread worker = new Thread(delegate()
        {
            try
            {
                Run(policy, target);
            }
            finally
            {
                slot.Exit();
            }
        });
        worker.IsBackground = true;
        worker.Start();
        return true;
    }

    private void Run(GrabPolicy policy, ChordTarget target)
    {
        string decision = GrabGate.Decide(policy, target.Chord, target.Pid, target.OwnerPid, target.Process,
            target.Guard, target.Protected, delegate() { return addressBar.Read(target.Window, GrabGate.ReadMs); },
            guard.Vault);
        RawInputMonitor.Emit(CommandScreenshotInput.GatedLine(target.IdentityLine, decision, policy.Generation, target.Seq,
            target.InputNs, ChordClock.Now()));
        if (decision == GrabGate.Allowed)
            RawInputMonitor.Emit(grabber.Grab(target.Seq, target.Window, target.Pid, target.OwnerPid, target.Process));
    }
}

internal sealed class CommandScreenshotInput : IRawInputListener, IRawInputCommands
{
    // Filled only by P/Invoke out parameters, which CS0649 cannot see under /warnaserror+.
#pragma warning disable 0649
    [StructLayout(LayoutKind.Sequential)]
    private struct WindowRect
    {
        internal int Left, Top, Right, Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CursorPoint
    {
        internal int X, Y;
    }
#pragma warning restore 0649

    private delegate void WinEventProc(IntPtr hook, uint eventType, IntPtr window, int objectId, int childId,
        uint thread, uint time);

    [DllImport("user32.dll")]
    private static extern int GetMessageTime();
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")]
    private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")]
    private static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr window, out WindowRect rect);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmGetWindowBounds(IntPtr window, int attribute, out WindowRect value, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmGetWindowFlag(IntPtr window, int attribute, out int value, int size);
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out CursorPoint point);
    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(CursorPoint point);
    [DllImport("user32.dll")]
    private static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr module, WinEventProc proc,
        uint process, uint thread, uint flags);
    [DllImport("user32.dll")]
    private static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(uint processId);
    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint attach, uint attachTo, bool doAttach);
    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    // GA_ROOT; EVENT_SYSTEM_FOREGROUND; WINEVENT_OUTOFCONTEXT (delivered through this thread's message loop).
    private const uint RootAncestor = 2, ForegroundEvent = 3, OutOfContext = 0;
    // DWMWA_TRANSITIONS_FORCEDISABLED.
    private const int TransitionsForceDisabled = 3;

    private const int MaxProcessChars = 260;
    // The app name is a label for the chip: short, and main drops a longer one.
    internal const int MaxAppChars = 128;
    private static readonly string[] ShellClasses = { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd" };
    private static readonly Func<int, bool> KeyDown = RawInput.IsKeyDown;

    private readonly CommandScreenshotGesture gesture = new CommandScreenshotGesture();
    // GetMessageTime() is the tick count when the input was posted, so a
    // descheduled helper still sees the real gap between AltGr's two halves.
    // Its 49.7-day wraparound is folded into a clock that never runs backwards.
    private int lastTick = Environment.TickCount;
    private long clock;
    private readonly ConsentWatch consent = new ConsentWatch();
    private readonly RaiseGate raise = new RaiseGate();
    private readonly GrabGate gate = new GrabGate();
    private readonly AddressBarReader addressBar = new AddressBarReader();
    private readonly WindowGuard guard;
    private readonly WindowGrabber grabber;
    private readonly ChordWorker chords;
    // Numbers each capture line, so its grab line can name it. Input thread only.
    private long seq;
    private bool warmed;
    // Held while hooked: the hook calls back through this delegate, so it must not be collected.
    private WinEventProc foregroundProc;
    private IntPtr foregroundHook;

    internal CommandScreenshotInput(WindowGuard guard, string grabDirectory)
    {
        this.guard = guard;
        grabber = new WindowGrabber(guard, grabDirectory);
        chords = new ChordWorker(addressBar, guard, grabber);
    }

    public void Key(int key, bool down, bool synthetic)
    {
        // The helper's own: no gesture and no answer to a prompt.
        if (key == MenuMask.Key) return;
        int tick = GetMessageTime();
        int delta = unchecked(tick - lastTick);
        lastTick = tick;
        if (delta > 0) clock += delta;
        long now = clock;
        if (down) gesture.Prune(KeyDown, now);
        bool repeat = gesture.Down(key);
        int chord = gesture.Update(key, down, synthetic, now);
        if (chord != 0) Capture(chord == 1 ? "alt" : "ctrl", tick, now);
        if (consent.Active) Report(consent.Key(key, down && !repeat, Root(GetForegroundWindow())));
    }

    // The custom shortcut was pressed: the same capture as a chord's, timed at main's line.
    private void Fire()
    {
        if (KeyDown(MenuMask.Alt)) MenuMask.Send();
        Capture(ShortcutFire.Trigger, Environment.TickCount, CommandTime());
    }

    // The clock as of a stdin line: the last input's time plus the ticks since, read
    // without moving the clock, so a command never shifts the chord's own timing.
    private long CommandTime()
    {
        return clock + Math.Max(unchecked(Environment.TickCount - lastTick), 0);
    }

    // Ctrl+click multi-select and Ctrl+wheel zoom are not the chord.
    public void Mouse(int buttonFlags)
    {
        if (RawInput.PressOrWheel(buttonFlags)) gesture.Block();
        if (consent.Active && ConsentWatch.ButtonDown(buttonFlags))
            Report(consent.Mouse(buttonFlags, Root(GetForegroundWindow()), RootUnderCursor()));
    }

    // Main's still line for each overlay window, its raise line after an appshot, its fire line for
    // the custom shortcut, its policy lines for the early grab, and its watch/unwatch lines for the
    // sensitive-app prompt. The foreground hook lives only while a watch does; out of context, it calls
    // back on this thread.
    public void Command(string line)
    {
        long window;
        uint pid;
        string raised = raise.Request(line, CommandTime(), out window, out pid);
        if (raised != null)
        {
            RawInputMonitor.Emit(RaiseGate.Line(raised == RaiseGate.Ok ? Raise(window, pid) : raised));
            return;
        }
        if (WindowCommand.Parse(line, StillWindow.Verb, out window, out pid))
        {
            RawInputMonitor.Emit(StillWindow.Line(Still(window, pid)));
            return;
        }
        if (line == ShortcutFire.Line)
        {
            if (ShortcutFire.Counts(gate.Policy)) Fire();
            return;
        }
        if (gate.Command(line))
        {
            // UI Automation loads on a worker now, not inside the first chord's site check.
            if (!warmed) addressBar.Warm();
            warmed = true;
            return;
        }
        if (!consent.Command(line)) return;
        if (!consent.Active)
        {
            if (foregroundHook != IntPtr.Zero) UnhookWinEvent(foregroundHook);
            foregroundHook = IntPtr.Zero;
            foregroundProc = null;
            return;
        }
        if (foregroundHook == IntPtr.Zero)
        {
            foregroundProc = OnForeground;
            foregroundHook = SetWinEventHook(ForegroundEvent, ForegroundEvent, IntPtr.Zero, foregroundProc, 0, 0,
                OutOfContext);
        }
        // Something else may already have come to the front before the prompt showed.
        Report(consent.Foreground(Root(GetForegroundWindow())));
    }

    // The lost line may have been a policy: no early grab until main sends its next one.
    public void Dropped()
    {
        gate.Clear();
    }

    private void OnForeground(IntPtr hook, uint eventType, IntPtr window, int objectId, int childId, uint thread,
        uint time)
    {
        Report(consent.Foreground(Root(window)));
    }

    private static void Report(string consentEvent)
    {
        if (consentEvent != null) RawInputMonitor.Emit(ConsentWatch.Line(consentEvent));
    }

    // Never a stale or foreign window: only the one Hermes named, still owned by Hermes.
    private static bool Owned(long windowId, uint pid, out IntPtr window)
    {
        // A 32-bit process would overflow on a large handle; HWNDs carry 32 significant bits.
        window = IntPtr.Size == 8 ? new IntPtr(windowId) : new IntPtr(unchecked((int)windowId));
        uint owner;
        return IsWindow(window) && GetWindowThreadProcessId(window, out owner) != 0 && owner == pid;
    }

    // Nothing documents that DWM takes this attribute from another process, or that every
    // Windows 11 build honours it for the open transition, so main gets the HRESULT.
    private static string Still(long windowId, uint pid)
    {
        IntPtr window;
        if (!Owned(windowId, pid, out window)) return StillWindow.WrongWindow;
        int disabled = 1;
        return StillWindow.Code(DwmSetWindowAttribute(window, TransitionsForceDisabled, ref disabled, sizeof(int)));
    }

    // Windows lets a process call SetForegroundWindow only when it is the foreground
    // process, received the last input event, or was granted the right by the foreground
    // process through AllowSetForegroundWindow. Hermes, in the background when the chord
    // fires, is none of these, so its own show() and focus() only flash its taskbar button.
    // It is not documented that a Raw Input sink counts as having received the last input
    // event, so AllowSetForegroundWindow from here may not help on its own. Attaching this
    // thread to the foreground window's thread input shares the foreground's input state
    // for the duration of the call: the widely used and reliable way. It runs only within
    // RaiseGate.WindowMs of the person's own chord, exactly the user-initiated case the
    // foreground lock is meant to allow. No synthetic keys (Alt would open menus), no
    // SendInput for it, no lock-timeout change, no LockSetForegroundWindow; SetFocus is left to
    // Electron's focus() on its own thread.
    private static string Raise(long windowId, uint pid)
    {
        IntPtr window;
        if (!Owned(windowId, pid, out window)) return RaiseGate.WrongWindow;
        // Lets Electron's own focus() right after through too, when this helper holds the right.
        AllowSetForegroundWindow(pid);
        IntPtr front = GetForegroundWindow();
        if (front == window) return RaiseGate.Ok;
        uint frontPid;
        uint self = GetCurrentThreadId();
        uint frontThread = front == IntPtr.Zero ? 0 : GetWindowThreadProcessId(front, out frontPid);
        bool attached = frontThread != 0 && frontThread != self && AttachThreadInput(self, frontThread, true);
        try
        {
            BringWindowToTop(window);
            SetForegroundWindow(window);
        }
        finally
        {
            if (attached) AttachThreadInput(self, frontThread, false);
        }
        return GetForegroundWindow() == window ? RaiseGate.Ok : RaiseGate.Refused;
    }

    private static long Root(IntPtr window)
    {
        return window == IntPtr.Zero ? 0 : GetAncestor(window, RootAncestor).ToInt64();
    }

    private static long RootUnderCursor()
    {
        CursorPoint point;
        return GetCursorPos(out point) ? Root(WindowFromPoint(point)) : 0;
    }

    public void Resync()
    {
        // The generic Shift/Ctrl/Alt codes never arrive from Raw Input after
        // normalization, so they would never be released.
        bool[] keys = new bool[256];
        for (int key = 8; key < 255; key++)
            if (key < 0x10 || key > 0x12) keys[key] = RawInput.IsKeyDown(key);
        gesture.Reset(keys);
    }

    private static bool ShellWindow(IntPtr window)
    {
        return Array.IndexOf(ShellClasses, WindowIdentity.ClassName(window)) >= 0;
    }

    private static bool Cloaked(IntPtr window)
    {
        int cloaked;
        // A failed query (no DWM attribute) counts as not cloaked.
        return DwmGetWindowFlag(window, 14, out cloaked, 4) == 0 && cloaked != 0;
    }

    // inputTick: the chord's key, by GetMessageTime (for the custom shortcut, main's line); now: the
    // same on this listener's clock, for
    // RaiseGate, which counts a chord that had a target and was not skipped. Only the cheap identification runs here, on
    // the input thread; whatever needs a read or a grab goes to the chord's worker, which sends the
    // capture line then.
    private void Capture(string chord, int inputTick, long now)
    {
        long detected = ChordClock.Now();
        // The desktop, the taskbar or a hidden window is not a capture target,
        // and a missed target never broadens into a full-display capture.
        IntPtr window = GetForegroundWindow();
        long id = window.ToInt64();
        if (id <= 0 || id > 0xffffffffL || !IsWindow(window) || !IsWindowVisible(window) || IsIconic(window) ||
            window == GetShellWindow() || window == GetDesktopWindow() || ShellWindow(window) || Cloaked(window))
            return;
        WindowRect bounds;
        if (DwmGetWindowBounds(window, 9, out bounds, Marshal.SizeOf(typeof(WindowRect))) != 0 &&
            !GetWindowRect(window, out bounds))
            return;
        int width = bounds.Right - bounds.Left;
        int height = bounds.Bottom - bounds.Top;
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        if (width <= 0 || height <= 0 || pid == 0) return;
        // The app a UWP frame hosts, not applicationframehost.exe, so main checks
        // the app itself. A limited process query only: no window content is read.
        WindowOwner owner;
        bool found = WindowIdentity.Identify(window, out owner) == WindowLookup.Found;
        // The process exactly as the line reports it, which is what main's checks see.
        string process = found && PlainProcessName(owner.Process) ? owner.Process : null;
        uint ownerPid = owner == null ? 0 : owner.Pid;
        // GetWindowText never sends a message to another process's window, so a hung app cannot hang
        // this thread. The title serves only this check: the line carries the class, never the title.
        string guarded = guard.Class(owner, WindowDenial.Title(window), WindowIdentity.ClassName(window));
        bool isProtected = WindowIdentity.Protected(window);
        string line = CaptureLine(chord, id, bounds.Left, bounds.Top, width, height, pid, process, ownerPid,
            found ? owner.App : null, guarded, isProtected);
        long chordSeq = ++seq;
        long inputNs = ChordClock.InputNs(detected, unchecked(Environment.TickCount - inputTick));
        // The worker decides on this snapshot, whatever policy line arrives meanwhile.
        GrabPolicy policy = gate.Policy;
        string known = GrabGate.Prefilter(policy, chord, pid, ownerPid, process, guarded, isProtected);
        raise.Chord(known, now);
        if (known == null && !grabber.Enabled) known = GrabGate.Consent;
        // Only a chord its policy may allow goes to a worker; while one still runs, main's own path decides.
        if (known != null || !chords.TryStart(policy, new ChordTarget(chord, window, pid, ownerPid, process, guarded,
                isProtected, line, chordSeq, inputNs)))
            RawInputMonitor.Emit(GatedLine(line, known ?? GrabGate.Consent, policy == null ? 0 : policy.Generation,
                chordSeq, inputNs, ChordClock.Now()));
    }

    // The capture line with the gate's answer and the chord's times appended: gen is the policy the
    // gate used (0: none), seq names this chord's grab line, inputNs and lineNs are ChordClock times
    // of the chord's key and of this line.
    internal static string GatedLine(string captureLine, string gate, long generation, long seq, long inputNs,
        long lineNs)
    {
        return captureLine.Substring(0, captureLine.Length - 1) + string.Format(CultureInfo.InvariantCulture,
            ",\"gate\":\"{0}\",\"gen\":{1},\"seq\":{2},\"inputNs\":{3},\"lineNs\":{4}}}", gate, generation, seq,
            inputNs, lineNs);
    }

    // The rect is physical pixels (the helper is per-monitor DPI aware). pid is
    // the window's own owner; process, the resolved app, is left out when
    // unidentified or not a plain name. app, the owner's display name (the chip's
    // label in Hermes, never sent to a model), is left out when unidentified or empty.
    // guard, the window's WindowGuard class, is left out for an ordinary window: what
    // matched, a title above all, is never said. protected is there only when the window's app blocks
    // screenshots of it.
    internal static string CaptureLine(string chord, long windowId, int x, int y, int width, int height, uint pid,
        string process, uint ownerPid, string app, string guard, bool isProtected)
    {
        string line = string.Format(CultureInfo.InvariantCulture,
            "{{\"type\":\"capture\",\"chord\":\"{0}\",\"windowId\":{1},\"x\":{2},\"y\":{3},\"width\":{4},\"height\":{5},\"pid\":{6}",
            chord, windowId, x, y, width, height, pid);
        if (ownerPid > 0) line += ",\"ownerPid\":" + ownerPid.ToString(CultureInfo.InvariantCulture);
        if (PlainProcessName(process)) line += ",\"process\":\"" + process + "\"";
        string name = AppJson(app);
        if (name != null) line += ",\"app\":" + name;
        if (guard != null) line += ",\"guard\":\"" + guard + "\"";
        return line + (isProtected ? ",\"protected\":true}" : "}");
    }

    // An app name as a JSON string, or null when nothing is left of it. Control chars are
    // dropped, it is trimmed and cut at MaxAppChars (never between a surrogate pair), and
    // '"', '\\' and everything outside printable ASCII is escaped, so the line stays ASCII
    // whatever the console code page.
    internal static string AppJson(string app)
    {
        if (app == null) return null;
        StringBuilder kept = new StringBuilder();
        foreach (char c in app)
            if (!char.IsControl(c)) kept.Append(c);
        string name = kept.ToString().Trim();
        if (name.Length > MaxAppChars)
            name = name.Substring(0, char.IsHighSurrogate(name[MaxAppChars - 1]) ? MaxAppChars - 1 : MaxAppChars).TrimEnd();
        if (name.Length == 0) return null;
        StringBuilder json = new StringBuilder(name.Length + 2);
        json.Append('"');
        foreach (char c in name)
        {
            if (c == '"') json.Append("\\\"");
            else if (c == '\\') json.Append("\\\\");
            else if (c >= 0x7F) json.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
            else json.Append(c);
        }
        return json.Append('"').ToString();
    }

    // What main accepts (^[\w .-]{1,260}$ in ASCII), so it never needs JSON escaping.
    internal static bool PlainProcessName(string name)
    {
        if (string.IsNullOrEmpty(name) || name.Length > MaxProcessChars) return false;
        foreach (char c in name)
        {
            bool plain = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                c == ' ' || c == '_' || c == '.' || c == '-';
            if (!plain) return false;
        }
        return true;
    }

    // Per-monitor DPI awareness makes window rects physical pixels, matching
    // what desktopCapturer renders. Older Windows 10 lacks the context API.
    private static void MakeDpiAware()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch (EntryPointNotFoundException) { }
        SetProcessDPIAware();
    }

    // The exact window (decimal HWND) is the one in front, shown and owned as named: --verify's
    // check, and the early grab's before it renders.
    internal static bool InFront(string window, string pid, string ownerPid, string process)
    {
        IntPtr target = GetForegroundWindow();
        return target.ToInt64().ToString(CultureInfo.InvariantCulture) == window && IsWindowVisible(target) &&
            !IsIconic(target) && !Cloaked(target) && WindowIdentity.Matches(target, pid, ownerPid, process);
    }

    // --grab-dir <path>: main's private directory for early grabs, absolute; WindowGrabber.Write
    // makes it when it is missing. Null without a usable path: then nothing is ever grabbed early.
    internal static string GrabDirectory(string[] args)
    {
        int index = Array.IndexOf(args, "--grab-dir");
        if (index < 0 || index + 1 >= args.Length) return null;
        string path = args[index + 1];
        try
        {
            return Path.IsPathRooted(path) ? path : null;
        }
        catch (ArgumentException)
        {
            // Invalid path characters: the chord still works, only never grabbed early.
            return null;
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        WindowGuard guard = WindowGuard.Parse(args);
        if (guard == null)
        {
            Console.Error.WriteLine(WindowGuard.Usage);
            return 2;
        }
        // A separate, short-lived, content-free check. Never look for another
        // window of the same app, even if the original HWND has disappeared.
        // Every poll repeats every identity check (ForegroundWait) and judges the
        // window's class again (WindowGuard.Covers), and whether its app blocks screenshots.
        if (args[0] == "--verify")
        {
            // The window as the chord saw it, its class then, and the four lists with their flags.
            long id;
            if (args.Length != 14 || !long.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out id))
                return TargetCheck.NotInFront;
            IntPtr window = new IntPtr(id);
            Stopwatch elapsed = Stopwatch.StartNew();
            return TargetCheck.Run(delegate()
                {
                    return InFront(args[1], args[2], args[3], args[4]) &&
                        WindowGuard.Covers(args[5], guard.Of(window));
                }, delegate()
                {
                    // The handle may have gone to another app's window by now.
                    return WindowIdentity.Protected(window) &&
                        WindowIdentity.Matches(window, args[2], args[3], args[4]);
                }, delegate() { return elapsed.ElapsedMilliseconds; }, Thread.Sleep);
        }
        return RawInputMonitor.Run(args, "Hermes screenshot chord input", delegate()
        {
            MakeDpiAware();
            return new CommandScreenshotInput(guard, GrabDirectory(args));
        });
    }
}
