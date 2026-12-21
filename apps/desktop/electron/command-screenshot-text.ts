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
 * Apps whose window text is never read: password managers and the Windows
 * credential, sign-in, UAC and Windows Security windows. This list is the single
 * authority: it is passed to the helper as `--deny`, and a result naming one of
 * these processes is treated as denied even if it carried text (a stale helper).
 */
export const WINDOW_TEXT_DENIED_PROCESSES: readonly string[] = [
  '1password.exe',
  'bitwarden.exe',
  'keepass.exe',
  'keepassxc.exe',
  'dashlane.exe',
  'enpass.exe',
  'keeperpasswordmanager.exe',
  'lastpass.exe',
  'nordpass.exe',
  'stpass.exe',
  'credentialuibroker.exe',
  'logonui.exe',
  'consent.exe',
  'sechealthui.exe'
]

/**
 * Names that deny a window whatever its process: matched by `isWindowNameDenied` against its title
 * and app name (and, in the helper, its package id; here, its URL's host). That catches a password
 * manager's web vault in a browser tab and a UWP app whose frame host could not be resolved.
 * Settings lists these as the blocked apps.
 */
export const WINDOW_TEXT_DENIED_NAMES: readonly string[] = [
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
  'Zoho Vault',
  'Credential Manager',
  'Anmeldeinformationsverwaltung',
  'Windows Security',
  'Windows-Sicherheit'
]

/**
 * "Keeper", "Credential" and German "Anmeldeinformationen" alone are ordinary words ("Managing
 * credentials – GitHub", "The Keeper"): they deny only in context, as a phrase, or, marked "=",
 * as the whole value ("Credentials", "Keeper").
 * Matched like the names, but not shown in Settings.
 */
export const WINDOW_TEXT_DENIED_PHRASES: readonly string[] = [
  '=Keeper',
  'Keeper Security',
  'Keeper Vault',
  'Keeper Web Vault',
  '=Credential',
  'Enter credential',
  'Enter your credential',
  '=Anmeldeinformationen',
  'Anmeldeinformationen eingeben'
]

/** Every name rule, passed to the helper as `--deny-names`: the single authority for both checks. */
export const WINDOW_TEXT_DENIED_NAME_RULES: readonly string[] = [
  ...WINDOW_TEXT_DENIED_NAMES,
  ...WINDOW_TEXT_DENIED_PHRASES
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

const DENIED_NAME_KEYS: ReadonlySet<string> = new Set(WINDOW_TEXT_DENIED_NAME_RULES.map(nameKey).filter(Boolean))

const LONGEST_NAME_KEY = Math.max(...[...DENIED_NAME_KEYS].map(key => key.length))

const isDeniedKey = (key: string) =>
  DENIED_NAME_KEYS.has(key) || (key.endsWith('s') && DENIED_NAME_KEYS.has(key.slice(0, -1)))

/**
 * The name deny-list's one rule, mirrored by `DeniedNames.Matches` in the helper (the same samples
 * test both): a value splits into words (runs of letters and digits), ASCII letters fold to lower
 * case, and a name matches when one or more consecutive words joined spell the name's own words
 * joined, alone or with a plural "s". A name marked "=" matches only when ALL the value's words
 * joined spell it. So "Proton Pass", "ProtonPass" and "Proton-Pass" match Proton Pass,
 * "Credentials" matches =Credential but "Managing credentials – GitHub" does not, and "Zookeeper"
 * and "The Keeper" do not match =Keeper. Linear: no run grows past the longest name.
 */
export function isWindowNameDenied(value: string): boolean {
  const words = nameWords(value)

  if (isDeniedKey(`=${words.join('')}`)) {
    return true
  }

  for (let i = 0; i < words.length; i++) {
    let joined = ''

    for (let j = i; j < words.length && joined.length <= LONGEST_NAME_KEY; j++) {
      joined += words[j]

      if (isDeniedKey(joined)) {
        return true
      }
    }
  }

  return false
}

// The host of a URL as the address bar shows it, with or without a scheme; '' when it has none.
function urlHost(url: string): string {
  try {
    return new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname
  } catch {
    return ''
  }
}

/** Why a window is denied: its process is on the list, or a denied name is in its title, app name or URL host. */
export type WindowDenial = 'process' | 'name'

/** The process list wins: a password manager is named as itself even when its title matched too. */
export function windowContextDenial(context: ScreenshotWindowContext): WindowDenial | null {
  if (isWindowTextDenied(context.process)) {
    return 'process'
  }

  return [context.title, context.app, context.url ? urlHost(context.url) : ''].some(isWindowNameDenied) ? 'name' : null
}

export type WindowTextUnavailableReason = 'no-window' | 'elevated' | 'frame-host' | 'timeout' | 'helper-error'

/**
 * `ok` once the helper identified the window, even with no text (a slow,
 * hung or text-less app, `partial` at its deadline). `unavailable` with a
 * context: the window is known but its text could not be read at all.
 */
export type WindowTextResult =
  | {
      status: 'ok'
      links?: AppshotLink[]
      context: ScreenshotWindowContext
      text: string
      truncated: boolean
      partial: boolean
      source: 'text-pattern' | 'tree' | 'mixed' | 'none'
    }
  | { status: 'denied'; by: WindowDenial; process: string; app: string }
  | { status: 'unavailable'; reason: WindowTextUnavailableReason; context?: ScreenshotWindowContext }

const HELPER_REASONS: readonly WindowTextUnavailableReason[] = ['no-window', 'elevated', 'frame-host']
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

function parseKnown(message: Record<string, unknown>): WindowTextResult | null {
  const { status, reason } = message
  const process = shortString(message.process) ? oneLine(message.process).toLowerCase() : null

  if (status === 'unavailable') {
    return HELPER_REASONS.includes(reason as WindowTextUnavailableReason)
      ? {
          status,
          reason: reason as WindowTextUnavailableReason,
          ...(process ? { context: contextFor(message, process) } : {})
        }
      : null
  }

  if (!process) {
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

  return {
    status,
    context: contextFor(message, process),
    ...(message.links ? { links: parseLinks(message.links) } : {}),
    // Whitespace-only text is no text.
    text: text.trim() ? text : '',
    truncated,
    partial,
    source: source as (typeof SOURCES)[number]
  }
}

/**
 * One JSON line from the helper; anything else is unavailable. A denied window (by process or by name)
 * always wins, with no context: only its process, its app name and which list matched remain, never
 * its title.
 */
export function parseWindowTextResult(stdout: string): WindowTextResult {
  let value: unknown

  try {
    value = JSON.parse(stdout.trim())
  } catch {
    return unavailable('helper-error')
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return unavailable('helper-error')
  }

  const result = parseKnown(value as Record<string, unknown>)

  if (!result) {
    return unavailable('helper-error')
  }

  if (result.status === 'denied' || !result.context) {
    return result
  }

  const by = windowContextDenial(result.context)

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
  const args = helperArgs(windowId, level, target, timeoutMs, ['--max-chars', String(maxChars)])
  // Every char may be a six-byte \uXXXX escape.
  const output = await runHelper(spawn, helperPath, args, maxChars * 6 + (level === 'full' ? 512 : 64) * 1024, timeoutMs)

  return 'failed' in output ? unavailable(output.failed) : parseWindowTextResult(output.stdout)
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
 */
function redactedRead(context: ScreenshotWindowContext, text: string, truncated: boolean, targets: AppshotLink[] = []) {
  const app = redactSecrets(context.app)
  const process = redactSecrets(context.process)
  const title = redactSecrets(context.title)
  const url = context.url === undefined ? undefined : redactUrl(context.url)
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
    context: { app: app.text, process: process.text, title: title.text, ...(url?.text ? { url: url.text } : {}) },
    ...(links.length ? { links } : {}),
    text: body.text,
    truncated,
    redactions: app.count + process.count + title.count + (url?.count ?? 0) + body.count + count
  }
}

/** What the renderer may learn: the window's context and text, or why there is none. Never the process path. */
export function toScreenshotTextResult(result: WindowTextResult, level?: AppshotOptions['level']): ScreenshotTextResult {
  if (level === 'image') {return { ok: false, reason: 'disabled' }}
  if (result.status !== 'denied' && result.context && level === 'info') {
    return { ...redactedRead(result.context, '', false), infoOnly: true }
  }
  switch (result.status) {
    case 'ok':
      return { ...redactedRead(result.context, result.text, result.truncated, result.links),
        ...(level && !result.text ? { notice: 'unavailable' as const } : {}) }
    case 'denied':
      // A name match is about the page, not the app: no app name, so a browser is never blamed.
      return result.by === 'name'
        ? { ok: false, reason: 'denied-name' }
        : { ok: false, reason: 'denied', app: redactSecrets(result.app).text }
    case 'unavailable':
      if (level && result.context) {return { ...redactedRead(result.context, '', false), notice: result.reason === 'elevated' ? 'elevated' : 'unavailable' }}
      // A known window still goes out with an empty body; only an unknown one is unavailable.
      return result.context ? redactedRead(result.context, '', false) : { ok: false, reason: 'unavailable' }
  }
}

/** A desktop.log line for every read without text; the text, title and URL are never logged. */
export function windowTextSkipLog(result: WindowTextResult): string | null {
  switch (result.status) {
    case 'ok':
      return result.text ? null : `[screenshot] window text empty${result.partial ? ' (partial)' : ''}`
    case 'denied':
      return `[screenshot] window text skipped: privacy list (${result.by})`
    case 'unavailable':
      return `[screenshot] window text unavailable (${result.reason})`
  }
}
