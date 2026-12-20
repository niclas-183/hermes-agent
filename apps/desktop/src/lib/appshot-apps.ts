// Main keys the sensitive-app list by lower-case process name (electron/appshot-policy.ts); people
// know the product. Only the shipped defaults have a name here; anything else shows its file name.
const APP_NAMES: Readonly<Record<string, string>> = {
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

// The same rule main enforces on `{ add }` (appshot-policy.ts `executable`), checked here so a typo
// is explained inline instead of failing as an unconfirmed write.
const EXE_NAME = /^[\w.-][\w .-]{0,255}\.exe$/i

export function appshotAppName(exe: string): string {
  const name = exe.toLowerCase()

  return APP_NAMES[name] ?? exe.replace(/\.exe$/i, '')
}

/** The lower-case process name main stores, or null when main would reject the input. */
export function parseAppshotExe(input: string): string | null {
  const name = input.trim()

  return EXE_NAME.test(name) ? name.toLowerCase() : null
}
