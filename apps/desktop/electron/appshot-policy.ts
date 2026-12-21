import { execFile } from 'node:child_process'

import {
  isPasswordManagerName,
  isSystemWindowName,
  PASSWORD_MANAGER_PROCESSES,
  SYSTEM_WINDOW_PROCESSES,
  urlHost,
  WINDOW_GUARD_ARGS
} from './command-screenshot-text'
import type {
  AppshotDecision,
  AppshotOptions,
  AppshotPrompt,
  AppshotScope,
  ScreenshotWindow,
  WindowGuard
} from './command-screenshot-types'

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

const isPasswordManager = (name: string) => PASSWORD_MANAGER_PROCESSES.includes(name)

const SCHEME = /^[a-z][a-z\d+.-]*:\/\//i

/** An address bar's value as a URL: a scheme is optional, except that `about:` has no `//`. Null when it is none. */
function parseAddress(value: string): URL | null {
  try {
    return new URL(SCHEME.test(value) || /^about:/i.test(value) ? value : `https://${value}`)
  } catch {
    return null
  }
}

const isWeb = ({ protocol }: URL) => protocol === 'https:' || protocol === 'http:'

/** The first path segment, unescaped and lower-case ('' when there is none); null for a malformed escape. */
function firstSegment({ pathname }: URL): string | null {
  try {
    return decodeURIComponent(pathname.split('/')[1] ?? '').toLowerCase()
  } catch {
    return null
  }
}

/** Chrome's address bar hides a leading `www.`, so an entry with one must match without it. */
const bareHost = (host: string) => host.replace(/^www\./, '')

/**
 * The site entry `url` is on, or null. `url` is an address bar's value, with or without a scheme
 * (`web.whatsapp.com/` as Chrome shows it). The host must equal the entry's (one trailing dot and one
 * leading `www.` ignored; no other subdomain wildcard) and, when the entry has a path segment, the
 * URL's first path segment must equal it (unescaped and case-folded: a miss would skip a prompt, a
 * false match only asks).
 */
export function matchSite(url: string, entries: readonly string[]): string | null {
  const parsed = parseAddress(url)
  if (!parsed || !isWeb(parsed)) {return null}
  const host = bareHost(parsed.hostname.toLowerCase().replace(/\.$/, ''))
  const segment = firstSegment(parsed)
  return entries.find(item => {
    if (!site(item)) {return false}
    const [entryHost, entryPath] = item.split('/')
    return bareHost(entryHost!) === host && (entryPath === undefined || entryPath === segment)
  }) ?? null
}

/**
 * Whether `url` parses as the browser would parse it, so that no match on it means something. False
 * when it is no URL, or when its first path segment can't be decoded. It says nothing about where the
 * value came from: the helper leaves out a bar that is being edited (address-bar-win.cs). A `chrome:`,
 * `about:` or `file:` page is readable and never a site. `new URL` maps an international or escaped
 * host, a dot segment and a backslash as the browser does, so those are plain here. SiteMatch
 * (command-screenshot-monitor-win.cs) has no such parser and is stricter on purpose: what only it
 * doubts skips the early grab, and this decides.
 */
export function isPlainAddress(url: string): boolean {
  const parsed = parseAddress(url)
  return parsed !== null && (!isWeb(parsed) || firstSegment(parsed) !== null)
}

/** Only a fresh install defaults to info. Old text consent did not cover link targets. */
export function readOptions(saved?: Record<string, unknown>): AppshotOptions {
  const { level, destination, after, sensitive, allowed, allowedPasswordManagers, includeText, sensitiveVersion } = saved ?? {}
  // A password manager asks on its own path, whatever this list says: a file that still lists one must not
  // show it twice in Settings.
  const kept = names(sensitive)?.filter(name => !isPasswordManager(name))
  // Narrows only: a list from before sites existed gains the default sites, and nothing is dropped.
  const old = typeof sensitiveVersion !== 'number' || sensitiveVersion < SENSITIVE_VERSION
  const list = !kept ? [...DEFAULTS] : old ? [...new Set([...kept, ...DEFAULTS.filter(site)])] : kept
  const legacy = !saved || (level === undefined && includeText === true) ? 'info' : 'image'

  return {
    level: level === 'info' || level === 'full' ? level : legacy,
    after: after === 'background' ? after : 'forward',
    destination: destination === 'current' || destination === 'new' ? destination : 'auto',
    sensitive: list,
    allowed: (names(allowed) ?? []).filter(name => list.includes(name)),
    allowedPasswordManagers: (names(allowedPasswordManagers) ?? []).filter(isPasswordManager)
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

/**
 * What an answered "Always allow" remembers: `entry` as `approveAppshot` handed it back. A password manager
 * goes on its own list, which only that answer can add to (never `changeOptions`, so never a page): what is
 * done to the sensitive list can neither stop one asking nor give it more than the `minimal` scope.
 */
export function alwaysAllow(options: AppshotOptions, entry: string): AppshotOptions {
  return isPasswordManager(entry)
    ? { ...options, allowedPasswordManagers: [...new Set([...options.allowedPasswordManagers, entry])] }
    : changeOptions(options, { allow: entry })
}

export function changeOptions(options: AppshotOptions, change: unknown): AppshotOptions {
  const entries = change && typeof change === 'object' ? Object.entries(change) : []
  if (entries.length !== 1) {throw new Error('Expected one Appshot setting')}
  const [key, value] = entries[0]!
  const { sensitive, allowed, allowedPasswordManagers } = options
  if (key === 'level' && ['image', 'info', 'full'].includes(value)) {return { ...options, level: value }}
  if (key === 'after' && ['background', 'forward'].includes(value)) {return { ...options, after: value }}
  if (key === 'destination' && ['current', 'auto', 'new'].includes(value)) {return { ...options, destination: value }}
  if (key === 'reset' && value === true) {return { ...options, sensitive: [...DEFAULTS], allowed: [], allowedPasswordManagers: [] }}
  const name = entry(value)
  if (!name) {throw new Error('Expected an executable name or a site')}
  if (key === 'add' && isPasswordManager(name)) {throw new Error('A password manager always asks')}
  if (key === 'add' && sensitive.length < LIST_MAX) {return { ...options, sensitive: [...new Set([...sensitive, name])] }}
  const revokes = key === 'ask' && allowedPasswordManagers.includes(name)
  if (!sensitive.includes(name) && !revokes) {throw new Error('Not a sensitive app')}
  if (key === 'allow') {return { ...options, allowed: [...new Set([...allowed, name])] }}
  if (key !== 'ask' && key !== 'remove') {throw new Error('Invalid Appshot setting')}
  return {
    ...options,
    sensitive: key === 'remove' ? sensitive.filter(item => item !== name) : sensitive,
    allowed: allowed.filter(item => item !== name),
    allowedPasswordManagers: revokes ? allowedPasswordManagers.filter(item => item !== name) : allowedPasswordManagers
  }
}

/**
 * The helper polls up to 400 ms for the exact target to be in front (after "Allow" the prompt
 * hides and Windows hands the foreground back); the rest of the budget is the helper's start.
 *
 * A browser keeps its window and process when its tab changes, so the helper also judges the window's
 * class again: it fails when the window became a password manager's or a system one since the chord. A
 * sensitive SITE is not probed again: a switch to one after the probe is still captured.
 */
export function verifyForeground(helper: string, target: ScreenshotWindow): Promise<boolean> {
  const args = ['--verify', String(target.windowId), String(target.pid), String(target.ownerPid), target.process!,
    windowGuard(target) ?? 'none', ...WINDOW_GUARD_ARGS]
  return new Promise(resolve => {
    execFile(helper, args, { timeout: 2000, windowsHide: true, shell: false }, error => resolve(!error))
  })
}

/** What people call the target's app: its display name, else its exe's stem. Never empty for an identified window. */
export function targetName({ app, process = '' }: ScreenshotWindow): string {
  return app || process.replace(/\.exe$/, '')
}

/**
 * `entry` is what the question was about (a sensitive-list entry, or a password manager's exe), so
 * "Always allow" stores exactly that; null when nothing was asked, or when the question was about an
 * unknown site or a password manager no exe identifies: that answer is never remembered.
 *
 * `not-in-front`: the person allowed it, but the target was not back in front in time. `blocked`: a
 * Windows sign-in, UAC or security prompt, which nobody can allow.
 */
export type AppshotApproval =
  | { decision: 'once' | 'always'; entry: string | null; scope: AppshotScope }
  | { decision: 'not-in-front'; entry: string | null }
  | { decision: 'cancelled' | 'unavailable' | 'blocked'; entry: string | null }

/**
 * Whether a chord's window may be captured only after the person agrees, or never. The helper already
 * judged it (`guard`), over the title too; its process and app name are checked here again, so a stale
 * helper that knows no classes cannot let one through. A window in both classes is `system`.
 *
 * As in the helper, the system names say nothing about a browser: Windows' own windows are never one,
 * and a page may be titled "Windows Security | Microsoft Learn". The text helper still denies that page
 * by its name, which withholds its text, title and URL; `system` would refuse the picture too.
 */
export function windowGuard({ process = '', app = '', guard }: ScreenshotWindow): WindowGuard | null {
  const systemName = !BROWSERS.has(process) && isSystemWindowName(app)
  if (guard === 'system' || systemName || SYSTEM_WINDOW_PROCESSES.includes(process)) {return 'system'}
  return guard || isPasswordManagerName(app) || PASSWORD_MANAGER_PROCESSES.includes(process) ? 'password' : null
}

/** What to ask about the target, if anything, and the entry an "always" stores. */
interface AppshotQuestion {
  prompt: AppshotPrompt | null
  entry: string | null
}

const pendingSites = ({ sensitive, allowed }: AppshotOptions) => sensitive.filter(item => site(item) && !allowed.includes(item))

/**
 * The question the sensitive list calls for. `url` is a known browser's address while a sensitive site
 * still asks, null when it can't be read; undefined for a window that is not probed. The first that
 * applies asks:
 * 1. the sensitive site it is on;
 * 2. `unknown-site`, when the address can't be read: it may be such a site. A website
 *    installed as an app has no address bar, and its app id can't stand in for one: the process is
 *    plain chrome.exe or msedge.exe, and the window's own id is a hash that names no site;
 * 3. the process. Asked last, because allowing a browser never covers a site shown in it.
 * The URL is matched here and dropped: it is never logged, stored or put in the question.
 */
function sensitiveQuestion(target: ScreenshotWindow, name: string, options: AppshotOptions, url: string | null | undefined): AppshotQuestion {
  const { sensitive, allowed, level } = options
  const matched = url ? matchSite(url, pendingSites(options)) : null
  if (url !== undefined && !matched && !(url && isPlainAddress(url)))
    {return { prompt: { kind: 'unknown-site', app: targetName(target), level }, entry: null }}
  const entry = matched ?? (sensitive.includes(name) && !allowed.includes(name) ? name : null)
  return { prompt: entry ? { kind: 'sensitive', app: entry, level } : null, entry }
}

/**
 * The question about a password manager, unless its exe is always allowed. Only its exe can be: a name rule
 * alone (a title, an app name, a vault's host) may be about a browser, which must not be remembered.
 */
function passwordQuestion(name: string, { allowedPasswordManagers, level }: AppshotOptions): AppshotQuestion {
  if (!isPasswordManager(name)) {return { prompt: { kind: 'password', level }, entry: null }}
  if (allowedPasswordManagers.includes(name)) {return { prompt: null, entry: null }}
  return { prompt: { kind: 'password', app: name, level }, entry: name }
}

/**
 * Decides before a window is captured at all, at every level: the picture is covered too. A Windows
 * sign-in, UAC or security prompt is `blocked`, even one whose owner could not be identified, and before
 * anything the person allowed; a password manager asks unless its exe is always allowed, before any probe
 * and whatever the sensitive list says, and its scope is `minimal` either way: its text may hold entries
 * that are not on screen; anything else asks by the sensitive list. While a sensitive site still asks,
 * `probe` reads a known browser's address bar (null when it can't), and a password manager's host there
 * asks as its title would. With no such site there is no probe, so then nothing tells a vault whose tab
 * title does not name it.
 */
export async function approveAppshot(
  target: ScreenshotWindow,
  options: AppshotOptions,
  confirm: (question: AppshotPrompt) => Promise<AppshotDecision>,
  verify: (target: ScreenshotWindow) => Promise<boolean>,
  probe: (target: ScreenshotWindow) => Promise<string | null> = async () => null
): Promise<AppshotApproval> {
  const guard = windowGuard(target)
  if (guard === 'system') {return { decision: 'blocked', entry: null }}
  const name = target.process
  if (!target.pid || !target.ownerPid || !name || !target.bounds || name === 'applicationframehost.exe')
    {return { decision: 'unavailable', entry: null }}
  const probed = !guard && BROWSERS.has(name) && pendingSites(options).length > 0
  const url = probed ? await probe(target) : undefined
  const vault = guard === 'password' || (!!url && isPasswordManagerName(urlHost(url)))
  const { prompt, entry } = vault ? passwordQuestion(name, options) : sensitiveQuestion(target, name, options, url)
  const choice = prompt ? await confirm(prompt) : 'once'
  if (choice !== 'once' && choice !== 'always') {return { decision: 'cancelled', entry }}
  if (await verify(target)) {return { decision: choice, entry, scope: vault ? 'minimal' : 'level' }}
  // Never another window: after an answered prompt, say why nothing came instead of the generic notice.
  return { decision: prompt ? 'not-in-front' : 'unavailable', entry }
}
