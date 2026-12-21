import type * as ChildProcess from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { approveAppshot, BROWSERS, changeOptions, grabPolicy, isPlainAddress, matchSite, readOptions, savedOptions, verifyForeground, windowGuard } from './appshot-policy'
import { WINDOW_GUARD_ARGS } from './command-screenshot-text'
import type { ScreenshotWindow } from './command-screenshot-types'

const execFile = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({ ...(await importOriginal<typeof ChildProcess>()), execFile }))

const target = { windowId: 456, pid: 7, ownerPid: 8, process: 'signal.exe', x: 0, y: 0, width: 900, height: 600 }
const fixture = { ...target, bounds: { x: 0, y: 0, width: 900, height: 600 } }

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
      .mockResolvedValueOnce('cancel')
      .mockResolvedValueOnce('always')
      .mockResolvedValueOnce('once')
    const verify = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const approve = async () => (await approveAppshot(fixture, options, confirm, verify)).decision
    expect(await approve()).toBe('cancelled')
    expect(verify).not.toHaveBeenCalled()
    // Allowed, but the target was not back in front: nothing is captured, and the reason is specific.
    expect(await approve()).toBe('not-in-front')
    expect(verify).toHaveBeenCalledWith(fixture)
    expect(await approve()).toBe('once')
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(confirm).toHaveBeenCalledWith({ kind: 'sensitive', app: 'signal.exe', level })
  }
)

it('keeps the generic unavailable when nothing was asked and the target is not in front', async () => {
  const confirm = vi.fn()
  const verify = vi.fn().mockResolvedValue(false)
  expect(await approveAppshot({ ...fixture, process: 'notepad.exe' }, readOptions(), confirm, verify)).toEqual({
    decision: 'unavailable',
    entry: null
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(await approveAppshot(fixture, readOptions(), confirm.mockResolvedValue('once'), verify)).toEqual({
    decision: 'not-in-front',
    entry: 'signal.exe'
  })
})

it('fails closed without a resolved owner; exceptions are per executable, removable and resettable', async () => {
  const confirm = vi.fn().mockResolvedValue('cancel')
  const verify = vi.fn().mockResolvedValue(true)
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
    const options = changeOptions(readOptions(), { allow: 'web.whatsapp.com' })
    const { pending, browsers } = grabPolicy(changeOptions(options, { allow: 'slack.exe' }))

    expect(pending).toContain('signal.exe')
    expect(pending).toContain('mail.google.com')
    expect(pending).not.toContain('web.whatsapp.com')
    expect(pending).not.toContain('slack.exe')
    expect(browsers).toEqual([...BROWSERS])
    // The helper splits on these.
    expect([...pending, ...browsers].some(entry => /[\t|\n]/.test(entry))).toBe(false)
  })
})

describe('sensitive sites', () => {
  const browser = { ...fixture, process: 'chrome.exe' }

  it('asks by the matched site, never with the URL, and keys allow by the site', async () => {
    const url = 'https://web.whatsapp.com/?chat=secret-thread'
    const probe = vi.fn().mockResolvedValue(url)
    const confirm = vi.fn().mockResolvedValue('always')
    const verify = vi.fn().mockResolvedValue(true)
    const options = readOptions()

    expect(await approveAppshot(browser, options, confirm, verify, probe)).toEqual({
      decision: 'always',
      entry: 'web.whatsapp.com'
    })
    expect(probe).toHaveBeenCalledExactlyOnceWith(browser)
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'sensitive', app: 'web.whatsapp.com', level: 'info' })
    expect(JSON.stringify(confirm.mock.calls)).not.toContain('secret-thread')

    // Always allow for the site stops the question for it, and only for it.
    const allowed = changeOptions(options, { allow: 'web.whatsapp.com' })
    confirm.mockClear()
    expect((await approveAppshot(browser, allowed, confirm, verify, probe)).decision).toBe('once')
    expect(confirm).not.toHaveBeenCalled()
    probe.mockResolvedValueOnce('mail.google.com/mail/u/0/')
    confirm.mockResolvedValueOnce('cancel')
    expect(await approveAppshot(browser, allowed, confirm, verify, probe)).toEqual({
      decision: 'cancelled',
      entry: 'mail.google.com'
    })
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'sensitive', app: 'mail.google.com', level: 'info' })
  })

  it('asks by the process when a readable address is on no sensitive site', async () => {
    const verify = vi.fn().mockResolvedValue(true)
    const confirm = vi.fn().mockResolvedValue('cancel')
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
    expect(confirm.mock.calls).toEqual(Array(2).fill([{ kind: 'sensitive', app: 'chrome.exe', level: 'info' }]))
  })

  it('probes only a known browser, and only while a site still asks', async () => {
    const verify = vi.fn().mockResolvedValue(true)
    const confirm = vi.fn().mockResolvedValue('once')
    const probe = vi.fn().mockResolvedValue('web.whatsapp.com')
    const options = readOptions()

    for (const process of ['notepad.exe', 'signal.exe', 'code.exe']) {
      await approveAppshot({ ...fixture, process }, options, confirm, verify, probe)
    }
    expect(probe).not.toHaveBeenCalled()
    // Signal asks by its process, as before.
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'sensitive', app: 'signal.exe', level: 'info' })
    confirm.mockClear()

    const sites = options.sensitive.filter(item => !item.endsWith('.exe'))
    const allAllowed = sites.reduce((next, site) => changeOptions(next, { allow: site }), options)
    expect(await approveAppshot(browser, allAllowed, confirm, verify, probe)).toEqual({ decision: 'once', entry: null })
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
  const inFront = () => vi.fn().mockResolvedValue(true)

  // readSiteUrl gives null for no address bar, an empty one, a timeout and a failed helper (command-screenshot-text.test.ts).
  it.each((['image', 'info', 'full'] as const).flatMap(level => [null, ...sampleRows('site-plain').filter(([kind]) => kind === 'unsure').map(([, url]) => url)]
    .map(url => [level, url] as const)))('asks before a %s capture when the address is %j; cancel ends it', async (level, url) => {
    const confirm = vi.fn().mockResolvedValue('cancel')
    const verify = inFront()

    expect(await approveAppshot(browser, { ...readOptions(), level }, confirm, verify, async () => url)).toEqual({
      decision: 'cancelled',
      entry: null
    })
    // The browser's name only: never the address.
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'unknown-site', app: 'Microsoft Edge', level })
    expect(verify).not.toHaveBeenCalled()
  })

  it('asks by the site when an unusual spelling still resolves to a sensitive one', async () => {
    const confirm = vi.fn().mockResolvedValue('cancel')
    await approveAppshot(browser, readOptions(), confirm, inFront(), async () => 'discord.com/%61pp')
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'sensitive', app: 'discord.com/app', level: 'info' })
  })

  it.each(['chrome://newtab', 'edge://settings', 'about:blank', 'file:///C:/notes.html', 'example.com/news', 'müller.de/%C3%BCber'])(
    'does not ask for the readable %s',
    async url => {
      const confirm = vi.fn()
      expect(await approveAppshot(browser, readOptions(), confirm, inFront(), async () => url)).toEqual({
        decision: 'once',
        entry: null
      })
      expect(confirm).not.toHaveBeenCalled()
    }
  )

  it('asks once, about the site, whether the browser itself still asks or is always allowed', async () => {
    const marked = changeOptions(readOptions(), { add: 'msedge.exe' })
    for (const options of [marked, changeOptions(marked, { allow: 'msedge.exe' })]) {
      const confirm = vi.fn().mockResolvedValue('once')
      expect(await approveAppshot(browser, options, confirm, inFront(), async () => null)).toEqual({
        decision: 'once',
        entry: null
      })
      expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'unknown-site' }))
    }
  })

  it('hands back no entry to remember, even for "always" or a browser that left the front', async () => {
    const confirm = vi.fn().mockResolvedValue('always')
    const verify = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const approve = () => approveAppshot(browser, readOptions(), confirm, verify, async () => null)

    expect((await approve()).entry).toBeNull()
    expect(await approve()).toEqual({ decision: 'not-in-front', entry: null })
  })

  it('names a browser without a display name by its file name', async () => {
    const confirm = vi.fn().mockResolvedValue('cancel')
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

  function deciding(answer = 'cancel') {
    const confirm = vi.fn().mockResolvedValue(answer)
    const verify = vi.fn().mockResolvedValue(true)
    const probe = vi.fn().mockResolvedValue('web.whatsapp.com')
    const approve = (window: ScreenshotWindow, level: (typeof LEVELS)[number] = 'info', options = readOptions()) =>
      approveAppshot(window, { ...options, level }, confirm, verify, probe)

    return { approve, confirm, probe, verify }
  }

  const passwordManagers: [string, ScreenshotWindow][] = [
    ['its process', { ...plain, process: 'keepassxc.exe' }],
    ["the helper's guard, for a vault in a browser tab", { ...plain, process: 'chrome.exe', app: 'Google Chrome', guard: 'password' }],
    ['its app name', { ...plain, process: 'pm.exe', app: 'Proton Pass' }]
  ]

  it.each(LEVELS.flatMap(level => passwordManagers.map(([by, window]) => [level, by, window] as const)))(
    'asks about a password manager before a %s capture, by %s, and before any probe',
    async (level, _by, window) => {
      const { approve, confirm, probe, verify } = deciding()
      expect(await approve(window, level)).toEqual({ decision: 'cancelled', entry: null })
      // The kind alone: no app name, which for a web vault would be the browser's.
      expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'password', level })
      expect(probe).not.toHaveBeenCalled()
      expect(verify).not.toHaveBeenCalled()
    }
  )

  it('never remembers an answer about a password manager, not even one put on the list and allowed', async () => {
    const window = { ...plain, process: '1password.exe', app: '1Password' }
    const { approve, confirm, verify } = deciding('always')
    const allowed = changeOptions(changeOptions(readOptions(), { add: '1password.exe' }), { allow: '1password.exe' })

    expect((await approve(window, 'full', allowed)).entry).toBeNull()
    verify.mockResolvedValue(false)
    expect(await approve(window, 'full', allowed)).toEqual({ decision: 'not-in-front', entry: null })
    expect(confirm.mock.calls).toEqual(Array(2).fill([{ kind: 'password', level: 'full' }]))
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

    expect(await approve({ ...browser, app: 'Windows Security' }, 'full', options)).toEqual({ decision: 'once', entry: null })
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
      expect(await verifyForeground('monitor.exe', window)).toBe(true)
      expect(execFile.mock.lastCall!.slice(0, 2)).toEqual([
        'monitor.exe',
        ['--verify', '456', '7', '8', window.process, expected, ...WINDOW_GUARD_ARGS]
      ])
    }
    execFile.mockImplementation((_helper, _args, _options, done: (error: Error | null) => void) => done(new Error('1')))
    expect(await verifyForeground('monitor.exe', plain)).toBe(false)
  })

  it.each(['vault.bitwarden.com/#/vault', 'https://my.1password.com/home', 'keepersecurity.com'])(
    'asks about a password manager only the address names (%s), and takes only its picture',
    async address => {
      const { approve, confirm, probe } = deciding('once')
      probe.mockResolvedValue(address)
      const window = { ...plain, process: 'chrome.exe', app: 'Google Chrome' }

      expect(await approve(window, 'full')).toEqual({ decision: 'once', entry: null, pictureOnly: true })
      expect(confirm).toHaveBeenCalledExactlyOnceWith({ kind: 'password', level: 'full' })
    }
  )

  it('asks nothing for a password manager outside the host, or a system name in it', async () => {
    const { approve, confirm, probe } = deciding()

    for (const address of ['github.com/bitwarden/clients?q=keeper', 'windows-security.example.com']) {
      probe.mockResolvedValue(address)
      expect(await approve({ ...plain, process: 'chrome.exe', app: 'Google Chrome' })).toEqual({ decision: 'once', entry: null })
    }

    expect(confirm).not.toHaveBeenCalled()
  })

  it('leaves an ordinary window alone', async () => {
    const { approve, confirm } = deciding()
    expect(await approve(plain)).toEqual({ decision: 'once', entry: null })
    expect(confirm).not.toHaveBeenCalled()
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
