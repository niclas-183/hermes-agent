import { execFile } from 'node:child_process'

import type { AppshotDecision, AppshotOptions, ScreenshotWindow } from './command-screenshot-types'

/**
 * The sensitive list's defaults, one list: apps by lower-case exe name, and their web versions by
 * site entry (a lower-case host, optionally with ONE leading path segment; see `matchSite`).
 * Signal has no web app.
 */
const DEFAULTS = [
  'signal.exe',
  'whatsapp.exe',
  'whatsapp.root.exe',
  'telegram.exe',
  'threema.exe',
  'threema-desktop.exe',
  'ms-teams.exe',
  'teams.exe',
  'slack.exe',
  'discord.exe',
  'messenger.exe',
  'element.exe',
  'outlook.exe',
  'olk.exe',
  'thunderbird.exe',
  'hxoutlook.exe',
  'windowscommunicationsapps.exe',
  'web.whatsapp.com',
  'web.telegram.org',
  'app.slack.com',
  'discord.com/app',
  'discord.com/channels',
  'teams.microsoft.com',
  'teams.live.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'mail.google.com',
  'messages.google.com',
  'app.element.io',
  'www.messenger.com',
  'mail.proton.me',
  'proton.me/mail'
]

/**
 * Browsers whose address bar is probed for a sensitive site before the consent question. Only
 * these: probing every Chromium-class window would add a helper run to every Electron app's
 * appshot, so a browser missing here is not probed and its sensitive sites do not ask (its
 * process-name rule still applies). The helper finds Chromium's and Firefox's address bars only.
 * The resident helper's early-grab gate checks the same browsers (`grabPolicy`).
 */
export const BROWSERS: ReadonlySet<string> = new Set([
  'chrome.exe',
  'msedge.exe',
  'firefox.exe',
  'brave.exe',
  'opera.exe',
  'vivaldi.exe',
  'arc.exe',
  'chromium.exe',
  'helium.exe',
  'thorium.exe',
  'librewolf.exe',
  'waterfox.exe',
  'floorp.exe',
  'zen.exe'
])

/**
 * Saved lists from before site entries existed have no `sensitiveVersion`; they gain the default
 * sites once. Bump it only to ADD defaults: a migration may add prompts, never remove one.
 */
const SENSITIVE_VERSION = 2

const executable = (value: string) => /^[\w.-][\w .-]{0,255}\.exe$/i.test(value)

// A lower-case host of two or more labels, its last label starting with a letter (so no bare IPv4),
// then at most one path segment.
const SITE = /^(?=[^/]{1,253}(?:\/|$))(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?(?:\/[a-z\d._~-]{1,64})?$/

const site = (value: string) => !executable(value) && SITE.test(value)

/** A sensitive-list entry as main stores it: a lower-case exe name or site entry, or null. */
function entry(value: unknown): string | null {
  if (typeof value !== 'string') {return null}
  const name = value.toLowerCase()
  return executable(name) || SITE.test(name) ? name : null
}

// Room for a full list from before sites existed (128 apps) plus every default site.
const LIST_MAX = 256

/** A saved list of valid entries, de-duplicated, or null. */
function names(value: unknown): string[] | null {
  const list = Array.isArray(value) && value.length <= LIST_MAX ? value.map(entry) : null
  return list && list.every(Boolean) ? [...new Set(list as string[])] : null
}

/**
 * The site entry `url` is on, or null. `url` is an address bar's value, with or without a scheme
 * (`web.whatsapp.com/` as Chrome shows it). The host must equal the entry's (no subdomain
 * wildcard; one trailing dot ignored) and, when the entry has a path segment, the URL's first
 * path segment must equal it (case-folded: a miss would skip a prompt, a false match only asks).
 */
export function matchSite(url: string, entries: readonly string[]): string | null {
  let parsed: URL
  try {
    parsed = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `https://${url}`)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {return null}
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  const segment = parsed.pathname.split('/')[1]?.toLowerCase() ?? ''
  return entries.find(item => {
    if (!site(item)) {return false}
    const [entryHost, entryPath] = item.split('/')
    return entryHost === host && (entryPath === undefined || entryPath === segment)
  }) ?? null
}

/** Only a fresh install defaults to info. Old text consent did not cover link targets. */
export function readOptions(saved?: Record<string, unknown>): AppshotOptions {
  const { level, destination, after, sensitive, allowed, includeText, sensitiveVersion } = saved ?? {}
  const kept = names(sensitive)
  // Narrows only: a list from before sites existed gains the default sites, and nothing is dropped.
  const old = typeof sensitiveVersion !== 'number' || sensitiveVersion < SENSITIVE_VERSION
  const list = !kept ? [...DEFAULTS] : old ? [...new Set([...kept, ...DEFAULTS.filter(site)])] : kept
  const legacy = !saved || (level === undefined && includeText === true) ? 'info' : 'image'

  return {
    level: level === 'info' || level === 'full' ? level : legacy,
    after: after === 'background' ? after : 'forward',
    destination: destination === 'current' || destination === 'new' ? destination : 'auto',
    sensitive: list,
    allowed: (names(allowed) ?? []).filter(name => list.includes(name))
  }
}

/** What the Windows helper's early-grab gate needs to know (GrabGate in command-screenshot-monitor-win.cs). */
export interface GrabPolicy {
  /** The sensitive entries that still ask: `sensitive` without `allowed`. */
  pending: string[]
  browsers: string[]
}

/**
 * The entries that still ask are all the gate needs: an app or site on `pending` is never grabbed
 * before main's own path (and its prompt) ran. Entries are validated names: no tab, no `|`.
 */
export function grabPolicy({ sensitive, allowed }: AppshotOptions): GrabPolicy {
  return { pending: sensitive.filter(item => !allowed.includes(item)), browsers: [...BROWSERS] }
}

/** What goes to disk: the options and the list version `readOptions` migrates from. */
export function savedOptions<T extends AppshotOptions>(options: T): T & { sensitiveVersion: number } {
  return { ...options, sensitiveVersion: SENSITIVE_VERSION }
}

export function changeOptions(options: AppshotOptions, change: unknown): AppshotOptions {
  const entries = change && typeof change === 'object' ? Object.entries(change) : []
  if (entries.length !== 1) {throw new Error('Expected one Appshot setting')}
  const [key, value] = entries[0]!
  const { sensitive, allowed } = options
  if (key === 'level' && ['image', 'info', 'full'].includes(value)) {return { ...options, level: value }}
  if (key === 'after' && ['background', 'forward'].includes(value)) {return { ...options, after: value }}
  if (key === 'destination' && ['current', 'auto', 'new'].includes(value)) {return { ...options, destination: value }}
  if (key === 'reset' && value === true) {return { ...options, sensitive: [...DEFAULTS], allowed: [] }}
  const name = entry(value)
  if (!name) {throw new Error('Expected an executable name or a site')}
  if (key === 'add' && sensitive.length < LIST_MAX) {return { ...options, sensitive: [...new Set([...sensitive, name])] }}
  if (!sensitive.includes(name)) {throw new Error('Not a sensitive app')}
  if (key === 'allow') {return { ...options, allowed: [...new Set([...allowed, name])] }}
  if (key !== 'ask' && key !== 'remove') {throw new Error('Invalid Appshot setting')}
  return {
    ...options,
    sensitive: key === 'remove' ? sensitive.filter(item => item !== name) : sensitive,
    allowed: allowed.filter(item => item !== name)
  }
}

/**
 * The helper polls up to 400 ms for the exact target to be in front (after "Allow" the prompt
 * hides and Windows hands the foreground back); the rest of the budget is the helper's start.
 */
export function verifyForeground(helper: string, target: ScreenshotWindow): Promise<boolean> {
  const args = ['--verify', String(target.windowId), String(target.pid), String(target.ownerPid), target.process!]
  return new Promise(resolve => {
    execFile(helper, args, { timeout: 2000, windowsHide: true, shell: false }, error => resolve(!error))
  })
}

/**
 * `entry` is the sensitive-list entry the question was about (a site entry or the process name),
 * so "Always allow" stores exactly that; null when nothing was asked.
 */
export interface AppshotApproval {
  /** `not-in-front`: the person allowed it, but the target was not back in front in time. */
  decision: 'once' | 'always' | 'cancelled' | 'unavailable' | 'not-in-front'
  entry: string | null
}

/**
 * Asks before a sensitive window is captured at all, at every level: the picture is covered too.
 * A known browser showing a sensitive site that is not allowed asks by that site; `probe` reads its
 * address bar (null on failure, timeout or a denied window: the process rules still apply). The
 * URL is matched here and dropped: it is never logged, stored or put in the question.
 */
export async function approveAppshot(
  target: ScreenshotWindow,
  options: AppshotOptions,
  confirm: (app: string) => Promise<AppshotDecision>,
  verify: (target: ScreenshotWindow) => Promise<boolean>,
  probe: (target: ScreenshotWindow) => Promise<string | null> = async () => null
): Promise<AppshotApproval> {
  const name = target.process
  if (!target.pid || !target.ownerPid || !name || !target.bounds || name === 'applicationframehost.exe')
    {return { decision: 'unavailable', entry: null }}
  const pending = options.sensitive.filter(item => site(item) && !options.allowed.includes(item))
  const url = BROWSERS.has(name) && pending.length ? await probe(target) : null
  const matched = url ? matchSite(url, pending) : null
  const ask = matched ?? (options.sensitive.includes(name) && !options.allowed.includes(name) ? name : null)
  const choice = ask ? await confirm(ask) : 'once'
  if (choice !== 'once' && choice !== 'always') {return { decision: 'cancelled', entry: ask }}
  if (await verify(target)) {return { decision: choice, entry: ask }}
  // Never another window: after an answered prompt, say why nothing came instead of the generic notice.
  return { decision: ask ? 'not-in-front' : 'unavailable', entry: ask }
}
