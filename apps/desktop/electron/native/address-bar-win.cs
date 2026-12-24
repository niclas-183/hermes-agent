// A browser's address bar through managed UI Automation, compiled into both Windows
// screenshot helpers: the per-gesture text helper (the URL in a read's context, and
// --level site) and the resident monitor (GrabGate's sensitive-site check before an
// early grab). The text helper also reads the page's own address where the bar shortens
// it (Page). Found structurally by the top-level window class: Chromium (Chrome,
// Edge, Brave, Helium, ...; an Electron app shares the class but has no omnibox) or
// Firefox and its forks. Read-only: Current properties and ValuePattern.Current.Value.
using System;
using System.Text.RegularExpressions;
using System.Windows.Automation;

internal static class AddressBar
{
    internal const string ChromiumWindowClass = "Chrome_WidgetWin_1";
    internal const string FirefoxWindowClass = "MozillaWindowClass";
    private const int UrlMaxChars = 2048;

    internal static bool Browser(string windowClass)
    {
        return windowClass == ChromiumWindowClass || windowClass == FirefoxWindowClass;
    }

    // The address bar under root, or null (no browser, or none found).
    internal static AutomationElement Find(AutomationElement root, string windowClass)
    {
        Condition bar;
        if (windowClass == ChromiumWindowClass)
            bar = new PropertyCondition(AutomationElement.ClassNameProperty, "OmniboxViewViews");
        else if (windowClass == FirefoxWindowClass)
            bar = new PropertyCondition(AutomationElement.AutomationIdProperty, "urlbar-input");
        else
            return null;
        return root.FindFirst(TreeScope.Descendants,
            new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit), bar));
    }

    // The address bar's value as shown (it may lack a scheme), or null. Typed
    // search text, which has whitespace, and anything implausibly long is no URL.
    internal static string Url(string value)
    {
        if (value == null) return null;
        value = value.Trim();
        if (value.Length == 0 || value.Length > UrlMaxChars) return null;
        foreach (char c in value)
            if (char.IsWhiteSpace(c) || char.IsControl(c)) return null;
        return value;
    }

    // The page's address under the bar, or null. While the bar has keyboard focus, its value may be
    // text the person typed but never opened, over a page that is somewhere else: no address then.
    // The limit: an edit left behind in a bar without focus still reads as the page's address. That
    // is rare: the browser puts the page's address back on Escape and on navigation.
    internal static string Value(AutomationElement bar)
    {
        return bar.Current.HasKeyboardFocus ? null : Address(bar);
    }

    // The address an element holds: the bar's, or a page's own in its document. Null for none.
    internal static string Address(AutomationElement element)
    {
        object pattern;
        return element != null && element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)
            ? Url(((ValuePattern)pattern).Current.Value)
            : null;
    }

    // Whether the bar may have shortened the page's address to its host. Firefox never does.
    internal static bool Shortened(string windowClass, string url)
    {
        return windowClass == ChromiumWindowClass && HostOnly(url);
    }

    // Whether the bar shows a host and no more. Hermes checks the same (HOST_ONLY in command-screenshot-text.ts).
    internal static bool HostOnly(string url)
    {
        return url != null && Regex.IsMatch(url, @"^(?:https?://)?[^\s/?#\\@:]+(?::[0-9]{1,5})?/?\z",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }

    // The page's own address, from the first document on screen under root (one inside it comes later), or null.
    internal static string Page(AutomationElement root)
    {
        return Address(root.FindFirst(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false),
            new PropertyCondition(AutomationElement.IsPasswordProperty, false))));
    }

    // The window's URL, or null: not a browser, no address bar, one being edited, or a password
    // field (never read). UI Automation errors (a dead or hung target) reach the caller.
    internal static string Read(IntPtr window, string windowClass)
    {
        if (!Browser(windowClass)) return null;
        AutomationElement bar = Find(AutomationElement.FromHandle(window), windowClass);
        return bar != null && !bar.Current.IsPassword ? Value(bar) : null;
    }

    // Loads the UI Automation assemblies and connects the client, so a first read does not pay for it.
    internal static void Warm()
    {
        GC.KeepAlive(AutomationElement.RootElement.Current.ProcessId);
    }
}
