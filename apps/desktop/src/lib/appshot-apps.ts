// Main keys the sensitive list by lower-case process name or site entry (electron/appshot-policy.ts);
// people know the product. Only the shipped defaults and the password managers main knows have a name
// here; any other app shows its file name, and a site shows itself. Apart from the password managers,
// every entry here is a messenger or mail app: `appshotHoldsMessages` relies on it.
const PASSWORD_MANAGERS: Readonly<Record<string, string>> = {
  '1password.exe': '1Password',
  'bitwarden.exe': 'Bitwarden',
  'keepass.exe': 'KeePass',
  'keepassxc.exe': 'KeePassXC',
  'dashlane.exe': 'Dashlane',
  'enpass.exe': 'Enpass',
  'keeperpasswordmanager.exe': 'Keeper Password Manager',
  'lastpass.exe': 'LastPass',
  'nordpass.exe': 'NordPass',
  'stpass.exe': 'Sticky Password'
}

const APP_NAMES: Readonly<Record<string, string>> = {
  ...PASSWORD_MANAGERS,
  'signal.exe': 'Signal',
  'whatsapp.exe': 'WhatsApp',
  'whatsapp.root.exe': 'WhatsApp',
  'telegram.exe': 'Telegram',
  'threema.exe': 'Threema',
  'threema-desktop.exe': 'Threema',
  'ms-teams.exe': 'Microsoft Teams',
  'teams.exe': 'Microsoft Teams (classic)',
  'slack.exe': 'Slack',
  'discord.exe': 'Discord',
  'messenger.exe': 'Messenger',
  'element.exe': 'Element',
  'outlook.exe': 'Outlook (classic)',
  'olk.exe': 'Outlook (new)',
  'thunderbird.exe': 'Thunderbird',
  'hxoutlook.exe': 'Windows Mail',
  'windowscommunicationsapps.exe': 'Windows Mail'
}

// The product behind each default site, shown beside the site. Brand names, not translated.
const SITE_PRODUCTS: Readonly<Record<string, string>> = {
  'web.whatsapp.com': 'WhatsApp Web',
  'web.telegram.org': 'Telegram Web',
  'app.slack.com': 'Slack',
  'discord.com/app': 'Discord',
  'discord.com/channels': 'Discord',
  'teams.microsoft.com': 'Microsoft Teams',
  'teams.live.com': 'Microsoft Teams (free)',
  'outlook.live.com': 'Outlook.com',
  'outlook.office.com': 'Outlook on the web',
  'outlook.office365.com': 'Outlook on the web',
  'mail.google.com': 'Gmail',
  'messages.google.com': 'Google Messages',
  'app.element.io': 'Element',
  'www.messenger.com': 'Messenger',
  'mail.proton.me': 'Proton Mail',
  'proton.me/mail': 'Proton Mail'
}

// The same rules main enforces on `{ add }` (appshot-policy.ts `entry`), checked here so a typo is
// explained inline instead of failing as an unconfirmed write.
const EXE_NAME = /^[\w.-][\w .-]{0,255}\.exe$/i
const SITE = /^(?=[^/]{1,253}(?:\/|$))(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?(?:\/[a-z\d._~-]{1,64})?$/

/** A site entry (a host, maybe with one path segment) rather than a program file name. */
export function isAppshotSite(entry: string): boolean {
  return !EXE_NAME.test(entry)
}

/** A password manager main asks about on its own path and refuses on the sensitive list. `entry` as main stores it. */
export const isAppshotPasswordManager = (entry: string): boolean => Object.hasOwn(PASSWORD_MANAGERS, entry)

/** What people call the entry: an app's product name or file stem, or the site itself. A browser's display name stays as it is. */
export function appshotAppName(entry: string): string {
  const name = entry.toLowerCase()

  return isAppshotSite(name) ? entry : (APP_NAMES[name] ?? entry.replace(/\.exe$/i, ''))
}

/** The product a default site belongs to ("WhatsApp Web"), or undefined. */
export function appshotSiteProduct(entry: string): string | undefined {
  return SITE_PRODUCTS[entry.toLowerCase()]
}

/** A messenger or mail entry main ships, app or site: its window text can hold messages. `entry` as main stores it. */
export const appshotHoldsMessages = (entry: string): boolean =>
  Object.hasOwn(SITE_PRODUCTS, entry) || (Object.hasOwn(APP_NAMES, entry) && !isAppshotPasswordManager(entry))

/**
 * The lower-case entry main stores, or null when main would reject the input. A site may be typed
 * as copied from the address bar: its scheme and a trailing slash are dropped here, nothing else.
 */
export function parseAppshotEntry(input: string): string | null {
  const name = input.trim()

  if (EXE_NAME.test(name)) {
    return name.toLowerCase()
  }

  const site = name
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '')

  return SITE.test(site) ? site : null
}
