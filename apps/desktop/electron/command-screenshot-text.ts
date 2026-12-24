import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import { dirname, resolve, win32 } from 'node:path'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

import {
  type AppshotLink,
  type AppshotOptions,
  SCREENSHOT_TEXT_MAX_CHARS,
  type ScreenshotTextResult,
  type ScreenshotWindow,
  type ScreenshotWindowContext
} from './command-screenshot-types'
import { redactLinkTarget, redactSecrets, redactUrl } from './redact-secrets'

/**
 * Windows whose text is never read, by class: a password manager's picture is taken only after the
 * person agrees, a Windows sign-in, UAC or security prompt's never. These lists are the single
 * authority: both Windows helpers get them as arguments.
 */
export const PASSWORD_MANAGER_PROCESSES: readonly string[] = [
  '1password.exe',
  'bitwarden.exe',
  'keepass.exe',
  'keepassxc.exe',
  'dashlane.exe',
  'enpass.exe',
  'keeperpasswordmanager.exe',
  'lastpass.exe',
  'nordpass.exe',
  'stpass.exe'
]

/** The Windows credential, sign-in, UAC and Windows Security windows. */
export const SYSTEM_WINDOW_PROCESSES: readonly string[] = [
  'credentialuibroker.exe',
  'logonui.exe',
  'consent.exe',
  'sechealthui.exe'
]

/**
 * Every process whose window text is never read, passed to the text helper as `--deny`. A result
 * naming one is treated as denied even if it carried text (a stale helper).
 */
export const WINDOW_TEXT_DENIED_PROCESSES: readonly string[] = [
  ...PASSWORD_MANAGER_PROCESSES,
  ...SYSTEM_WINDOW_PROCESSES
]

/**
 * Names that deny a window whatever its process: matched against its title and app name (and, in
 * the helpers, its package id; here, its URL's host). That catches a password manager's web vault in
 * a browser tab and a UWP app whose frame host could not be resolved.
 */
const PASSWORD_MANAGER_NAMES: readonly string[] = [
  '1Password',
  'Bitwarden',
  'KeePass',
  'KeePassXC',
  'KeeWeb',
  'Dashlane',
  'LastPass',
  'Keeper Password Manager',
  'Enpass',
  'NordPass',
  'Proton Pass',
  'RoboForm',
  'Sticky Password',
  'Zoho Vault'
]

const SYSTEM_WINDOW_NAMES: readonly string[] = [
  'Credential Manager',
  'Anmeldeinformationsverwaltung',
  'Windows Security',
  'Windows-Sicherheit'
]

/** Settings lists these as the blocked apps. */
export const WINDOW_TEXT_DENIED_NAMES: readonly string[] = [...PASSWORD_MANAGER_NAMES, ...SYSTEM_WINDOW_NAMES]

/**
 * Every name rule of a class: its names, and the phrases that are matched like them but not shown in
 * Settings. "Keeper", "Credential" and German "Anmeldeinformationen" alone are ordinary words
 * ("Managing credentials – GitHub", "The Keeper"): they deny only in context, as a phrase, or, marked
 * "=", as the whole value ("Credentials", "Keeper").
 */
export const PASSWORD_MANAGER_NAME_RULES: readonly string[] = [
  ...PASSWORD_MANAGER_NAMES,
  '=Keeper',
  'Keeper Security',
  'Keeper Vault',
  'Keeper Web Vault'
]

export const SYSTEM_WINDOW_NAME_RULES: readonly string[] = [
  ...SYSTEM_WINDOW_NAMES,
  '=Credential',
  'Enter credential',
  'Enter your credential',
  '=Anmeldeinformationen',
  'Anmeldeinformationen eingeben'
]

/** Every name rule, passed to the text helper as `--deny-names`. */
export const WINDOW_TEXT_DENIED_NAME_RULES: readonly string[] = [
  ...PASSWORD_MANAGER_NAME_RULES,
  ...SYSTEM_WINDOW_NAME_RULES
]

/**
 * The Windows helper's deny lists by class (WindowGuard in command-screenshot-monitor-win.cs), in the text
 * helper's comma form. Arguments, not part of the policy line, so it never judges a chord
 * without them; its `--verify` gets them too.
 */
export const WINDOW_GUARD_ARGS: readonly string[] = [
  '--deny-passwords',
  PASSWORD_MANAGER_PROCESSES.join(','),
  '--deny-system',
  SYSTEM_WINDOW_PROCESSES.join(','),
  '--deny-password-names',
  PASSWORD_MANAGER_NAME_RULES.join(','),
  '--deny-system-names',
  SYSTEM_WINDOW_NAME_RULES.join(',')
]

export function isWindowTextDenied(process: string): boolean {
  return WINDOW_TEXT_DENIED_PROCESSES.includes(process.toLowerCase())
}

// One UTF-16 unit at a time, like the helper's char.IsLetterOrDigit: a lone surrogate is no letter.
const NAME_CHAR = /^[\p{L}\p{Nd}]$/u

// Runs of letters and digits, ASCII letters lower-cased; anything else separates.
function nameWords(value: string): string[] {
  const words: string[] = []
  let word = ''

  for (const unit of value.split('')) {
    if (NAME_CHAR.test(unit)) {
      word += unit >= 'A' && unit <= 'Z' ? unit.toLowerCase() : unit
    } else if (word) {
      words.push(word)
      word = ''
    }
  }

  return word ? [...words, word] : words
}

// A name's words joined; a whole-value name keeps its "=", which no run of words can spell.
const nameKey = (name: string) => {
  const key = nameWords(name).join('')

  return key && name.startsWith('=') ? `=${key}` : key
}

/**
 * The name deny-list's one rule, mirrored by `DeniedNames.Matches` in the helpers (the same samples
 * test both): a value splits into words (runs of letters and digits), ASCII letters fold to lower
 * case, and a name matches when one or more consecutive words joined spell the name's own words
 * joined, alone or with a plural "s". A name marked "=" matches only when ALL the value's words
 * joined spell it. So "Proton Pass", "ProtonPass" and "Proton-Pass" match Proton Pass,
 * "Credentials" matches =Credential but "Managing credentials – GitHub" does not, and "Zookeeper"
 * and "The Keeper" do not match =Keeper. Linear: no run grows past the longest name.
 */
function nameMatcher(rules: readonly string[]): (value: string) => boolean {
  const keys: ReadonlySet<string> = new Set(rules.map(nameKey).filter(Boolean))
  const longest = Math.max(...[...keys].map(key => key.length))
  const isKey = (key: string) => keys.has(key) || (key.endsWith('s') && keys.has(key.slice(0, -1)))

  return value => {
    const words = nameWords(value)

    if (isKey(`=${words.join('')}`)) {
      return true
    }

    for (let i = 0; i < words.length; i++) {
      let joined = ''

      for (let j = i; j < words.length && joined.length <= longest; j++) {
        joined += words[j]

        if (isKey(joined)) {
          return true
        }
      }
    }

    return false
  }
}

export const isPasswordManagerName = nameMatcher(PASSWORD_MANAGER_NAME_RULES)
export const isSystemWindowName = nameMatcher(SYSTEM_WINDOW_NAME_RULES)

/** Whether a title, app name or URL host keeps the window's text, title and URL from being read, a browser tab's too. */
export const isWindowNameDenied = (value: string): boolean => isSystemWindowName(value) || isPasswordManagerName(value)

// The host of a URL as the address bar shows it, with or without a scheme; '' when it has none.
export function urlHost(url: string): string {
  try {
    return new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname
  } catch {
    return ''
  }
}

/** A host without its trailing dot and a leading `www.`, which Chrome's address bar hides. */
export const bareHost = (host: string) => host.replace(/\.$/, '').replace(/^www\./, '')

// Nothing but a host: an optional scheme before it, an optional port and slash behind it.
const HOST_ONLY = /^(https?:\/\/)?[^\s/?#\\@:]+(?::\d{1,5})?\/?$/i

/**
 * The page's own address where it only completes what the bar shows, else null and the bar's value stands.
 * Both must be plain web addresses of one origin (`bareHost`, port and, where the bar shows one, scheme; no
 * userinfo), and the bar must show nothing but its host: a path or query there was seen by the person, and
 * the link rule the page's address goes through would lose it. A home page has no more to say than the bar.
 */
export function pageBehindBar(bar: string, page: string | undefined): URL | null {
  const shown = HOST_ONLY.exec(bar)

  if (!shown || !page || !URL.canParse(page)) {
    return null
  }

  const full = new URL(page)
  const host = shown[1] ? bar : `${full.protocol}//${bar}`

  if (!/^https?:$/.test(full.protocol) || full.pathname === '/' || full.username || full.password || !URL.canParse(host)) {
    return null
  }

  const { hostname, port, protocol } = new URL(host)

  return protocol === full.protocol && port === full.port && bareHost(hostname) === bareHost(full.hostname) ? full : null
}

/** Why a window is denied: its process is on the list, or a denied name is in its title, app name or URL host. */
export type WindowDenial = 'process' | 'name'

/**
 * The process list wins: a password manager is named as itself even when its title matched too. The page's own
 * address (`page`) denies as the bar's does, also where the two differ.
 */
export function windowContextDenial(context: ScreenshotWindowContext, page = ''): WindowDenial | null {
  if (isWindowTextDenied(context.process)) {
    return 'process'
  }

  return [context.title, context.app, urlHost(context.url ?? ''), urlHost(page)].some(isWindowNameDenied) ? 'name' : null
}

/**
 * `protected`: the app blocks screenshots of the window, so its text is not read either; it comes with no context.
 * `sensitive-site`: the text was read, but the page turned out to be on a site that gives less (`limitByPage`).
 */
export type WindowTextUnavailableReason =
  | 'no-window'
  | 'elevated'
  | 'frame-host'
  | 'protected'
  | 'sensitive-site'
  | 'timeout'
  | 'helper-error'

/**
 * `ok` once the helper identified the window, even with no text (a slow,
 * hung or text-less app, `partial` at its deadline). `unavailable` with a
 * context: the window is known but its text could not be read at all.
 * `page`: the page's own address, which a browser may shorten to its host in the bar
 * (`context.url`). It never leaves main as it is: `redactedRead` and `limitByPage` use it.
 */
export type WindowTextResult =
  | {
      status: 'ok'
      links?: AppshotLink[]
      context: ScreenshotWindowContext
      page?: string
      text: string
      truncated: boolean
      partial: boolean
      source: 'text-pattern' | 'tree' | 'mixed' | 'none'
    }
  /** Built by main (`minimalRead`), never by the helper: the app's name is all it knows. */
  | { status: 'minimal'; context: ScreenshotWindowContext }
  | { status: 'denied'; by: WindowDenial; process: string; app: string }
  | { status: 'unavailable'; reason: WindowTextUnavailableReason; context?: ScreenshotWindowContext; page?: string }

const HELPER_REASONS: readonly WindowTextUnavailableReason[] = ['no-window', 'elevated', 'frame-host', 'protected']
const SOURCES = ['text-pattern', 'tree', 'mixed', 'none'] as const
const NAME_MAX = 260
const TITLE_MAX = 512
const URL_MAX = 2048

export function resolveCommandScreenshotTextPath(
  appPath = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  platform: NodeJS.Platform = process.platform
): string {
  // Executables cannot run inside ASAR. dist/** is already explicitly unpacked.
  return (platform === 'win32' ? win32.resolve : resolve)(appPath, 'dist/native/command-screenshot-text.exe').replace(
    /\.asar(?=[/\\])/g,
    '.asar.unpacked'
  )
}

const unavailable = (reason: WindowTextUnavailableReason): WindowTextResult => ({ status: 'unavailable', reason })

const shortString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= NAME_MAX

// Bidi marks, embeddings, overrides and isolates: a title or app name could reorder how a label reads.
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

// One header line each in the attachment: control and line-break chars become spaces.
const oneLine = (value: string) =>
  value
    .replace(BIDI_CONTROLS, '')
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()

// At most `max` UTF-16 units, never ending on half a surrogate pair.
const clamp = (value: string, max: number) =>
  value.length <= max ? value : value.slice(0, /[\ud800-\udbff]/.test(value[max - 1]!) ? max - 1 : max)

// The helper reports a lowercase file name; an app name falls back to its stem.
const appFor = (process: string, app: unknown) =>
  (shortString(app) && oneLine(app)) || process.replace(/\.exe$/i, '')

/**
 * What a capture approved for the `minimal` scope says beside its picture: the app's name, from the chord's
 * own line. The text helper never runs for it, so there is no title, address, link or text to leak.
 */
export const minimalRead = ({ app, process = '' }: ScreenshotWindow): WindowTextResult => ({
  status: 'minimal',
  context: { app: appFor(process, app), process, title: '' }
})

// A typed search (whitespace) or an over-long value is no URL, nor is one with a control or bidi character.
const urlFor = (url: unknown) =>
  typeof url === 'string' &&
  url.length <= URL_MAX &&
  // eslint-disable-next-line no-control-regex -- a control character means no URL
  /^[^\s\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]+$/.test(url)
    ? url
    : undefined

function contextFor(message: Record<string, unknown>, process: string): ScreenshotWindowContext {
  const url = urlFor(message.url)

  return {
    app: appFor(process, message.app),
    process,
    title: typeof message.title === 'string' ? clamp(oneLine(message.title), TITLE_MAX).trim() : '',
    ...(url ? { url } : {})
  }
}

function parseLinks(input: unknown): AppshotLink[] {
  const links: AppshotLink[] = []
  if (!Array.isArray(input)) {return links}
  for (const item of input) {
    const url = urlFor(item?.url)
    if (!url || !/^https?:\/\//i.test(url) || !URL.canParse(url)) {continue}
    links.push({ name: shortString(item.name) ? oneLine(item.name) : '', url })
    if (links.length === 64) {break}
  }
  return links
}

// U+FFFC: what a text has where the window shows an icon or a picture. It says nothing.
const ICON_PLACEHOLDER = '\ufffc'

// Placeholders with something visible right on both sides.
const PLACEHOLDERS_BETWEEN = /([^\s\ufffc])\ufffc+(?=[^\s\ufffc])/g

/**
 * The text without its icon placeholders, nor the lines that held nothing else (spaces beside one count
 * as nothing). Words only an icon kept apart get a space: glued together they would read as one, and a
 * secret beside an icon would lose the edge redaction finds it by. Everything else stays as it was, lines
 * that were blank already and line breaks included.
 */
function dropIconPlaceholders(text: string): string {
  if (!text.includes(ICON_PLACEHOLDER)) {
    return text
  }

  // Lines at the even places, the break behind each at the odd ones.
  const parts = text.split(/(\r\n|\r|\n)/)
  const kept: string[] = []

  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]!.replace(PLACEHOLDERS_BETWEEN, '$1 ').replaceAll(ICON_PLACEHOLDER, '')

    if (line === parts[i] || line.trim()) {
      kept.push(...(kept.length ? [parts[i - 1]!] : []), line)
    }
  }

  return kept.join('')
}

function parseKnown(message: Record<string, unknown>, maxChars: number): WindowTextResult | null {
  const { status, reason } = message
  const process = shortString(message.process) ? oneLine(message.process).toLowerCase() : null
  const address = urlFor(message.page)
  // As a browser opens it, so that every rule judges one address: `https:\\host\path` is `https://host/path`.
  const page = address && URL.canParse(address) ? new URL(address).href : address
  const known = process ? { context: contextFor(message, process), ...(page ? { page } : {}) } : null

  if (status === 'unavailable') {
    return HELPER_REASONS.includes(reason as WindowTextUnavailableReason)
      ? {
          status,
          reason: reason as WindowTextUnavailableReason,
          ...known
        }
      : null
  }

  if (!process || !known) {
    return null
  }

  if (status === 'denied') {
    // A helper that does not say a name matched (an older one) denied by process.
    const by = message.by === 'name' && !isWindowTextDenied(process) ? 'name' : 'process'

    return { status, by, process, app: appFor(process, message.app) }
  }

  const { text, truncated, partial, source } = message

  if (
    status !== 'ok' ||
    typeof text !== 'string' ||
    typeof truncated !== 'boolean' ||
    typeof partial !== 'boolean' ||
    !SOURCES.includes(source as (typeof SOURCES)[number])
  ) {
    return null
  }

  const shown = dropIconPlaceholders(text)
  const kept = clamp(shown, maxChars)

  return {
    status,
    ...known,
    ...(message.links ? { links: parseLinks(message.links) } : {}),
    // Whitespace-only text is no text.
    text: kept.trim() ? kept : '',
    truncated: truncated || kept.length < shown.length,
    partial,
    source: source as (typeof SOURCES)[number]
  }
}

/**
 * One JSON line from the helper; anything else is unavailable. A denied window (by process or by name)
 * always wins, with no context: only its process, its app name and which list matched remain, never
 * its title. The text loses its icon placeholders before `maxChars` cuts it.
 */
export function parseWindowTextResult(stdout: string, maxChars = SCREENSHOT_TEXT_MAX_CHARS): WindowTextResult {
  let value: unknown

  try {
    value = JSON.parse(stdout.trim())
  } catch {
    return unavailable('helper-error')
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return unavailable('helper-error')
  }

  const result = parseKnown(value as Record<string, unknown>, maxChars)

  if (!result) {
    return unavailable('helper-error')
  }

  if (result.status === 'denied' || !result.context) {
    return result
  }

  const by = windowContextDenial(result.context, 'page' in result ? result.page : undefined)

  return by ? { status: 'denied', by, process: result.context.process, app: result.context.app } : result
}

interface TextHelperChild extends EventEmitter {
  stdout: Readable | null
  kill(signal?: NodeJS.Signals): boolean
}

export interface ExtractWindowTextOptions {
  target?: ScreenshotWindow
  level?: 'info' | 'full'
  windowId: number
  helperPath: string
  spawn?: (command: string, args: string[], options: SpawnOptions) => TextHelperChild
  timeoutMs?: number
  maxChars?: number
}

// The helper gets the whole budget but this margin, so it can report a partial read before the kill.
const HELPER_MARGIN_MS = 500

type HelperSpawn = NonNullable<ExtractWindowTextOptions['spawn']>
type HelperOutput = { stdout: string } | { failed: 'timeout' | 'helper-error' }

// The window and the checks every helper run makes before it touches the window: the gesture's
// exact window (`--identity`) and both deny lists.
const helperArgs = (
  windowId: number,
  level: string | undefined,
  target: ScreenshotWindow | undefined,
  timeoutMs: number,
  extra: string[] = []
) => [
  '--dump-text',
  String(windowId),
  ...(level ? ['--level', level] : []),
  ...(target ? ['--identity', `${target.pid},${target.ownerPid},${target.process}`] : []),
  ...extra,
  '--timeout-ms',
  String(Math.max(100, timeoutMs - HELPER_MARGIN_MS)),
  '--deny',
  WINDOW_TEXT_DENIED_PROCESSES.join(','),
  '--deny-names',
  WINDOW_TEXT_DENIED_NAME_RULES.join(',')
]

/**
 * Run the helper once and collect its stdout. Never rejects: a spawn failure, output past `limit`
 * bytes or a helper still running at `timeoutMs` (killed) is a failure.
 */
function runHelper(
  spawn: HelperSpawn,
  helperPath: string,
  args: string[],
  limit: number,
  timeoutMs: number
): Promise<HelperOutput> {
  return new Promise(resolveOutput => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    let child: TextHelperChild | undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (output: HelperOutput, kill = false) => {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(timer)

      if (kill) {
        child?.kill()
      }

      resolveOutput(output)
    }

    try {
      child = spawn(helperPath, args, { stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true })
    } catch {
      finish({ failed: 'helper-error' })

      return
    }

    timer = setTimeout(() => finish({ failed: 'timeout' }, true), timeoutMs)
    timer.unref?.()
    child.on('error', () => finish({ failed: 'helper-error' }, true))
    child.stdout?.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buffer.length

      if (size > limit) {
        finish({ failed: 'helper-error' }, true)

        return
      }

      chunks.push(buffer)
    })
    child.once('close', () => finish({ stdout: Buffer.concat(chunks).toString('utf8') }))

    if (!child.stdout) {
      finish({ failed: 'helper-error' }, true)
    }
  })
}

// The helper counts icon placeholders, which are dropped here only after it stopped: it may read this
// much more (at the default limit, 5,000 lines with nothing but an icon), so they cost no text.
const PLACEHOLDER_ROOM = 0.05

/**
 * Run the per-gesture helper once. Never rejects: a spawn failure, oversized
 * or malformed output, or a helper still running at `timeoutMs` (killed)
 * resolves unavailable. The helper subtracts its own startup from its budget,
 * so it reports (partial) before this kill.
 */
export async function extractWindowText({
  target,
  level,
  windowId,
  helperPath,
  spawn = nodeSpawn,
  timeoutMs = 2000,
  maxChars = SCREENSHOT_TEXT_MAX_CHARS
}: ExtractWindowTextOptions): Promise<WindowTextResult> {
  const readChars = maxChars + Math.floor(maxChars * PLACEHOLDER_ROOM)
  const args = helperArgs(windowId, level, target, timeoutMs, ['--max-chars', String(readChars)])
  // Every char may be a six-byte \uXXXX escape.
  const output = await runHelper(spawn, helperPath, args, readChars * 6 + (level === 'full' ? 512 : 64) * 1024, timeoutMs)

  return 'failed' in output ? unavailable(output.failed) : parseWindowTextResult(output.stdout, maxChars)
}

/** Long enough for the helper's start and one address-bar read; a hung browser only costs this. */
const SITE_PROBE_TIMEOUT_MS = 1500

export interface ReadSiteUrlOptions {
  target: ScreenshotWindow
  helperPath: string
  spawn?: HelperSpawn
  timeoutMs?: number
}

/**
 * The gesture window's address bar, before the consent question (`--level site`): the helper runs
 * the same identity and deny checks as a text read, then reads only the address bar. No title,
 * tree walk or text. Null when there is no URL (no address bar, an empty one, one with keyboard
 * focus, a typed search), the window is denied or unavailable, or the helper fails or times out: the
 * site is then unknown, not known to be harmless. The caller only matches it against site entries and
 * drops it: never log, store or forward it.
 */
export async function readSiteUrl({
  target,
  helperPath,
  spawn = nodeSpawn,
  timeoutMs = SITE_PROBE_TIMEOUT_MS
}: ReadSiteUrlOptions): Promise<string | null> {
  const output = await runHelper(spawn, helperPath, helperArgs(target.windowId, 'site', target, timeoutMs), 64 * 1024, timeoutMs)

  if ('failed' in output) {
    return null
  }

  try {
    // Any JSON value: a number or string has no status either.
    const message = JSON.parse(output.stdout.trim()) as Record<string, unknown> | null

    return message?.status === 'site' ? (urlFor(message.url) ?? null) : null
  } catch {
    return null
  }
}

/**
 * A known window's read as the renderer gets it: title, URL and text redacted here, the one
 * choke point, so no credential the window showed crosses IPC. The URL also loses its fragment;
 * a link target loses its query, its fragment and every opaque path segment (`redactLinkTarget`).
 * Where the bar shows only the host, the URL is the page's own address (`pageBehindBar`), and as the
 * person did not see the rest of it, it loses what a link target does.
 */
function redactedRead(
  context: ScreenshotWindowContext,
  page: string | undefined,
  text: string,
  truncated: boolean,
  targets: AppshotLink[] = []
) {
  const app = redactSecrets(context.app)
  const process = redactSecrets(context.process)
  const title = redactSecrets(context.title)
  const bar = context.url ?? ''
  const full = pageBehindBar(bar, page)
  const url = full ? redactLinkTarget(full.href) : redactUrl(bar)
  const body = redactSecrets(text)
  const links: AppshotLink[] = []
  const seen = new Set<string>()
  let count = 0
  for (const target of targets) {
    const link = redactLinkTarget(target.url)
    if (!link.text || seen.has(link.text)) {continue}
    seen.add(link.text)
    const name = redactSecrets(target.name)
    links.push({ name: name.text, url: link.text })
    count += name.count + link.count
    if (links.length === 32) {break}
  }

  return {
    ok: true as const,
    context: { app: app.text, process: process.text, title: title.text, ...(url.text ? { url: url.text } : {}) },
    ...(links.length ? { links } : {}),
    text: body.text,
    truncated,
    redactions: app.count + process.count + title.count + url.count + body.count + count
  }
}

/** What the renderer may learn: the window's context and text, or why there is none. Never the process path. */
export function toScreenshotTextResult(result: WindowTextResult, level?: AppshotOptions['level']): ScreenshotTextResult {
  if (level === 'image') {return { ok: false, reason: 'disabled' }}
  const page = 'page' in result ? result.page : undefined
  if (result.status === 'minimal' || (result.status !== 'denied' && result.context && level === 'info')) {
    return { ...redactedRead(result.context!, page, '', false), infoOnly: true }
  }
  switch (result.status) {
    case 'ok':
      return { ...redactedRead(result.context, page, result.text, result.truncated, result.links),
        ...(result.partial && result.text ? { partial: true as const } : {}),
        ...(level && !result.text ? { notice: 'unavailable' as const } : {}) }
    case 'denied':
      // A name match is about the page, not the app: no app name, so a browser is never blamed.
      return result.by === 'name'
        ? { ok: false, reason: 'denied-name' }
        : { ok: false, reason: 'denied', app: redactSecrets(result.app).text }
    case 'unavailable':
      if (level && result.context) {
        return {
          ...redactedRead(result.context, page, '', false),
          // Withheld, not unavailable: the person hears that it is missing, the model no hint to fetch it.
          ...(result.reason === 'sensitive-site' ? { infoOnly: true as const } : {}),
          notice: result.reason === 'elevated' ? 'elevated' : 'unavailable'
        }
      }
      // A known window still goes out with an empty body; only an unknown one is unavailable.
      return result.context ? redactedRead(result.context, page, '', false) : { ok: false, reason: 'unavailable' }
  }
}

/** A desktop.log line for every read without text; the text, title and URL are never logged. */
export function windowTextSkipLog(result: WindowTextResult): string | null {
  switch (result.status) {
    case 'minimal':
      return null
    case 'ok':
      return result.text ? null : `[screenshot] window text empty${result.partial ? ' (partial)' : ''}`
    case 'denied':
      return `[screenshot] window text skipped: privacy list (${result.by})`
    case 'unavailable':
      return `[screenshot] window text unavailable (${result.reason})`
  }
}
