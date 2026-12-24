import { execFile } from 'node:child_process'

import {
  bareHost,
  isPasswordManagerName,
  isSystemWindowName,
  PASSWORD_MANAGER_PROCESSES,
  SYSTEM_WINDOW_PROCESSES,
  urlHost,
  WINDOW_GUARD_ARGS,
  type WindowTextResult
} from './command-screenshot-text'
import {
  type AppshotAnswer,
  type AppshotOptions,
  type AppshotPrompt,
  type AppshotScope,
  type CaptureFailure,
  entryScope,
  offersChoice,
  type ProtectionHint,
  type ScreenshotFailure,
  type ScreenshotWindow,
  type VerifyResult,
  type WindowGuard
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
  const host = bareHost(parsed.hostname)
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
  const { level, destination, after, sensitive, allowed, minimal, info, allowedPasswordManagers, includeText, sensitiveVersion } = saved ?? {}
  // A password manager asks on its own path, whatever this list says: a file that still lists one must not
  // show it twice in Settings.
  const kept = names(sensitive)?.filter(name => !isPasswordManager(name))
  // Narrows only: a list from before sites existed gains the default sites, and nothing is dropped.
  const old = typeof sensitiveVersion !== 'number' || sensitiveVersion < SENSITIVE_VERSION
  const list = !kept ? [...DEFAULTS] : old ? [...new Set([...kept, ...DEFAULTS.filter(site)])] : kept
  // A file from before the choice has no scopes: its entries keep what they gave. Damaged ones could hide a
  // narrower entry, so then every entry asks again.
  const least = minimal === undefined ? [] : names(minimal)
  const some = info === undefined ? [] : names(info)
  const remembered = least && some ? (names(allowed) ?? []).filter(name => list.includes(name)) : []
  const legacy = !saved || (level === undefined && includeText === true) ? 'info' : 'image'

  return {
    level: level === 'info' || level === 'full' ? level : legacy,
    after: after === 'background' ? after : 'forward',
    destination: destination === 'current' || destination === 'new' ? destination : 'auto',
    sensitive: list,
    allowed: remembered,
    minimal: remembered.filter(name => least?.includes(name)),
    info: remembered.filter(name => some?.includes(name) && !least?.includes(name)),
    allowedPasswordManagers: (names(allowedPasswordManagers) ?? []).filter(isPasswordManager)
  }
}

/** What the Windows helper's early-grab gate needs to know (GrabGate in command-screenshot-monitor-win.cs). */
export interface GrabPolicy {
  /** What is never grabbed early: the sensitive entries that still ask, and the allowed sites with a stored scope. */
  pending: string[]
  browsers: string[]
}

const asks = ({ sensitive, allowed }: AppshotOptions) => sensitive.filter(item => !allowed.includes(item))
/** The allowed sites that may give less than the level says. */
const limitedSites = ({ minimal, info }: AppshotOptions) => [...minimal, ...info].filter(site)

/**
 * An app or site on `pending` is never grabbed before main's own path (and its prompt) ran. A site allowed
 * at `minimal` or `info` is on it too, though it no longer asks: the gate only says allowed or not, never which
 * site it read, so main would start the level's text read for it. Kept off the early grab, main reads the address
 * itself and holds the rest back. An app needs no such detour: main knows it by its process (`beginAppshot`).
 * Entries are validated names: no tab, no `|`.
 */
export function grabPolicy(options: AppshotOptions): GrabPolicy {
  return { pending: [...asks(options), ...limitedSites(options)], browsers: [...BROWSERS] }
}

/** What goes to disk: the options and the list version `readOptions` migrates from. */
export function savedOptions<T extends AppshotOptions>(options: T): T & { sensitiveVersion: number } {
  return { ...options, sensitiveVersion: SENSITIVE_VERSION }
}

const without = (list: string[], name: string) => list.filter(item => item !== name)
const including = (list: string[], name: string) => [...new Set([...list, name])]

/**
 * What an answered "Always allow" remembers: `entry` and `scope` as `approveAppshot` handed them back. A
 * password manager goes on its own list, which only that answer can add to (never `changeOptions`, so never a
 * page): what is done to the sensitive list can neither stop one asking nor give it more than the `minimal`
 * scope, and neither can `scope`.
 */
export function alwaysAllow(options: AppshotOptions, entry: string, scope: AppshotScope): AppshotOptions {
  return isPasswordManager(entry)
    ? { ...options, allowedPasswordManagers: including(options.allowedPasswordManagers, entry) }
    : {
        ...options,
        allowed: including(options.allowed, entry),
        minimal: scope === 'minimal' ? including(options.minimal, entry) : without(options.minimal, entry),
        info: scope === 'info' ? including(options.info, entry) : without(options.info, entry)
      }
}

/** `{ scope: { entry, scope } }`: the most an always allowed entry gives, whatever the level is now or later. An entry that asks has no scope to change. */
function changeScope(options: AppshotOptions, value: unknown): AppshotOptions {
  const change = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const name = entry(change.entry)
  if (!name || !options.allowed.includes(name)) {throw new Error('Not an allowed app or site')}
  if (change.scope !== 'minimal' && change.scope !== 'info' && change.scope !== 'full') {throw new Error('Invalid Appshot scope')}
  return alwaysAllow(options, name, change.scope)
}

export function changeOptions(options: AppshotOptions, change: unknown): AppshotOptions {
  const entries = change && typeof change === 'object' ? Object.entries(change) : []
  if (entries.length !== 1) {throw new Error('Expected one Appshot setting')}
  const [key, value] = entries[0]!
  const { sensitive, allowed, minimal, info, allowedPasswordManagers } = options
  if (key === 'level' && ['image', 'info', 'full'].includes(value)) {return { ...options, level: value }}
  if (key === 'after' && ['background', 'forward'].includes(value)) {return { ...options, after: value }}
  if (key === 'destination' && ['current', 'auto', 'new'].includes(value)) {return { ...options, destination: value }}
  if (key === 'reset' && value === true) {return { ...options, sensitive: [...DEFAULTS], allowed: [], minimal: [], info: [], allowedPasswordManagers: [] }}
  if (key === 'scope') {return changeScope(options, value)}
  const name = entry(value)
  if (!name) {throw new Error('Expected an executable name or a site')}
  if (key === 'add' && isPasswordManager(name)) {throw new Error('A password manager always asks')}
  if (key === 'add' && sensitive.length < LIST_MAX) {return { ...options, sensitive: including(sensitive, name) }}
  const revokes = key === 'ask' && allowedPasswordManagers.includes(name)
  if (!sensitive.includes(name) && !revokes) {throw new Error('Not a sensitive app')}
  // The narrow scope, as the prompt preselects it: the page can widen it afterwards.
  if (key === 'allow') {return alwaysAllow(options, name, 'minimal')}
  if (key !== 'ask' && key !== 'remove') {throw new Error('Invalid Appshot setting')}
  return {
    ...options,
    sensitive: key === 'remove' ? without(sensitive, name) : sensitive,
    allowed: without(allowed, name),
    minimal: without(minimal, name),
    info: without(info, name),
    allowedPasswordManagers: revokes ? without(allowedPasswordManagers, name) : allowedPasswordManagers
  }
}

/** The helper's exit codes besides 0 (TargetCheck in command-screenshot-monitor-win.cs); any other end is no answer. */
const VERIFY_EXITS: ReadonlyMap<unknown, VerifyResult> = new Map([[1, 'not-in-front'], [3, 'protected']])

/**
 * The helper polls up to 400 ms for the exact target to be in front (after "Allow" the prompt
 * hides and Windows hands the foreground back); the rest of the budget is the helper's start.
 *
 * A browser keeps its window and process when its tab changes, so the helper also judges the window's
 * class again: it fails when the window became a password manager's or a system one since the chord. A
 * sensitive SITE is not probed again: a switch to one after the probe is still captured.
 *
 * It also reads again whether the app blocks screenshots of the window, which it may have started to do since
 * the chord; that answer wins, in front or not.
 */
export function verifyForeground(helper: string, target: ScreenshotWindow): Promise<VerifyResult> {
  const args = ['--verify', String(target.windowId), String(target.pid), String(target.ownerPid), target.process!,
    windowGuard(target) ?? 'none', ...WINDOW_GUARD_ARGS]
  return new Promise(resolve => {
    execFile(helper, args, { timeout: 2000, windowsHide: true, shell: false }, error =>
      resolve(error ? (VERIFY_EXITS.get(error.code) ?? 'verify-failed') : 'ok'))
  })
}

/** What people call the target's app: its display name, else its exe's stem. Never empty for an identified window. */
export function targetName({ app, process = '' }: ScreenshotWindow): string {
  return app || process.replace(/\.exe$/, '')
}

/** The apps, by exe, whose setting for screenshots Hermes can name. */
const PROTECTION_HINTS: ReadonlyMap<string, ProtectionHint> = new Map([['signal.exe', 'signal']])

/** What a target whose app blocks screenshots comes to. */
export function protectedFailure(target: ScreenshotWindow): ScreenshotFailure {
  const hint = PROTECTION_HINTS.get(target.process ?? '')
  return { ok: false, reason: 'protected', app: targetName(target), ...(hint ? { hint } : {}) }
}

/**
 * `entry` is what the question was about (a sensitive-list entry, or a password manager's exe), so
 * "Always allow" stores exactly that; null when nothing was asked, or when the question was about an
 * unknown site or a password manager no exe identifies: that answer is never remembered.
 *
 * `not-in-front`: the person allowed it, but the target was not back in front in time. `blocked`: a
 * Windows sign-in, UAC or security prompt, which nobody can allow. `protected`: the app blocks screenshots
 * of the window, at the chord (nothing was asked) or since. `unavailable`: anything else that kept it from being
 * captured. Those three carry the reason for desktop.log (`code`).
 *
 * `asked`: the person answered a question about it; absent when nothing was asked.
 */
export type AppshotApproval =
  | { decision: 'once' | 'always'; entry: string | null; scope: AppshotScope; asked?: true }
  | { decision: 'not-in-front' | 'protected' | 'unavailable'; entry: string | null; code: CaptureFailure }
  | { decision: 'cancelled' | 'blocked'; entry: string | null }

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

/** The least of several scopes; everything when there is none. */
const narrowest = (scopes: AppshotScope[]): AppshotScope =>
  scopes.includes('minimal') ? 'minimal' : scopes.includes('info') ? 'info' : 'full'

/**
 * What of a read may go out once the page's own address (`page`) counts too. Consent goes by the address bar, which
 * may show less: Helium shows `discord.com` for a page in `discord.com/channels`. So a site on the list that only the
 * page's address is on narrows the approved `scope` to its own: the stored one, or `minimal` while it still asks, as
 * nobody was asked about it. One the bar's address is on as well was decided before the capture and stays as
 * answered. What is held back is `unavailable`, so whoever expected text hears that it is missing.
 */
export function limitByPage(read: WindowTextResult, scope: AppshotScope, options: AppshotOptions): WindowTextResult {
  if ((read.status !== 'ok' && read.status !== 'unavailable') || !read.context || !read.page) {return read}
  const { context, page } = read
  const unseen = options.sensitive.filter(item => matchSite(page, [item]) !== null && matchSite(context.url ?? '', [item]) === null)
  const limit = narrowest([scope, ...unseen.map(item => options.allowed.includes(item) ? entryScope(options, item) : 'minimal')])
  if (limit === scope) {return read}
  const { app, process } = context
  return { status: 'unavailable', reason: 'sensitive-site', ...(limit === 'minimal' ? { context: { app, process, title: '' } } : { context, page }) }
}

/** What to ask about the target, if anything, and the entry an "always" stores. */
interface AppshotQuestion {
  prompt: AppshotPrompt | null
  entry: string | null
  /** What the stored entries allow, which stands when nothing is asked. */
  scope: AppshotScope
}

const pendingSites = (options: AppshotOptions) => asks(options).filter(site)

/**
 * The question the sensitive list calls for. `url` is a known browser's address while a sensitive site
 * still asks or is allowed with a stored scope, null when it can't be read; undefined for a window that is not
 * probed. The first that applies asks:
 * 1. the sensitive site it is on;
 * 2. `unknown-site`, when the address can't be read while a site still asks: it may be that site. A website
 *    installed as an app has no address bar, and its app id can't stand in for one: the process is
 *    plain chrome.exe or msedge.exe, and the window's own id is a hash that names no site;
 * 3. the process. Asked last, because allowing a browser never covers a site shown in it.
 * The stored scope is the narrowest of the process's and the site's it is on. When the address can't be read and
 * matches no site that still asks, it may be any of the sites with a stored scope, so theirs count too.
 * Under `minimal` there is nothing to choose; under `info` everything means no more than that, and the card says so.
 * The URL is matched here and dropped: it is never logged, stored or put in the question.
 */
function sensitiveQuestion(target: ScreenshotWindow, name: string, options: AppshotOptions, url: string | null | undefined): AppshotQuestion {
  const pending = pendingSites(options)
  const matched = url ? matchSite(url, pending) : null
  const unreadable = url !== undefined && !(url && isPlainAddress(url))
  const applying = limitedSites(options).filter(item => (unreadable && !matched) || (!!url && matchSite(url, [item]) !== null))
  const scope = narrowest([name, ...applying].map(item => entryScope(options, item)))
  const level = scope === 'info' && options.level === 'full' ? 'info' : options.level
  const choice = scope !== 'minimal' && level !== 'image'
  if (unreadable && !matched && pending.length > 0)
    {return { prompt: { kind: 'unknown-site', app: targetName(target), level, choice }, entry: null, scope }}
  const entry = matched ?? (asks(options).includes(name) ? name : null)
  return { prompt: entry ? { kind: 'sensitive', app: entry, level, choice } : null, entry, scope }
}

/**
 * The question about a password manager, unless its exe is always allowed. Only its exe can be: a name rule
 * alone (a title, an app name, a vault's host) may be about a browser, which must not be remembered. Always
 * `minimal`, asked or not: its text may hold entries that are not on screen.
 */
function passwordQuestion(name: string, { allowedPasswordManagers, level }: AppshotOptions): AppshotQuestion {
  if (!isPasswordManager(name)) {return { prompt: { kind: 'password', level }, entry: null, scope: 'minimal' }}
  if (allowedPasswordManagers.includes(name)) {return { prompt: null, entry: null, scope: 'minimal' }}
  return { prompt: { kind: 'password', app: name, level }, entry: name, scope: 'minimal' }
}

/**
 * Decides before a window is captured at all, at every level: the picture is covered too. In this order:
 * 1. a Windows sign-in, UAC or security prompt is `blocked`, even one whose owner could not be identified,
 *    and before anything the person allowed;
 * 2. a window whose app blocks screenshots is `protected`: Windows would give no picture of it, so asking
 *    would promise one, and its text is no substitute;
 * 3. a password manager asks unless its exe is always allowed, before any probe and whatever the sensitive
 *    list says, and its scope is `minimal` either way;
 * 4. while a sensitive site still asks or is allowed with a stored scope, `probe` reads a known browser's address bar
 *    (null when it can't), and a password manager's host there asks as its title would. With no such site there
 *    is no probe, so then nothing tells a vault whose tab title does not name it;
 * 5. anything else asks by the sensitive list (`sensitiveQuestion`).
 * The scope is the narrowest of what applies: the stored one of the process and of the site, and the answer's
 * when there was a question. An answer gives everything only when its question offered that, and then only what
 * the question's level named: an Always at `info` must not turn into the window's text once the level is raised.
 */
export async function approveAppshot(
  target: ScreenshotWindow,
  options: AppshotOptions,
  confirm: (question: AppshotPrompt) => Promise<AppshotAnswer>,
  verify: (target: ScreenshotWindow) => Promise<VerifyResult>,
  probe: (target: ScreenshotWindow) => Promise<string | null> = async () => null
): Promise<AppshotApproval> {
  const guard = windowGuard(target)
  if (guard === 'system') {return { decision: 'blocked', entry: null }}
  const name = target.process
  if (!target.pid || !target.ownerPid || !name || !target.bounds || name === 'applicationframehost.exe')
    {return { decision: 'unavailable', entry: null, code: 'unidentified' }}
  if (target.protected) {return { decision: 'protected', entry: null, code: 'protected' }}
  const probed = !guard && BROWSERS.has(name) && grabPolicy(options).pending.some(site)
  const url = probed ? await probe(target) : undefined
  const vault = guard === 'password' || (!!url && isPasswordManagerName(urlHost(url)))
  const { prompt, entry, scope } = vault ? passwordQuestion(name, options) : sensitiveQuestion(target, name, options, url)
  const answer = prompt ? await confirm(prompt) : null
  const decision = answer?.decision ?? 'once'
  if (decision === 'unanswered' || decision === 'prompt-failed') {return { decision: 'unavailable', entry, code: decision }}
  if (decision !== 'once' && decision !== 'always') {return { decision: 'cancelled', entry }}
  // Without the choice a stored `minimal` applies, or the level is "Screenshot only", which offered nothing more.
  const approved = !prompt ? scope : offersChoice(prompt) && answer?.scope === 'level' && prompt.level !== 'image' ? prompt.level : 'minimal'
  const checked = await verify(target)
  if (checked === 'ok') {return { decision, entry, scope: approved, ...(prompt ? { asked: true as const } : {}) }}
  // Never another window: after an answered prompt, say why nothing came instead of the generic notice. Only what
  // the check found: one that gave no answer blames no window.
  const told = checked === 'protected' || (checked === 'not-in-front' && prompt) ? checked : 'unavailable'
  return { decision: told, entry, code: checked }
}
