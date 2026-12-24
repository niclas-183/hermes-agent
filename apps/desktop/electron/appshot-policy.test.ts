import type * as ChildProcess from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { alwaysAllow, approveAppshot, BROWSERS, changeOptions, grabPolicy, isPlainAddress, limitByPage, matchSite, readOptions, savedOptions, verifyForeground, windowGuard } from './appshot-policy'
import { PASSWORD_MANAGER_PROCESSES, WINDOW_GUARD_ARGS, type WindowTextResult } from './command-screenshot-text'
import type { AppshotAnswer, AppshotDecision, AppshotOptions, AppshotPick, AppshotScope, ScreenshotWindow } from './command-screenshot-types'

const execFile = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({ ...(await importOriginal<typeof ChildProcess>()), execFile }))

const target = { windowId: 456, pid: 7, ownerPid: 8, process: 'signal.exe', x: 0, y: 0, width: 900, height: 600 }
const fixture = { ...target, bounds: { x: 0, y: 0, width: 900, height: 600 } }

/** What the consent window resolves: `minimal` unless the person picked everything. */
const answer = (decision: AppshotAnswer['decision'], scope: AppshotPick = 'minimal'): AppshotAnswer => ({ decision, scope })
/** `entries` allowed with everything the level says, as a file from before the choice has them. */
const allowedAtLevel = (options: AppshotOptions, ...entries: string[]) =>
  entries.reduce((next, entry) => alwaysAllow(next, entry, 'full'), options)

// native/<name>.samples.tsv: <expected><TAB><address bar value>.
function sampleRows(name: string): [string, string][] {
  return readFileSync(path.join(import.meta.dirname, `native/${name}.samples.tsv`), 'utf8')
    .split('\n')
    .filter(line => line && !line.startsWith('#'))
    .map(line => line.split('\t') as [string, string])
}

it('never silently enables links or upgrades an image-only existing install', () => {
  expect(readOptions().level).toBe('info')
  for (const saved of [{ enabled: true }, { includeText: false }, { level: 'other' }]) {
    expect(readOptions(saved).level).toBe('image')
  }
  expect(readOptions({ includeText: true }).level).toBe('info')
  expect(() => changeOptions(readOptions(), { level: 'all' })).toThrow()
  expect(() => changeOptions(readOptions(), { add: '../fake.exe' })).toThrow()
})

it.each(['image', 'info', 'full'] as const)(
  'gates %s on a single decision and the same foreground identity',
  async level => {
    const options = { ...readOptions(), level }
    const confirm = vi
      .fn()
      .mockResolvedValueOnce(answer('cancel'))
      .mockResolvedValueOnce(answer('always'))
      .mockResolvedValueOnce(answer('once'))
    const verify = vi.fn().mockResolvedValueOnce('not-in-front').mockResolvedValueOnce('ok')
    const approve = async () => (await approveAppshot(fixture, options, confirm, verify)).decision
    expect(await approve()).toBe('cancelled')
    expect(verify).not.toHaveBeenCalled()
    // Allowed, but the target was not back in front: nothing is captured, and the reason is specific.
    expect(await approve()).toBe('not-in-front')
    expect(verify).toHaveBeenCalledWith(fixture)
    expect(await approve()).toBe('once')
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(confirm).toHaveBeenCalledWith({ kind: 'sensitive', app: 'signal.exe', level, choice: level !== 'image' })
  }
)

it('keeps the generic unavailable when nothing was asked and the target is not in front', async () => {
  const confirm = vi.fn()
  const verify = vi.fn().mockResolvedValue('not-in-front')
  expect(await approveAppshot({ ...fixture, process: 'notepad.exe' }, readOptions(), confirm, verify)).toEqual({
    decision: 'unavailable',
    entry: null,
    code: 'not-in-front'
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(await approveAppshot(fixture, readOptions(), confirm.mockResolvedValue(answer('once')), verify)).toEqual({
    decision: 'not-in-front',
    entry: 'signal.exe',
    code: 'not-in-front'
  })
})

it('fails closed without a resolved owner; exceptions are per executable, removable and resettable', async () => {
  const confirm = vi.fn().mockResolvedValue(answer('cancel'))
  const verify = vi.fn().mockResolvedValue('ok')
  const defaults = readOptions()
  const decision = async (...args: Parameters<typeof approveAppshot>) => (await approveAppshot(...args)).decision
  for (const process of [undefined, 'applicationframehost.exe']) {
    expect(await decision({ ...fixture, process }, defaults, confirm, verify)).toBe('unavailable')
  }
  const allow = changeOptions(defaults, { allow: 'signal.exe' })
  expect(await decision(fixture, allow, confirm, verify)).toBe('once')
  expect(confirm).not.toHaveBeenCalled()
  expect(await decision({ ...fixture, process: 'olk.exe' }, allow, confirm, verify)).toBe('cancelled')
  const reset = changeOptions(allow, { reset: true })
  expect(await decision(fixture, reset, confirm, verify)).toBe('cancelled')
  expect(changeOptions(allow, { remove: 'signal.exe' }).allowed).toEqual([])
  expect(changeOptions(reset, { add: 'PRIVATE.EXE' }).sensitive).toContain('private.exe')
})

describe('matchSite', () => {
  const defaults = readOptions().sensitive

  it.each([
    ['web.whatsapp.com/', 'web.whatsapp.com'],
    ['https://web.whatsapp.com/', 'web.whatsapp.com'],
    ['WEB.WhatsApp.com', 'web.whatsapp.com'],
    ['web.whatsapp.com.', 'web.whatsapp.com'],
    ['http://web.telegram.org/k/#@chat', 'web.telegram.org'],
    ['discord.com/channels/123/456', 'discord.com/channels'],
    ['https://discord.com/app', 'discord.com/app'],
    ['mail.proton.me/u/0/inbox', 'mail.proton.me'],
    ['proton.me/mail/', 'proton.me/mail'],
    ['outlook.office.com/mail/inbox?x=1', 'outlook.office.com'],
    ['https://someone@mail.google.com/mail/u/0', 'mail.google.com'],
    // Resolved as the browser does. Not in the shared samples: the helper's gate leaves these to main.
    ['https://web.whatsapp。com/', 'web.whatsapp.com'],
    ['web%2ewhatsapp.com', 'web.whatsapp.com'],
    ['discord.com/%61pp', 'discord.com/app'],
    ['discord.com/%41PP/x', 'discord.com/app'],
    ['discord.com/./app', 'discord.com/app'],
    ['discord.com/../app', 'discord.com/app'],
    ['discord.com\\..\\app', 'discord.com/app'],
    // The host alone decides here, whatever the path holds.
    ['web.whatsapp.com/%E0%A4%A', 'web.whatsapp.com']
  ])('matches %j as %s', (url, entry) => {
    expect(matchSite(url, defaults)).toBe(entry)
  })

  it.each([
    'discord.com/',
    'discord.com',
    'discord.com/application',
    'evil-web.whatsapp.com.example',
    'web.whatsapp.com.evil.com',
    'whatsapp.com',
    'my.web.whatsapp.com',
    'proton.me/pass',
    'proton.me',
    'https://web.whatsapp.com@evil.example/',
    'file:///C:/web.whatsapp.com',
    'chrome://settings',
    'web.whatsapp.com:bad',
    'search for web.whatsapp.com'
  ])('does not match %j', url => {
    expect(matchSite(url, defaults)).toBeNull()
  })

  it('matches only entries still on the list', () => {
    expect(matchSite('web.whatsapp.com', ['signal.exe'])).toBeNull()
    expect(matchSite('example.com/notes/1', ['example.com/notes'])).toBe('example.com/notes')
    // The stored entry comes back, however its `www.` is written: it is what Always allow stores.
    expect(matchSite('example.com/notes/1', ['www.example.com/notes'])).toBe('www.example.com/notes')
    expect(matchSite('www.example.com/notes/1', ['example.com/notes'])).toBe('example.com/notes')
  })

  // The same samples the Windows helper's gate (SiteMatch, command-screenshot-gesture.test.cs) is held to.
  it('agrees with the early-grab gate on the shared samples', () => {
    const samples = sampleRows('site-match')

    expect(samples.length).toBeGreaterThanOrEqual(25)

    for (const [entry, url] of samples) {
      expect(matchSite(url, defaults), url).toBe(entry === '-' ? null : entry)
    }
  })
})

it.each(sampleRows('site-plain'))('takes the address as %s: %j', (kind, url) => {
  expect(isPlainAddress(url)).toBe(kind === 'plain')
})

describe('grabPolicy', () => {
  it('sends the entries that still ask, and the browsers whose address bar is checked', () => {
    const { pending, browsers } = grabPolicy(allowedAtLevel(readOptions(), 'web.whatsapp.com', 'slack.exe'))

    expect(pending).toContain('signal.exe')
    expect(pending).toContain('mail.google.com')
    expect(pending).not.toContain('web.whatsapp.com')
    expect(pending).not.toContain('slack.exe')
    expect(browsers).toEqual([...BROWSERS])
    // The helper splits on these.
    expect([...pending, ...browsers].some(entry => /[\t|\n]/.test(entry))).toBe(false)
  })

  it('keeps a site allowed for the picture and app name pending, and never an app allowed that way', () => {
    const options = alwaysAllow(alwaysAllow(allowedAtLevel(readOptions(), 'mail.google.com'), 'web.whatsapp.com', 'minimal'), 'slack.exe', 'minimal')
    const { pending } = grabPolicy(options)

    // Only main's own path can tell such a site and hold its text back; an app's picture is allowed as it is.
    expect(pending).toContain('web.whatsapp.com')
    expect(pending).not.toContain('slack.exe')
    expect(pending).not.toContain('mail.google.com')
  })
})

// The bar shows `discord.com`, which is no sensitive site; the page's own address says which one it is.
describe('limitByPage', () => {
  const SITE = 'discord.com/channels'
  const page = 'https://discord.com/channels/123/456?jump=1'
  const context = { app: 'Helium', process: 'helium.exe', title: 'general - Discord', url: 'discord.com' }
  const read = {
    status: 'ok', context, page, text: 'see you at 8', links: [{ name: 'Doc', url: 'https://example.com/a' }],
    truncated: false, partial: false, source: 'text-pattern'
  } as const satisfies WindowTextResult
  const appOnly = { status: 'unavailable', reason: 'sensitive-site', context: { app: 'Helium', process: 'helium.exe', title: '' } }
  const noText = { status: 'unavailable', reason: 'sensitive-site', context, page }
  const allowed = (scope: AppshotScope) => alwaysAllow(readOptions(), SITE, scope)

  it.each([
    ['still asks', readOptions(), 'full', appOnly],
    ['still asks', readOptions(), 'info', appOnly],
    ['gives the app name', allowed('minimal'), 'full', appOnly],
    ['gives the app name', allowed('minimal'), 'info', appOnly],
    ['gives title and address', allowed('info'), 'full', noText],
    ['gives title and address', allowed('info'), 'info', read],
    ['gives everything', allowed('full'), 'full', read],
    ['gives everything', allowed('full'), 'info', read],
    ['is on the list no more', changeOptions(readOptions(), { remove: SITE }), 'full', read]
  ] as const)('narrows a read to what the site gives: it %s (%#)', (_case, options, scope, limited) => {
    expect(limitByPage(read, scope, options)).toEqual(limited)
  })

  it('takes the narrowest of several sites the page is on', () => {
    const both = alwaysAllow(alwaysAllow(changeOptions(readOptions(), { add: 'www.discord.com/channels' }), SITE, 'info'), 'www.discord.com/channels', 'minimal')

    expect(limitByPage(read, 'full', both)).toEqual(appOnly)
  })

  it('leaves a site the bar already showed to its answered question', () => {
    for (const url of ['discord.com/channels/123', 'https://www.discord.com/channels/9']) {
      const shown = { ...read, context: { ...context, url } }
      for (const options of [readOptions(), allowed('minimal')]) {
        expect(limitByPage(shown, 'full', options)).toBe(shown)
      }
    }
    // The whole host was asked about, so its answer does not cover the narrower entry.
    expect(limitByPage(read, 'full', changeOptions(readOptions(), { add: 'discord.com' }))).toEqual(appOnly)
  })

  it('judges the page whatever the bar shows', () => {
    for (const url of ['example.com', 'chrome://newtab', undefined]) {
      expect(limitByPage({ ...read, context: { ...context, url }, page: 'https://web.whatsapp.com/' }, 'full', readOptions())).toEqual(appOnly)
    }
    expect(limitByPage({ status: 'unavailable', reason: 'elevated', context, page }, 'full', readOptions())).toEqual(appOnly)
  })

  it('leaves every other read alone', () => {
    const { page: _page, ...noPage } = read
    for (const other of [
      noPage,
      { ...read, page: 'https://discord.com/blog' },
      { ...read, page: 'https://discord.com.evil.example/channels/1' },
      { ...read, page: 'view-source:https://discord.com/channels/1' },
      { status: 'minimal', context: appOnly.context },
      { status: 'denied', by: 'name', process: 'helium.exe', app: 'Helium' },
      { status: 'unavailable', reason: 'timeout' }
    ] satisfies WindowTextResult[]) {
      expect(limitByPage(other, 'full', readOptions())).toBe(other)
    }
  })
})

describe('sensitive sites', () => {
  const browser = { ...fixture, process: 'chrome.exe' }

  it('asks by the matched site, never with the URL, and keys allow by the site', async () => {
    const url = 'https://web.whatsapp.com/?chat=secret-thread'
    const probe = vi.fn().mockResolvedValue(url)
    const confirm = vi.fn().mockResolvedValue(answer('always'))
    const verify = vi.fn().mockResolvedValue('ok')
    const options = readOptions()

    expect(await approveAppshot(browser, options, confirm, verify, probe)).toEqual({
      decision: 'always',
      entry: 'web.whatsapp.com',
      scope: 'minimal',
      asked: true
    })
    expect(probe).toHaveBeenCalledExactlyOnceWith(browser)
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'sensitive', app: 'web.whatsapp.com', level: 'info', choice: true })
    expect(JSON.stringify(confirm.mock.calls)).not.toContain('secret-thread')

    // Always allow for the site stops the question for it, and only for it.
    const allowed = changeOptions(options, { allow: 'web.whatsapp.com' })
    confirm.mockClear()
    expect((await approveAppshot(browser, allowed, confirm, verify, probe)).decision).toBe('once')
    expect(confirm).not.toHaveBeenCalled()
    probe.mockResolvedValueOnce('mail.google.com/mail/u/0/')
    confirm.mockResolvedValueOnce(answer('cancel'))
    expect(await approveAppshot(browser, allowed, confirm, verify, probe)).toEqual({
      decision: 'cancelled',
      entry: 'mail.google.com'
    })
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'sensitive', app: 'mail.google.com', level: 'info', choice: true })
  })

  it.each(['unanswered', 'prompt-failed'] as const)('approves nothing for a question that ended as %s, and says so apart from a cancel', async decision => {
    const verify = vi.fn().mockResolvedValue('ok')
    const confirm = vi.fn().mockResolvedValue(answer(decision, 'level'))
    const signal = { ...browser, process: 'signal.exe' }

    expect(await approveAppshot(signal, readOptions(), confirm, verify)).toEqual({ decision: 'unavailable', entry: 'signal.exe', code: decision })
    expect(verify).not.toHaveBeenCalled()
  })

  it('asks by the process when a readable address is on no sensitive site', async () => {
    const verify = vi.fn().mockResolvedValue('ok')
    const confirm = vi.fn().mockResolvedValue(answer('cancel'))
    // A browser the user marked sensitive by its process still asks by its process.
    const options = changeOptions(readOptions(), { add: 'chrome.exe' })
    for (const address of ['example.com/news', 'chrome://newtab']) {
      const probe = vi.fn().mockResolvedValue(address)
      expect(await approveAppshot(browser, options, confirm, verify, probe)).toEqual({
        decision: 'cancelled',
        entry: 'chrome.exe'
      })
      expect(probe).toHaveBeenCalledOnce()
    }
    expect(confirm.mock.calls).toEqual(Array(2).fill([{ kind: 'sensitive', app: 'chrome.exe', level: 'info', choice: true }]))
  })

  it('probes only a known browser, and only while a site asks or gives less than the level', async () => {
    const verify = vi.fn().mockResolvedValue('ok')
    const confirm = vi.fn().mockResolvedValue(answer('once'))
    const probe = vi.fn().mockResolvedValue('web.whatsapp.com')
    const options = readOptions()

    for (const process of ['notepad.exe', 'signal.exe', 'code.exe']) {
      await approveAppshot({ ...fixture, process }, options, confirm, verify, probe)
    }
    expect(probe).not.toHaveBeenCalled()
    // Signal asks by its process, as before.
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'sensitive', app: 'signal.exe', level: 'info', choice: true })
    confirm.mockClear()

    const sites = options.sensitive.filter(item => !item.endsWith('.exe'))
    const allAllowed = allowedAtLevel(options, ...sites)
    expect(await approveAppshot(browser, allAllowed, confirm, verify, probe)).toEqual({ decision: 'once', entry: null, scope: 'full' })
    const removed = sites.reduce((next, site) => changeOptions(next, { remove: site }), options)
    probe.mockResolvedValue(null)
    await approveAppshot({ ...fixture, process: 'msedge.exe' }, removed, confirm, verify, probe)
    await approveAppshot(browser, allAllowed, confirm, verify, probe)
    expect(probe).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('a browser whose site is unknown', () => {
  const browser = { ...fixture, process: 'msedge.exe', app: 'Microsoft Edge' }
  const inFront = () => vi.fn().mockResolvedValue('ok')

  // readSiteUrl gives null for no address bar, an empty one, a timeout and a failed helper (command-screenshot-text.test.ts).
  it.each((['image', 'info', 'full'] as const).flatMap(level => [null, ...sampleRows('site-plain').filter(([kind]) => kind === 'unsure').map(([, url]) => url)]
    .map(url => [level, url] as const)))('asks before a %s capture when the address is %j; cancel ends it', async (level, url) => {
    const confirm = vi.fn().mockResolvedValue(answer('cancel'))
    const verify = inFront()

    expect(await approveAppshot(browser, { ...readOptions(), level }, confirm, verify, async () => url)).toEqual({
      decision: 'cancelled',
      entry: null
    })
    // The browser's name only: never the address.
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'unknown-site', app: 'Microsoft Edge', level, choice: level !== 'image' })
    expect(verify).not.toHaveBeenCalled()
  })

  it('asks by the site when an unusual spelling still resolves to a sensitive one', async () => {
    const confirm = vi.fn().mockResolvedValue(answer('cancel'))
    await approveAppshot(browser, readOptions(), confirm, inFront(), async () => 'discord.com/%61pp')
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'sensitive', app: 'discord.com/app', level: 'info', choice: true })
  })

  it.each(['chrome://newtab', 'edge://settings', 'about:blank', 'file:///C:/notes.html', 'example.com/news', 'müller.de/%C3%BCber'])(
    'does not ask for the readable %s',
    async url => {
      const confirm = vi.fn()
      expect(await approveAppshot(browser, readOptions(), confirm, inFront(), async () => url)).toEqual({
        decision: 'once',
        entry: null,
        scope: 'full'
      })
      expect(confirm).not.toHaveBeenCalled()
    }
  )

  it('asks once, about the site, whether the browser itself still asks or is always allowed', async () => {
    const marked = changeOptions(readOptions(), { add: 'msedge.exe' })
    for (const options of [marked, allowedAtLevel(marked, 'msedge.exe')]) {
      const confirm = vi.fn().mockResolvedValue(answer('once'))
      expect(await approveAppshot(browser, options, confirm, inFront(), async () => null)).toEqual({
        decision: 'once',
        entry: null,
        scope: 'minimal',
        asked: true
      })
      expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'unknown-site', choice: true }))
    }
  })

  it('hands back no entry to remember, even for "always" or a browser that left the front', async () => {
    const confirm = vi.fn().mockResolvedValue(answer('always'))
    const verify = vi.fn().mockResolvedValueOnce('ok').mockResolvedValueOnce('not-in-front')
    const approve = () => approveAppshot(browser, readOptions(), confirm, verify, async () => null)

    expect((await approve()).entry).toBeNull()
    expect(await approve()).toEqual({ decision: 'not-in-front', entry: null, code: 'not-in-front' })
  })

  it('names a browser without a display name by its file name', async () => {
    const confirm = vi.fn().mockResolvedValue(answer('cancel'))
    await approveAppshot({ ...browser, app: undefined }, readOptions(), confirm, inFront(), async () => null)
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ app: 'msedge' }))
  })

  it('leaves other apps on the same engine alone: no probe, no question', async () => {
    const confirm = vi.fn()
    const probe = vi.fn().mockResolvedValue(null)
    for (const process of ['code.exe', 'obsidian.exe', 'spotify.exe']) {
      expect((await approveAppshot({ ...fixture, process }, readOptions(), confirm, inFront(), probe)).decision).toBe('once')
    }
    expect(probe).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('a window whose text is never read', () => {
  const plain = { ...fixture, process: 'notes.exe', app: 'Notes' }
  const LEVELS = ['image', 'info', 'full'] as const

  function deciding(decision: AppshotDecision = 'cancel') {
    // The widest answer there is: a password manager must stay minimal whatever comes back.
    const confirm = vi.fn().mockResolvedValue(answer(decision, 'level'))
    const verify = vi.fn().mockResolvedValue('ok')
    const probe = vi.fn().mockResolvedValue('web.whatsapp.com')
    const approve = (window: ScreenshotWindow, level: (typeof LEVELS)[number] = 'info', options = readOptions()) =>
      approveAppshot(window, { ...options, level }, confirm, verify, probe)

    return { approve, confirm, probe, verify }
  }

  /** What the prompt may name: the exe, only when it identifies the app. */
  const passwordManagers: [string, ScreenshotWindow, string | null][] = [
    ['its process', { ...plain, process: 'keepassxc.exe' }, 'keepassxc.exe'],
    ["its process, with the helper's guard", { ...plain, process: '1password.exe', app: '1Password', guard: 'password' }, '1password.exe'],
    ["the helper's guard alone, for a vault in a browser tab", { ...plain, process: 'chrome.exe', app: 'Google Chrome', guard: 'password' }, null],
    ['its app name alone', { ...plain, process: 'pm.exe', app: 'Proton Pass' }, null]
  ]

  it.each(LEVELS.flatMap(level => passwordManagers.map(([by, window, app]) => [level, by, window, app] as const)))(
    'asks about a password manager before a %s capture, by %s, and before any probe',
    async (level, _by, window, app) => {
      const { approve, confirm, probe, verify } = deciding()
      expect(await approve(window, level)).toEqual({ decision: 'cancelled', entry: app })
      // Without an exe that identifies it: the kind alone, no app name, which for a web vault would be the browser's.
      expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'password', level, ...(app ? { app } : {}) })
      expect(probe).not.toHaveBeenCalled()
      expect(verify).not.toHaveBeenCalled()
    }
  )

  it.each(LEVELS.flatMap(level => PASSWORD_MANAGER_PROCESSES.map(process => [level, process] as const)))(
    'remembers an always for %s and %s: no question any more, still checked, still minimal',
    async (level, process) => {
      const { approve, confirm, verify } = deciding('always')
      const window = { ...plain, process }
      const first = await approve(window, level)
      expect(first).toEqual({ decision: 'always', entry: process, scope: 'minimal', asked: true })

      // Whatever scope came with it, it goes on its own list and stays minimal.
      const options = alwaysAllow(readOptions(), first.entry!, 'full')
      expect(options.allowedPasswordManagers).toEqual([process])
      // Never on the sensitive list: nothing done there can touch it.
      expect(options).toMatchObject({ sensitive: readOptions().sensitive, allowed: [], minimal: [] })

      confirm.mockClear()
      verify.mockClear()
      expect(await approve(window, level, options)).toEqual({ decision: 'once', entry: null, scope: 'minimal' })
      expect(confirm).not.toHaveBeenCalled()
      expect(verify).toHaveBeenCalledExactlyOnceWith(window)
      verify.mockResolvedValue('not-in-front')
      expect(await approve(window, level, options)).toEqual({ decision: 'unavailable', entry: null, code: 'not-in-front' })
    }
  )

  it('hands back nothing to remember for a password manager no exe identifies, and one allowed exe covers no other', async () => {
    const { approve, confirm } = deciding('always')
    const options = alwaysAllow(readOptions(), 'keepassxc.exe', 'minimal')

    for (const [, window, app] of passwordManagers.filter(([, { process }]) => process !== 'keepassxc.exe')) {
      expect(await approve(window, 'full', options)).toEqual({ decision: 'always', entry: app, scope: 'minimal', asked: true })
    }
    expect(confirm).toHaveBeenCalledTimes(3)
  })

  it.each<[string, Partial<ScreenshotWindow>]>([
    ["the helper's guard", { guard: 'system' }],
    ['its app name', { app: 'Windows Security' }]
  ])('blocks an always allowed password manager whose window is a system one too, by %s', async (_by, system) => {
    const { approve, confirm, verify } = deciding('once')
    const options = alwaysAllow(readOptions(), 'keepassxc.exe', 'minimal')

    for (const level of LEVELS) {
      expect(await approve({ ...plain, process: 'keepassxc.exe', ...system }, level, options)).toEqual({ decision: 'blocked', entry: null })
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(verify).not.toHaveBeenCalled()
  })

  it('takes neither its question nor its scope from the sensitive list', async () => {
    const window = { ...plain, process: '1password.exe', app: '1Password' }
    const { approve, confirm } = deciding('once')

    // A file from when one could be put on the list and "allowed" there: it asks as a password manager and gives no text.
    const listed = readOptions({ ...savedOptions(readOptions()), sensitive: ['signal.exe', '1password.exe'], allowed: ['1password.exe'] })
    expect(await approve(window, 'full', listed)).toEqual({ decision: 'once', entry: '1password.exe', scope: 'minimal', asked: true })
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'password', app: '1password.exe', level: 'full' })

    // Allowed as one: what is added to or removed from the list neither revokes nor widens that.
    const added = changeOptions(alwaysAllow(readOptions(), '1password.exe', 'minimal'), { add: 'notes.exe' })
    confirm.mockClear()
    for (const options of [added, changeOptions(added, { remove: 'notes.exe' })]) {
      expect(await approve(window, 'full', options)).toEqual({ decision: 'once', entry: null, scope: 'minimal' })
    }
    expect(confirm).not.toHaveBeenCalled()
  })

  it('says why nothing came when an allowed password manager was not back in front', async () => {
    const { approve, verify } = deciding('always')
    verify.mockResolvedValue('not-in-front')
    expect(await approve({ ...plain, process: '1password.exe' }, 'full')).toEqual({ decision: 'not-in-front', entry: '1password.exe', code: 'not-in-front' })
  })

  it.each<[string, ScreenshotWindow]>([
    ['its process', { ...plain, process: 'credentialuibroker.exe' }],
    ["the helper's guard", { ...plain, guard: 'system' }],
    ["the helper's guard, with no owner to identify", { ...plain, process: undefined, ownerPid: undefined, app: undefined, guard: 'system' }],
    ['its app name', { ...plain, app: 'Windows-Sicherheit' }],
    ['its process, over a password name', { ...plain, process: 'consent.exe', app: 'KeePass', guard: 'password' }],
    ['its app name, over a password process', { ...plain, process: 'keepass.exe', app: 'Credential Manager' }],
    ["the helper's guard, over a password process", { ...plain, process: 'keepass.exe', guard: 'system' }]
  ])('blocks a Windows sign-in or security window, by %s: no question, no check, no probe', async (_by, window) => {
    const { approve, confirm, probe, verify } = deciding('once')
    for (const level of LEVELS) {
      expect(await approve(window, level)).toEqual({ decision: 'blocked', entry: null })
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(verify).not.toHaveBeenCalled()
    expect(probe).not.toHaveBeenCalled()
  })

  it("takes the stricter class, whether the helper's guard, the process or the app name says it", () => {
    const window = { windowId: 1, width: 1, height: 1, process: 'app.exe', app: 'App' }

    expect(windowGuard(window)).toBeNull()
    expect(windowGuard({ windowId: 1, width: 1, height: 1 })).toBeNull()
    expect(windowGuard({ ...window, guard: 'password' })).toBe('password')
    expect(windowGuard({ ...window, guard: 'password', app: 'Windows Security' })).toBe('system')
    expect(windowGuard({ ...window, guard: 'password', process: 'logonui.exe' })).toBe('system')
    expect(windowGuard({ ...window, guard: 'system', process: 'bitwarden.exe', app: 'Bitwarden' })).toBe('system')
  })

  it.each([...BROWSERS])('never blocks %s for a system name, and still asks about a password manager in it', async process => {
    const { approve, confirm } = deciding()
    const browser = { ...plain, process }
    const options = { ...readOptions(), sensitive: [] }

    expect(await approve({ ...browser, app: 'Windows Security' }, 'full', options)).toEqual({ decision: 'once', entry: null, scope: 'full' })
    expect(confirm).not.toHaveBeenCalled()

    for (const window of [{ app: 'Bitwarden' }, { app: 'KeePass - Windows Security' }, { guard: 'password' as const }]) {
      expect((await approve({ ...browser, ...window }, 'full', options)).decision).toBe('cancelled')
    }

    expect(confirm.mock.calls).toEqual(Array(3).fill([{ kind: 'password', level: 'full' }]))
  })

  it('has the helper judge the window again against its class at the chord, by the same lists', async () => {
    execFile.mockImplementation((_helper, _args, _options, done: (error: Error | null) => void) => done(null))
    for (const [window, expected] of [
      [plain, 'none'],
      [{ ...plain, process: 'chrome.exe', guard: 'password' }, 'password'],
      [{ ...plain, process: 'keepassxc.exe' }, 'password']
    ] as [ScreenshotWindow, string][]) {
      expect(await verifyForeground('monitor.exe', window)).toBe('ok')
      expect(execFile.mock.lastCall!.slice(0, 2)).toEqual([
        'monitor.exe',
        ['--verify', '456', '7', '8', window.process, expected, ...WINDOW_GUARD_ARGS]
      ])
    }
  })

  // What execFile hands back for an exit code, a kill at its timeout, and a helper that would not start.
  it.each([
    ['not in front', { code: 1 }, 'not-in-front'],
    ['protected', { code: 3 }, 'protected'],
    ['its usage error', { code: 2 }, 'verify-failed'],
    ['a crash', { code: 0xe0434352 }, 'verify-failed'],
    ['the timeout', { code: null, killed: true }, 'verify-failed'],
    ['no helper', { code: 'ENOENT' }, 'verify-failed']
  ])('reads the check that ended with %s from its exit code alone', async (_case, error, result) => {
    execFile.mockImplementation((_helper, _args, _options, done: (error: Error | null) => void) => done(Object.assign(new Error('1'), error)))
    expect(await verifyForeground('monitor.exe', plain)).toBe(result)
  })

  it.each(['vault.bitwarden.com/#/vault', 'https://my.1password.com/home', 'keepersecurity.com'])(
    'asks about a password manager only the address names (%s), offers nothing to remember, and keeps it minimal',
    async address => {
      const { approve, confirm, probe } = deciding('once')
      probe.mockResolvedValue(address)
      const window = { ...plain, process: 'chrome.exe', app: 'Google Chrome' }

      expect(await approve(window, 'full')).toEqual({ decision: 'once', entry: null, scope: 'minimal', asked: true })
      expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'password', level: 'full' })
    }
  )

  it('asks nothing for a password manager outside the host, or a system name in it', async () => {
    const { approve, confirm, probe } = deciding()

    for (const address of ['github.com/bitwarden/clients?q=keeper', 'windows-security.example.com']) {
      probe.mockResolvedValue(address)
      expect(await approve({ ...plain, process: 'chrome.exe', app: 'Google Chrome' })).toEqual({ decision: 'once', entry: null, scope: 'full' })
    }

    expect(confirm).not.toHaveBeenCalled()
  })

  it('leaves an ordinary window alone', async () => {
    const { approve, confirm } = deciding()
    expect(await approve(plain)).toEqual({ decision: 'once', entry: null, scope: 'full' })
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('a window whose app blocks screen capture', () => {
  const LEVELS = ['image', 'info', 'full'] as const
  const windows: [string, ScreenshotWindow][] = [
    ['a sensitive app', { ...fixture, app: 'Signal' }],
    ['an ordinary app', { ...fixture, process: 'notes.exe', app: 'Notes' }],
    ['a password manager', { ...fixture, process: 'keepassxc.exe', app: 'KeePassXC' }],
    ['a browser', { ...fixture, process: 'chrome.exe', app: 'Google Chrome' }]
  ]

  function deciding(decision: AppshotDecision = 'once') {
    const confirm = vi.fn().mockResolvedValue(answer(decision, 'level'))
    const verify = vi.fn().mockResolvedValue('ok')
    const probe = vi.fn().mockResolvedValue('web.whatsapp.com')
    const approve = (window: ScreenshotWindow, level: (typeof LEVELS)[number] = 'info', options = readOptions()) =>
      approveAppshot(window, { ...options, level }, confirm, verify, probe)

    return { approve, confirm, probe, verify }
  }

  it.each(windows)('is refused before any question, probe or check: %s', async (_case, window) => {
    const { approve, confirm, probe, verify } = deciding()
    // Always allowed changes nothing: Windows would hand out no picture.
    const allowed = alwaysAllow(allowedAtLevel(readOptions(), 'signal.exe'), 'keepassxc.exe', 'minimal')

    for (const level of LEVELS) {
      for (const options of [readOptions(), allowed]) {
        expect(await approve({ ...window, protected: true }, level, options)).toEqual({ decision: 'protected', entry: null, code: 'protected' })
      }
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(probe).not.toHaveBeenCalled()
    expect(verify).not.toHaveBeenCalled()
  })

  it('stays a system window first, and unidentified without an owner to name', async () => {
    const { approve } = deciding()
    expect(await approve({ ...fixture, guard: 'system', protected: true })).toEqual({ decision: 'blocked', entry: null })
    expect(await approve({ ...fixture, process: undefined, ownerPid: undefined, protected: true })).toEqual({ decision: 'unavailable', entry: null, code: 'unidentified' })
  })

  it.each(['once', 'always'] as const)('is refused when the protection came on while the prompt was up (%s)', async decision => {
    const { approve, confirm, verify } = deciding(decision)
    verify.mockResolvedValue('protected')
    expect(await approve(fixture)).toEqual({ decision: 'protected', entry: 'signal.exe', code: 'protected' })
    expect(confirm).toHaveBeenCalledOnce()
    // Nothing asked: the check still says so.
    expect(await approve({ ...fixture, process: 'notes.exe' })).toEqual({ decision: 'protected', entry: null, code: 'protected' })
  })

  it('blames no window when the check itself gave no answer, asked or not', async () => {
    const { approve, verify } = deciding()
    verify.mockResolvedValue('verify-failed')
    expect(await approve(fixture)).toEqual({ decision: 'unavailable', entry: 'signal.exe', code: 'verify-failed' })
    expect(await approve({ ...fixture, process: 'notes.exe' })).toEqual({ decision: 'unavailable', entry: null, code: 'verify-failed' })
  })
})

describe('sensitive list', () => {
  it('accepts an exe name or a site entry and rejects anything else', () => {
    const options = readOptions()
    for (const [input, stored] of [
      ['Notes.EXE', 'notes.exe'],
      ['Mail.Example.com', 'mail.example.com'],
      ['example.com/inbox', 'example.com/inbox'],
      ['xn--bcher-kva.example', 'xn--bcher-kva.example']
    ]) {
      expect(changeOptions(options, { add: input }).sensitive).toContain(stored)
    }
    for (const input of [
      'https://mail.example.com',
      'mail.example.com/',
      'example.com/a/b',
      'example',
      '192.168.0.1',
      '-bad.example.com',
      'mail.example.com?x=1',
      'mail example.com',
      `${'a'.repeat(250)}.example.com`,
      42
    ]) {
      expect(() => changeOptions(options, { add: input })).toThrow()
    }
    expect(changeOptions(options, { remove: 'web.whatsapp.com' }).sensitive).not.toContain('web.whatsapp.com')
    expect(changeOptions(changeOptions(options, { remove: 'proton.me/mail' }), { reset: true }).sensitive).toContain(
      'proton.me/mail'
    )
  })

  it('adds the default sites once to a list saved before sites existed, and never drops an entry', () => {
    const defaultSites = readOptions().sensitive.filter(item => !item.endsWith('.exe'))
    expect(defaultSites).toEqual(expect.arrayContaining(['web.whatsapp.com', 'discord.com/channels', 'proton.me/mail']))

    const before = { level: 'info', sensitive: ['signal.exe', 'mytool.exe'], allowed: ['mytool.exe'] }
    const migrated = readOptions(before)
    expect(migrated.sensitive).toEqual(['signal.exe', 'mytool.exe', ...defaultSites])
    expect(migrated.allowed).toEqual(['mytool.exe'])

    // Saved with the version, a removed site stays removed.
    const removed = changeOptions(migrated, { remove: 'web.whatsapp.com' })
    const saved = JSON.parse(JSON.stringify(savedOptions(removed)))
    expect(readOptions(saved).sensitive).toEqual(removed.sensitive)
    // An older app's save drops the version: the sites come back rather than going missing.
    expect(readOptions({ ...saved, sensitiveVersion: undefined }).sensitive).toContain('web.whatsapp.com')

    // A full old list keeps every entry and still gains the sites.
    const full = Array.from({ length: 128 }, (_, i) => `app${i}.exe`)
    expect(readOptions({ sensitive: full }).sensitive).toEqual([...full, ...defaultSites])
    expect(readOptions({ ...savedOptions(readOptions({ sensitive: full })) }).sensitive).toHaveLength(128 + defaultSites.length)
  })
})

describe('always allowed password managers', () => {
  const saved = (allowedPasswordManagers: unknown) => readOptions({ ...savedOptions(readOptions()), allowedPasswordManagers })

  it('reads only listed exes back, and asks as before for a file from before the field or one that is damaged', () => {
    expect(readOptions().allowedPasswordManagers).toEqual([])
    expect(readOptions({ level: 'full', sensitive: ['signal.exe'], allowed: ['signal.exe'] }).allowedPasswordManagers).toEqual([])
    for (const invalid of [null, 'keepass.exe', { 0: 'keepass.exe' }, [42], ['keepass.exe', 42]]) {
      expect(saved(invalid).allowedPasswordManagers).toEqual([])
    }
    // Neither an ordinary app, nor a browser, nor a sign-in window can be let in through the file.
    expect(saved(['KeePass.EXE', 'signal.exe', 'chrome.exe', 'consent.exe', 'vault.bitwarden.com', 'keepass.exe']).allowedPasswordManagers).toEqual(['keepass.exe'])
  })

  it('survives a restart, is revoked by ask, and is cleared by a reset', () => {
    const allowed = alwaysAllow(alwaysAllow(readOptions(), 'keepass.exe', 'minimal'), '1password.exe', 'minimal')
    expect(readOptions(JSON.parse(JSON.stringify(savedOptions(allowed))))).toEqual(allowed)

    const revoked = changeOptions(allowed, { ask: 'keepass.exe' })
    expect(revoked).toEqual({ ...allowed, allowedPasswordManagers: ['1password.exe'] })
    expect(changeOptions(allowed, { reset: true }).allowedPasswordManagers).toEqual([])
  })

  it('takes no other change: the settings page can only revoke one', () => {
    const allowed = alwaysAllow(readOptions(), 'keepass.exe', 'minimal')
    for (const change of [{ add: 'keepass.exe' }, { add: 'KeePassXC.EXE' }, { allow: 'keepass.exe' }, { remove: 'keepass.exe' }, { ask: '1password.exe' }, { ask: 'unknown.exe' }, { allow: '1password.exe' }]) {
      expect(() => changeOptions(allowed, change)).toThrow()
    }
  })

  it('drops password managers from the sensitive list of an older file, and keeps everything else on it', () => {
    const before = { ...savedOptions(readOptions()), sensitive: ['signal.exe', 'keepass.exe', 'notes.exe'], allowed: ['keepass.exe', 'notes.exe'] }
    // Being allowed on that list never stopped one asking, so it is not taken over as an allowance either.
    expect(readOptions(before)).toMatchObject({ sensitive: ['signal.exe', 'notes.exe'], allowed: ['notes.exe'], allowedPasswordManagers: [] })
    expect(readOptions({ ...before, sensitive: ['keepass.exe'] }).sensitive).toEqual([])
  })

  it.each(['{ scope: { entry, scope } }', '{ allow }'])('gives none more than the picture and app name through %s', kind => {
    const allowed = alwaysAllow(readOptions(), 'keepass.exe', 'full')
    expect(() => changeOptions(allowed, kind === '{ allow }' ? { allow: 'keepass.exe' } : { scope: { entry: 'keepass.exe', scope: 'full' } })).toThrow()
  })
})

describe('how much an allowed entry gives', () => {
  const LEVELS = ['image', 'info', 'full'] as const
  const signal: ScreenshotWindow = { ...fixture, process: 'signal.exe', app: 'Signal' }
  const browser: ScreenshotWindow = { ...fixture, process: 'chrome.exe', app: 'Google Chrome' }
  const restart = (options: AppshotOptions) => readOptions(JSON.parse(JSON.stringify(savedOptions(options))))

  function deciding(reply: AppshotAnswer = answer('cancel')) {
    const confirm = vi.fn().mockResolvedValue(reply)
    const verify = vi.fn().mockResolvedValue('ok')
    const probe = vi.fn().mockResolvedValue(null)
    const approve = (window: ScreenshotWindow, options: AppshotOptions) => approveAppshot(window, options, confirm, verify, probe)

    return { approve, confirm, probe, verify }
  }

  /** Every site gone but `sites`. */
  const onlySites = (...sites: string[]): AppshotOptions => ({
    ...readOptions(),
    level: 'full',
    sensitive: ['signal.exe', ...sites],
    allowed: [],
    minimal: [],
    info: []
  })

  it.each(LEVELS.flatMap(level => [
    ['a pending app', level, signal, null],
    ['a pending site', level, browser, 'web.whatsapp.com/'],
    ['an unreadable address', level, browser, null]
  ] as const))('asks about %s at %s before it checks or captures anything', async (_case, level, window, url) => {
    const { approve, confirm, probe, verify } = deciding()
    probe.mockResolvedValue(url)

    expect((await approve(window, { ...readOptions(), level })).decision).toBe('cancelled')
    expect(confirm).toHaveBeenCalledOnce()
    expect(verify).not.toHaveBeenCalled()
  })

  it.each([
    ['full', 'minimal', 'minimal'],
    ['full', 'level', 'full'],
    ['info', 'minimal', 'minimal'],
    // The card promised the title and address: raising the level later must not add the window's text.
    ['info', 'level', 'info'],
    // Nothing was offered at Screenshot only, so an "everything" there means nothing: raising the level later must not widen it.
    ['image', 'level', 'minimal']
  ] as const)('at %s an answer of %s gives %s, once and always, for an app, a site and an unknown site', async (level, picked, given) => {
    for (const decision of ['once', 'always'] as const) {
      for (const [window, url] of [[signal, null], [browser, 'web.whatsapp.com/'], [browser, null]] as const) {
        const { approve, confirm, probe } = deciding(answer(decision, picked))
        probe.mockResolvedValue(url)
        expect(await approve(window, { ...readOptions(), level })).toMatchObject({ decision, scope: given })
        expect(confirm.mock.calls[0]![0].choice).toBe(level !== 'image')
      }
    }
  })

  it.each([['minimal', 'full', 'minimal'], ['level', 'full', 'full'], ['level', 'info', 'info']] as const)('remembers an always of %s at %s as %s across a restart and a raised level, and asks no more', async (picked, level, scope) => {
    for (const [window, url, entry] of [[signal, null, 'signal.exe'], [browser, 'web.whatsapp.com/', 'web.whatsapp.com']] as const) {
      const { approve, confirm, probe, verify } = deciding(answer('always', picked))
      probe.mockResolvedValue(url)
      const options: AppshotOptions = { ...readOptions(), level }
      const approval = await approve(window, options)
      expect(approval).toEqual({ decision: 'always', entry, scope, asked: true })

      const next = restart(changeOptions(restart(alwaysAllow(options, entry, scope)), { level: 'full' }))
      expect(next).toMatchObject({ level: 'full', allowed: [entry], minimal: scope === 'minimal' ? [entry] : [], info: scope === 'info' ? [entry] : [] })

      confirm.mockClear()
      verify.mockClear()
      expect(await approve(window, next)).toEqual({ decision: 'once', entry: null, scope })
      expect(confirm).not.toHaveBeenCalled()
      // Not asked, still checked.
      expect(verify).toHaveBeenCalledOnce()
    }
  })

  it.each([
    ['minimal', 'full', 'minimal'],
    ['full', 'minimal', 'minimal'],
    ['minimal', 'info', 'minimal'],
    ['info', 'minimal', 'minimal'],
    ['info', 'full', 'info'],
    ['full', 'info', 'info'],
    ['minimal', 'minimal', 'minimal'],
    ['full', 'full', 'full']
  ] as const)('takes the narrower of a browser allowed at %s and a site allowed at %s: %s', async (exe, site, given) => {
    const { approve, confirm, probe } = deciding()
    const listed = changeOptions(onlySites('web.whatsapp.com', 'mail.google.com'), { add: 'chrome.exe' })
    const options = alwaysAllow(alwaysAllow(listed, 'chrome.exe', exe), 'web.whatsapp.com', site)
    probe.mockResolvedValue('web.whatsapp.com/')

    expect(await approve(browser, options)).toEqual({ decision: 'once', entry: null, scope: given })
    expect(confirm).not.toHaveBeenCalled()
  })

  it.each(['minimal', 'info'] as const)('looks for a site allowed at %s even when no site asks any more', async cap => {
    const { approve, confirm, probe } = deciding()
    const options = alwaysAllow(allowedAtLevel(onlySites('web.whatsapp.com', 'mail.google.com'), 'mail.google.com'), 'web.whatsapp.com', cap)
    // The helper would tell main only that the window is allowed, never which site it is on.
    expect(grabPolicy(options).pending.filter(item => !item.endsWith('.exe'))).toEqual(['web.whatsapp.com'])

    for (const [url, scope] of [
      ['web.whatsapp.com/', cap],
      ['https://WEB.whatsapp.com/%E0%A4%A', cap],
      ['mail.google.com/mail/u/0', 'full'],
      ['example.com/news', 'full'],
      // It may be the one: no question, and nothing more than that one gives.
      [null, cap],
      ['example.com/%E0%A4%A', cap]
    ] as const) {
      probe.mockClear().mockResolvedValue(url)
      expect(await approve(browser, options), String(url)).toEqual({ decision: 'once', entry: null, scope })
      expect(probe).toHaveBeenCalledExactlyOnceWith(browser)
    }
    expect(confirm).not.toHaveBeenCalled()
  })

  it('gives an address it cannot read the narrowest scope of the sites it may be', async () => {
    const { approve, confirm, probe } = deciding()
    const options = alwaysAllow(alwaysAllow(onlySites('web.whatsapp.com', 'mail.google.com'), 'mail.google.com', 'info'), 'web.whatsapp.com', 'minimal')

    for (const [url, scope] of [[null, 'minimal'], ['mail.google.com/', 'info'], ['web.whatsapp.com/', 'minimal']] as const) {
      probe.mockResolvedValue(url)
      expect(await approve(browser, options), String(url)).toEqual({ decision: 'once', entry: null, scope })
    }
    expect(confirm).not.toHaveBeenCalled()
  })

  it('names in the question no more than a stored info scope leaves, and remembers only that', async () => {
    const { approve, confirm, probe } = deciding(answer('always', 'level'))
    const listed = changeOptions(onlySites('web.whatsapp.com', 'mail.google.com'), { add: 'chrome.exe' })
    probe.mockResolvedValue('web.whatsapp.com/')

    for (const [options, app] of [
      [alwaysAllow(listed, 'chrome.exe', 'info'), 'web.whatsapp.com'],
      [alwaysAllow(listed, 'web.whatsapp.com', 'info'), 'chrome.exe']
    ] as const) {
      expect(await approve(browser, options)).toEqual({ decision: 'always', entry: app, scope: 'info', asked: true })
      expect(confirm).toHaveBeenLastCalledWith({ kind: 'sensitive', app, level: 'info', choice: true })
      await approve(browser, { ...options, level: 'image' })
      expect(confirm).toHaveBeenLastCalledWith({ kind: 'sensitive', app, level: 'image', choice: false })
    }
  })

  it.each([
    ['minimal', { level: 'full', choice: false }],
    ['info', { level: 'info', choice: true }],
    // No limit: the question and the answer are the level's.
    ['full', { level: 'full', choice: true }]
  ] as const)('still asks about an unreadable address while another site asks, and gives no more than a site allowed at %s', async (cap, offered) => {
    const options = alwaysAllow(onlySites('web.whatsapp.com', 'mail.google.com'), 'web.whatsapp.com', cap)

    for (const decision of ['once', 'always'] as const) {
      for (const url of [null, 'example.com/%E0%A4%A']) {
        // "Everything", sent even where the card did not offer it.
        const { approve, confirm, probe, verify } = deciding(answer(decision, 'level'))
        probe.mockResolvedValue(url)

        expect(await approve(browser, options)).toEqual({ decision, entry: null, scope: cap, asked: true })
        expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'unknown-site', app: 'Google Chrome', ...offered })
        expect(confirm).toHaveBeenCalledBefore(verify)
      }
    }
  })

  it.each(['minimal', 'info'] as const)('asks about the site an undecodable path is on, without the limit of another site allowed at %s', async cap => {
    const { approve, confirm, probe } = deciding(answer('always', 'level'))
    probe.mockResolvedValue('mail.google.com/%E0%A4%A')
    const options = alwaysAllow(onlySites('web.whatsapp.com', 'mail.google.com'), 'web.whatsapp.com', cap)

    expect(await approve(browser, options)).toEqual({ decision: 'always', entry: 'mail.google.com', scope: 'full', asked: true })
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'sensitive', app: 'mail.google.com', level: 'full', choice: true })
  })

  it.each([
    ['the browser, on a site allowed at minimal', 'web.whatsapp.com/', { kind: 'sensitive', app: 'chrome.exe' }, []],
    ['the browser, while its site may be one allowed at minimal', null, { kind: 'sensitive', app: 'chrome.exe' }, []],
    ['a site, in a browser allowed at minimal', 'mail.google.com/', { kind: 'sensitive', app: 'mail.google.com' }, ['chrome.exe']],
    ['an unknown site, in a browser allowed at minimal', null, { kind: 'unknown-site', app: 'Google Chrome' }, ['chrome.exe']]
  ] as const)('offers no choice where a stored minimal decides already: %s', async (_case, url, prompt, minimalExes) => {
    // An "everything" sent anyway widens nothing.
    const { approve, confirm, probe } = deciding(answer('always', 'level'))
    probe.mockResolvedValue(url)
    const listed = changeOptions(onlySites('web.whatsapp.com', 'mail.google.com'), { add: 'chrome.exe' })
    const options = minimalExes.length > 0
      ? alwaysAllow(listed, 'chrome.exe', 'minimal')
      : alwaysAllow(allowedAtLevel(listed, 'mail.google.com'), 'web.whatsapp.com', 'minimal')

    expect(await approve(browser, options)).toMatchObject({ decision: 'always', scope: 'minimal' })
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ ...prompt, level: 'full', choice: false })
  })

  it('reads a file from before the choice as it was: its allowed entries give everything the level says', async () => {
    const { minimal: _minimal, info: _info, ...before } = savedOptions({ ...allowedAtLevel(readOptions(), 'signal.exe'), level: 'full' })
    const options = readOptions(before)
    expect(options).toMatchObject({ allowed: ['signal.exe'], minimal: [], info: [] })
    // One from before the info scope, too.
    expect(readOptions({ ...before, minimal: ['signal.exe'] })).toMatchObject({ allowed: ['signal.exe'], minimal: ['signal.exe'], info: [] })

    const { approve, confirm } = deciding()
    expect(await approve(signal, options)).toEqual({ decision: 'once', entry: null, scope: 'full' })
    expect(confirm).not.toHaveBeenCalled()
  })

  it.each([[null], ['signal.exe'], [{ 0: 'signal.exe' }], [[42]], [['signal.exe', 42]], [['../signal']], [Array(300).fill('signal.exe')]])(
    'asks about everything again when the scopes in the file are damaged (%j)',
    damaged => {
      const saved = savedOptions(alwaysAllow(alwaysAllow(readOptions(), 'signal.exe', 'minimal'), 'slack.exe', 'info'))
      for (const scopes of [{ minimal: damaged }, { info: damaged }]) {
        expect(readOptions({ ...saved, ...scopes })).toMatchObject({ allowed: [], minimal: [], info: [] })
      }
    }
  )

  it('keeps no scope for an entry that is not allowed, and the narrower of two', () => {
    const saved = { ...savedOptions(allowedAtLevel(readOptions(), 'signal.exe')), minimal: ['Signal.EXE', 'slack.exe', 'unlisted.exe', 'signal.exe'] }
    expect(readOptions(saved)).toMatchObject({ allowed: ['signal.exe'], minimal: ['signal.exe'], info: [] })
    expect(readOptions({ ...saved, info: saved.minimal })).toMatchObject({ allowed: ['signal.exe'], minimal: ['signal.exe'], info: [] })
    expect(readOptions({ ...saved, minimal: [], info: saved.minimal })).toMatchObject({ allowed: ['signal.exe'], minimal: [], info: ['signal.exe'] })
  })

  it('allows from Settings with the picture and app name, and changes that only for an allowed entry', () => {
    const allowed = changeOptions(readOptions(), { allow: 'signal.exe' })
    expect(allowed).toMatchObject({ allowed: ['signal.exe'], minimal: ['signal.exe'] })

    // `info` survives a raised level, and `full` never gives more than the level does.
    for (const level of LEVELS) {
      const info = changeOptions({ ...allowed, level }, { scope: { entry: 'Signal.exe', scope: 'info' } })
      expect(info).toMatchObject({ allowed: ['signal.exe'], minimal: [], info: ['signal.exe'] })
    }
    const wide = changeOptions(changeOptions(allowed, { scope: { entry: 'signal.exe', scope: 'info' } }), { scope: { entry: 'Signal.exe', scope: 'full' } })
    expect(wide).toMatchObject({ allowed: ['signal.exe'], minimal: [], info: [] })
    expect(changeOptions(wide, { scope: { entry: 'signal.exe', scope: 'minimal' } })).toEqual(allowed)

    for (const scope of [
      { entry: 'slack.exe', scope: 'full' },
      { entry: 'slack.exe', scope: 'info' },
      { entry: 'slack.exe', scope: 'minimal' },
      { entry: 'signal.exe', scope: 'level' },
      { entry: 'signal.exe', scope: 'image' },
      { entry: 'signal.exe' },
      { scope: 'info' },
      'info',
      null
    ]) {
      expect(() => changeOptions(allowed, { scope }), JSON.stringify(scope)).toThrow()
    }
  })

  it.each([{ ask: 'signal.exe' }, { remove: 'signal.exe' }, { reset: true }])('forgets the scope with the allowance: %j', change => {
    for (const scope of ['minimal', 'info'] as const) {
      const next = changeOptions(alwaysAllow(readOptions(), 'signal.exe', scope), change)
      expect(next).toMatchObject({ allowed: [], minimal: [], info: [] })
      // Allowed again, nothing of it is left over.
      if (!('remove' in change)) {expect(alwaysAllow(next, 'signal.exe', 'full')).toMatchObject({ minimal: [], info: [] })}
    }
  })
})
