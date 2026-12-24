import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { DisplayMediaRequestHandlerHandlerRequest, Streams } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { GrabMessage } from './appshot-grab'
import type { AppshotOverlayDeps, AppshotOverlayWindowOptions } from './appshot-overlay'
import type { GrabPolicy } from './appshot-policy'
import type { CommandScreenshotCapture, CommandScreenshotStatus, StillCode } from './command-screenshot-monitor'
import type * as TextModule from './command-screenshot-text'
import type { WindowTextResult } from './command-screenshot-text'
import type { AppshotAnswer, AppshotPick } from './command-screenshot-types'

const electron = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  window: null as unknown,
  onCapture: null as null | ((capture: CommandScreenshotCapture) => void),
  onStatus: null as null | ((status: CommandScreenshotStatus) => void),
  onGrab: null as null | ((grab: GrabMessage) => void),
  onStill: null as null | ((code: StillCode) => void),
  still: vi.fn<(hwnd: number, pid: number) => boolean>(),
  monitorOptions: null as null | { grabDir?: string },
  policies: [] as [number, GrabPolicy & { chord: string; hermesPid: number }][],
  getSources: vi.fn(),
  extractWindowText: vi.fn<(options: { windowId: number }) => Promise<WindowTextResult>>(),
  readSiteUrl: vi.fn<(options: { target: { windowId: number } }) => Promise<string | null>>(),
  raise: vi.fn<(hwnd: number, pid: number) => Promise<string>>(),
  fire: vi.fn<() => boolean>(() => true),
  view: {
    mainFrame: {},
    session: { setDisplayMediaRequestHandler: vi.fn() },
    loadURL: vi.fn(),
    executeJavaScript: vi.fn(),
    isDestroyed: () => false,
    close: vi.fn()
  }
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => electron.userData,
    getAppPath: () => '/app',
    on: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn()
  },
  BrowserWindow: {
    fromWebContents: () => electron.window,
    getFocusedWindow: () => electron.window,
    getAllWindows: () => []
  },
  desktopCapturer: { getSources: electron.getSources },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => electron.handlers.set(channel, handler),
    on: (channel: string, listener: (...args: unknown[]) => unknown) => electron.listeners.set(channel, listener),
    removeHandler: (channel: string) => electron.handlers.delete(channel),
    removeListener: (channel: string) => electron.listeners.delete(channel)
  },
  shell: {},
  systemPreferences: { getMediaAccessStatus: () => 'denied' },
  WebContentsView: class {
    webContents = electron.view
  }
}))

// The native helper process is the boundary; the test plays its output lines and reads its input lines.
vi.mock('./command-screenshot-monitor', () => ({
  resolveCommandScreenshotMonitorPath: () => 'monitor.exe',
  CommandScreenshotMonitor: class {
    constructor(options: { grabDir?: string }) {
      electron.monitorOptions = options
    }
    start(onCapture: (capture: CommandScreenshotCapture) => void, onStatus: (status: CommandScreenshotStatus) => void) {
      electron.onCapture = onCapture
      electron.onStatus = onStatus
    }
    stop() {}
    fire() {
      return electron.fire()
    }
    raise(hwnd: number, pid: number) {
      return electron.raise(hwnd, pid)
    }
    onGrab(listener: (grab: GrabMessage) => void) {
      electron.onGrab = listener

      return () => undefined
    }
    onStill(listener: (code: StillCode) => void) {
      electron.onStill = listener
    }
    still(hwnd: number, pid: number) {
      return electron.still(hwnd, pid)
    }
    policy(gen: number, policy: GrabPolicy & { chord: string; hermesPid: number }) {
      electron.policies.push([gen, policy])

      return true
    }
  }
}))

// The per-gesture text helper is a process boundary too; the test decides when it answers.
vi.mock('./command-screenshot-text', async importOriginal => ({
  ...(await importOriginal<typeof TextModule>()),
  extractWindowText: electron.extractWindowText,
  readSiteUrl: electron.readSiteUrl
}))

import { installCommandScreenshot } from './command-screenshot'

const rendererUrl = 'http://127.0.0.1:5173/index.html'
const png = new Uint8Array([137, 80, 78, 71])
const log = vi.fn<(line: string) => void>()
let cleanup: (() => void) | undefined
let configDir = ''
const verify = vi.fn().mockResolvedValue('ok')
/** What the consent window resolves: `minimal` unless the person picked everything. */
const answered = (decision: AppshotAnswer['decision'], scope: AppshotPick = 'minimal'): AppshotAnswer => ({ decision, scope })
const confirm = vi.fn().mockResolvedValue(answered('cancel'))
const identity = { process: 'notepad.exe', ownerPid: 8, bounds: { x: 0, y: 0, width: 800, height: 600 } }

// A real PNG signature: what the early grab's checks need before the (injected) decoder.
const GRAB_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82])
// The decoder sees only the helper's PNGs: anything starting with the signature decodes.
const decodeImage = vi.fn((bytes: Uint8Array) => (bytes[1] === 0x50 && bytes.length > 8 ? { width: 800, height: 600 } : null))
const TIMING_LINE = /^\[screenshot\] appshot timing:( (detect|main|policy|image|text|overlay|painted|slot|landed)=(\d+|-)){9}$/

// The capture overlay's window, screen and image seams; Windows animation effects are off unless a test turns them on.
function overlayFake({ animations = false } = {}) {
  const windows: ReturnType<typeof overlayWindow>[] = []
  const displayChange: (() => void)[] = []
  // What every page call answers; a test may hold or fail it.
  let page: () => Promise<unknown> = async () => undefined
  const overlayWindow = (options: AppshotOverlayWindowOptions) => {
    let destroyed = false
    // A 64-bit HWND buffer, one per window: 0x2001, 0x2002, ...
    const handle = Buffer.alloc(8)
    handle.writeUInt32LE(0x2001 + windows.length)

    return {
      options,
      isDestroyed: () => destroyed,
      destroy: vi.fn(() => {
        destroyed = true
      }),
      showInactive: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setIgnoreMouseEvents: vi.fn(),
      getNativeWindowHandle: () => handle,
      loadURL: vi.fn(async (_url: string) => undefined),
      webContents: { executeJavaScript: vi.fn((_code: string): Promise<unknown> => page()), setWindowOpenHandler: vi.fn(), on: vi.fn() }
    }
  }

  const deps: AppshotOverlayDeps = {
    createWindow: options => {
      const win = overlayWindow(options)
      windows.push(win)

      return win
    },
    screen: {
      getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
      screenToDipRect: rect => ({ ...rect }),
      onChange: listener => {
        displayChange.push(listener)

        return () => undefined
      }
    },
    animationsEnabled: () => animations,
    encodeImage: () => 'data:image/jpeg;base64,AA==',
    now: () => Date.now(),
    log
  }

  const scripts = () => windows.flatMap(win => win.webContents.executeJavaScript.mock.calls.map(([code]) => code.split('(')[0]))

  return { deps, windows, scripts, answer: (next: () => Promise<unknown>) => (page = next), displayChanged: () => displayChange.forEach(listener => listener()) }
}

/** Electron's globalShortcut: `taken` are other apps'. A test presses a key combination as Windows would report it. */
function shortcutsFake() {
  const held = new Map<string, () => void>()
  const taken = new Set<string>()
  let suspended = false

  return {
    held,
    taken,
    isSuspended: () => suspended,
    press: (accelerator: string) => suspended || held.get(accelerator)?.(),
    isRegistered: (accelerator: string) => held.has(accelerator),
    register: vi.fn((accelerator: string, callback: () => void) => {
      if (suspended || taken.has(accelerator)) {return false}
      held.set(accelerator, callback)

      return true
    }),
    unregister: vi.fn((accelerator: string) => void held.delete(accelerator)),
    setSuspended: (value: boolean) => {
      suspended = value
    }
  }
}

let shortcuts = shortcutsFake()
const quickEntryShortcut = vi.fn<() => string | null>(() => null)

function installOnWindows(
  saved: object = { enabled: true, chord: 'alt' },
  platformName: NodeJS.Platform = 'win32',
  overlay: AppshotOverlayDeps = overlayFake().deps,
  { before }: { before?: (dir: string) => void } = {}
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hermes-screenshot-'))
  writeFileSync(path.join(dir, 'screenshot.json'), JSON.stringify(saved))
  before?.(dir)
  electron.userData = dir
  configDir = dir
  const dispose = installCommandScreenshot({
    rendererUrl,
    log,
    globalShortcut: shortcuts,
    quickEntryShortcut,
    platform: platformName,
    verify,
    confirm,
    overlay,
    decodeImage
  })
  cleanup = () => {
    dispose()
    rmSync(dir, { recursive: true, force: true })
  }

  return dispose
}

afterEach(() => {
  cleanup?.()
  cleanup = undefined
  electron.onCapture = null
  electron.onStatus = null
  electron.onGrab = null
  electron.onStill = null
  electron.policies = []
  electron.window = null
  shortcuts = shortcutsFake()
  electron.extractWindowText.mockReset()
  electron.readSiteUrl.mockReset()
  electron.raise.mockReset()
  vi.clearAllMocks()
})

// A Hermes window: Windows lets it come to the front, or keeps it behind.
function hermesWindow(sender: EventEmitter & { id: number }, focusable = true) {
  let focused = false
  const closed = new EventEmitter()

  return {
    webContents: Object.assign(sender, { getZoomFactor: () => 1 }),
    getBounds: () => ({ x: 1000, y: 100, width: 880, height: 900 }),
    getContentBounds: () => ({ x: 1000, y: 100, width: 880, height: 900 }),
    once: (name: string, listener: () => void) => closed.once(name, listener),
    removeListener: (name: string, listener: () => void) => closed.removeListener(name, listener),
    close: () => closed.emit('closed'),
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(() => {
      focused = focusable
    }),
    isFocused: () => focused,
    flashFrame: vi.fn(),
    // A 64-bit HWND buffer: 0x1234, little-endian.
    getNativeWindowHandle: () => Buffer.from([0x34, 0x12, 0, 0, 0, 0, 0, 0])
  }
}

// A trusted renderer window subscribed for gestures.
function subscribe(id = 7, focusable = true) {
  const sender = Object.assign(new EventEmitter(), { id, mainFrame: { url: rendererUrl }, send: vi.fn() })
  const event = { sender, senderFrame: sender.mainFrame }
  const win = hermesWindow(sender, focusable)
  electron.window = win
  electron.listeners.get('hermes:screenshot:subscribe')!(event, true)

  return { event, sender, win }
}

// The resident helper came up: main sends it the policy.
function ready() {
  electron.onStatus!({ type: 'ready' })
}

const grabDir = () => path.join(configDir, 'hermes-appshot', String(process.pid))
let grabCount = 0

// A file the helper wrote into main's grab directory: its name.
function writeGrab(bytes: Uint8Array = GRAB_PNG) {
  grabCount += 1
  const name = `${grabCount.toString(16).padStart(32, '0')}.png`
  writeFileSync(path.join(grabDir(), name), bytes)

  return name
}

const grabFiles = () => readdirSync(grabDir()).filter(name => name.endsWith('.png'))

// The chord's capture line as the helper sends it with its gate's answer (the current policy by default).
function chord(
  sender: { send: ReturnType<typeof vi.fn> },
  {
    name = identity.process,
    gate = 'allowed',
    seq,
    gen,
    key = 'alt',
    pid = process.pid + 1,
    ...extra
  }: Pick<CommandScreenshotCapture, 'app' | 'guard' | 'protected' | 'gate'> & {
    name?: string
    seq: number
    gen?: number
    key?: 'alt' | 'ctrl' | 'custom'
    pid?: number
  }
): string {
  const now = process.hrtime.bigint()
  electron.onCapture!({
    type: 'capture',
    windowId: 42,
    width: 800,
    height: 600,
    chord: key,
    pid,
    ...identity,
    process: name,
    ...extra,
    gate,
    gen: gen ?? electron.policies.at(-1)![0],
    seq,
    inputNs: Number(now - 40_000_000n),
    lineNs: Number(now - 5_000_000n)
  })

  return sender.send.mock.calls.at(-1)?.[1]
}

const timingLines = () => log.mock.calls.map(([line]) => line).filter(line => line.startsWith('[screenshot] appshot timing:'))
// What else main logged: the timing lines are checked on their own.
const otherLines = () => log.mock.calls.map(([line]) => line).filter(line => !line.startsWith('[screenshot] appshot timing:'))

// The selected-window frame grab resolves with the PNG, as in the end-to-end test above.
function primeImageCapture() {
  electron.getSources.mockResolvedValue([{ id: 'window:42:0' }])
  electron.view.executeJavaScript.mockImplementation(async () => {
    const grant = electron.view.session.setDisplayMediaRequestHandler.mock.calls.at(-1)![0]
    grant(
      { frame: electron.view.mainFrame, userGesture: true, videoRequested: true, audioRequested: false },
      () => undefined
    )

    return png
  })
}

function gesture(
  sender: { send: ReturnType<typeof vi.fn> },
  name = identity.process,
  extra: Pick<CommandScreenshotCapture, 'app' | 'guard' | 'protected'> = {}
): string {
  electron.onCapture!({ type: 'capture', windowId: 42, width: 800, height: 600, chord: 'alt', pid: process.pid + 1, ...identity, process: name, ...extra })
  const requestId = sender.send.mock.calls.at(-1)?.[1]
  expect(typeof requestId).toBe('string')

  return requestId
}

const invoke = (name: string, event: unknown, ...values: unknown[]) =>
  electron.handlers.get(`hermes:screenshot:${name}`)!(event, ...values)

const notepad: WindowTextResult = {
  status: 'ok',
  context: { app: 'Notepad', process: 'notepad.exe', title: 'notes.txt - Notepad' },
  text: 'meeting notes',
  truncated: false,
  partial: false,
  source: 'text-pattern'
}

describe('Windows screenshot gesture', () => {
  it.each(['image', 'info', 'full'])('reads nothing before consent, on cancellation or after a target change (%s)', async level => {
    installOnWindows({ enabled: true, level })
    const { event, sender } = subscribe()
    const choice = Promise.withResolvers<AppshotAnswer>()
    confirm.mockReturnValueOnce(choice.promise).mockResolvedValueOnce(answered('always'))
    const request = invoke('capture', event, gesture(sender, 'signal.exe'))
    expect(confirm).toHaveBeenCalledOnce()
    expect(electron.getSources).not.toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()
    choice.resolve(answered('cancel'))
    expect(await request).toEqual({ ok: false, reason: 'cancelled' })
    // Allowed, but Signal was not back in front in time: nothing, with a reason naming the app.
    verify.mockResolvedValueOnce('not-in-front')
    expect(await invoke('capture', event, gesture(sender, 'signal.exe'))).toEqual({ ok: false, reason: 'not-in-front', app: 'signal.exe' })
    verify.mockResolvedValueOnce('not-in-front')
    expect(await invoke('capture', event, gesture(sender, 'notepad.exe'))).toEqual({ ok: false, reason: 'unavailable', code: 'not-in-front' })
    expect(electron.getSources).not.toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()
    expect(await invoke('settings:get', event)).toMatchObject({ appshots: { allowed: [] } })
  })

  it('only persists a verified always decision and never grants another app', async () => {
    installOnWindows()
    primeImageCapture()
    const { event, sender } = subscribe()
    confirm.mockResolvedValueOnce(answered('always'))
    for (const name of ['signal.exe', 'signal.exe']) {
      expect(await invoke('capture', event, gesture(sender, name))).toEqual({ ok: true, png, app: 'signal' })
    }
    expect(confirm).toHaveBeenCalledOnce()
    expect(await invoke('capture', event, gesture(sender, 'teams.exe'))).toMatchObject({ reason: 'cancelled' })
    expect(electron.getSources).toHaveBeenCalledTimes(2)
  })
  it.each(['image', 'info', 'full'])(
    'asks for a sensitive site in a browser by the site alone and remembers it on always (%s)',
    async level => {
      const url = 'https://web.whatsapp.com/?thread=secret-thread'
      installOnWindows({ enabled: true, chord: 'alt', level, sensitive: ['signal.exe'] })
      primeImageCapture()
      electron.extractWindowText.mockResolvedValue({ status: 'unavailable', reason: 'timeout' })
      electron.readSiteUrl.mockResolvedValue(url)
      const { event, sender } = subscribe()
      confirm.mockResolvedValueOnce(answered('always', 'level'))

      // A text read started at info and full: the result says one is coming.
      const plain = level === 'image' ? { ok: true, png } : { ok: true, png, text: true, ...(level === 'info' ? { infoOnly: true } : {}) }
      // Screenshot only offered no choice, so the site is allowed for the picture and the app's name.
      const captured = level === 'image' ? { ...plain, app: 'chrome' } : plain
      expect(await invoke('capture', event, gesture(sender, 'chrome.exe'))).toEqual(captured)
      expect(electron.readSiteUrl).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ target: expect.objectContaining({ windowId: 42, process: 'chrome.exe' }) })
      )
      expect(confirm).toHaveBeenCalledExactlyOnceWith(rendererUrl, '', expect.objectContaining({ windowId: 42, bounds: identity.bounds }), { kind: 'sensitive', app: 'web.whatsapp.com', level, choice: level !== 'image' }, expect.anything())
      const saved = readFileSync(path.join(configDir, 'screenshot.json'), 'utf8')
      // The list saved before sites existed gained them once; the site, not the browser, is allowed.
      expect(JSON.parse(saved)).toMatchObject({ sensitiveVersion: 2, allowed: ['web.whatsapp.com'], minimal: level === 'image' ? ['web.whatsapp.com'] : [], info: level === 'info' ? ['web.whatsapp.com'] : [] })
      expect(JSON.parse(saved).sensitive).toEqual(expect.arrayContaining(['signal.exe', 'web.whatsapp.com']))

      expect(await invoke('capture', event, gesture(sender, 'chrome.exe'))).toEqual(captured)
      expect(confirm).toHaveBeenCalledOnce()
      // Nothing else asks for a plain app, and nothing probes it.
      expect(await invoke('capture', event, gesture(sender, 'notepad.exe'))).toEqual(plain)
      expect(electron.readSiteUrl).toHaveBeenCalledTimes(2)

      const status = await invoke('settings:get', event)
      for (const leak of [saved, JSON.stringify(status), JSON.stringify(confirm.mock.calls), log.mock.calls.flat().join('\n')]) {
        expect(leak).not.toContain('secret-thread')
        expect(leak).not.toContain(url)
      }
    }
  )

  it.each(['image', 'info', 'full'])(
    'takes no picture and no text of a browser whose site is unknown before the person agrees (%s)',
    async level => {
      installOnWindows({ enabled: true, level })
      primeImageCapture()
      electron.extractWindowText.mockResolvedValue({ status: 'unavailable', reason: 'timeout' })
      electron.readSiteUrl.mockResolvedValue(null)
      const { event, sender } = subscribe()
      const settings = readFileSync(path.join(configDir, 'screenshot.json'), 'utf8')

      expect(await invoke('capture', event, gesture(sender, 'msedge.exe'))).toEqual({ ok: false, reason: 'cancelled' })
      expect(confirm).toHaveBeenCalledExactlyOnceWith(rendererUrl, '', expect.objectContaining({ windowId: 42 }), { kind: 'unknown-site', app: 'msedge', level, choice: level !== 'image' }, expect.anything())
      expect(electron.getSources).not.toHaveBeenCalled()
      expect(electron.extractWindowText).not.toHaveBeenCalled()

      // Allowed, but the browser was not back in front: the notice still names it.
      confirm.mockResolvedValueOnce(answered('once'))
      verify.mockResolvedValueOnce('not-in-front')
      expect(await invoke('capture', event, gesture(sender, 'msedge.exe'))).toEqual({ ok: false, reason: 'not-in-front', app: 'msedge' })
      expect(electron.getSources).not.toHaveBeenCalled()

      // Even a stray "always" captures this once and remembers nothing: the next one asks again.
      confirm.mockResolvedValueOnce(answered('always'))
      expect(await invoke('capture', event, gesture(sender, 'msedge.exe'))).toMatchObject({ ok: true })
      expect(readFileSync(path.join(configDir, 'screenshot.json'), 'utf8')).toBe(settings)
      expect(await invoke('capture', event, gesture(sender, 'msedge.exe'))).toEqual({ ok: false, reason: 'cancelled' })
      expect(electron.getSources).toHaveBeenCalledOnce()
    }
  )

  // The vault's tab title only the helper sees; its host only the probe; the native app main knows by its process.
  const VAULTS = [
    ['by its title', 'chrome.exe', { app: 'Google Chrome', guard: 'password' }, null],
    ['by its host', 'chrome.exe', { app: 'Google Chrome' }, 'vault.bitwarden.com/#/vault'],
    ['by its app name', 'pm.exe', { app: 'Proton Pass' }, null],
    ['by its process', 'keepassxc.exe', { app: 'KeePassXC' }, null]
  ] as const

  // What a password manager gives beside its picture: the app's name, and no title, address, link, text or notice.
  const minimalRead = (app: string, name: string) => ({
    ok: true,
    context: { app, process: name, title: '' },
    text: '',
    truncated: false,
    redactions: 0,
    infoOnly: true
  })

  const savedSettings = () => JSON.parse(readFileSync(path.join(configDir, 'screenshot.json'), 'utf8'))

  it.each((['image', 'info', 'full'] as const).flatMap(level => VAULTS.map(vault => [level, ...vault] as const)))(
    'takes the picture and the app name of a password manager, and only once allowed (%s, %s)',
    async (level, _by, name, window, url) => {
      installOnWindows({ enabled: true, level })
      primeImageCapture()
      // What the text helper would hand over if anything asked it: it must never get the chance.
      electron.extractWindowText.mockResolvedValue({ ...notepad, context: { app: window.app, process: name, title: 'My bank - vault' } } as WindowTextResult)
      electron.readSiteUrl.mockResolvedValue(url)
      const { event, sender } = subscribe()
      const choice = Promise.withResolvers<AppshotAnswer>()
      confirm.mockReturnValueOnce(choice.promise)
      const settings = readFileSync(path.join(configDir, 'screenshot.json'), 'utf8')

      const requestId = gesture(sender, name, window)
      const captured = invoke('capture', event, requestId)
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce())
      expect(confirm.mock.calls[0]![3]).toEqual({ kind: 'password', level, ...(name === 'keepassxc.exe' ? { app: name } : {}) })
      expect(electron.getSources).not.toHaveBeenCalled()

      choice.resolve(answered('once'))
      // The chip names the app; nothing is being read, so it does not say so.
      expect(await captured).toEqual({ ok: true, png, app: window.app })
      expect(await invoke('text', event, requestId)).toEqual(level === 'image' ? { ok: false, reason: 'disabled' } : minimalRead(window.app, name))
      expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })

      // Cancel takes nothing, and nothing was remembered: the next one asked again.
      electron.getSources.mockClear()
      const cancelled = gesture(sender, name, window)
      expect(await invoke('capture', event, cancelled)).toEqual({ ok: false, reason: 'cancelled' })
      expect(await invoke('text', event, cancelled)).toEqual({ ok: false, reason: 'disabled' })
      expect(confirm).toHaveBeenCalledTimes(2)
      expect(electron.getSources).not.toHaveBeenCalled()
      expect(electron.extractWindowText).not.toHaveBeenCalled()
      expect(readFileSync(path.join(configDir, 'screenshot.json'), 'utf8')).toBe(settings)
    }
  )

  it.each(['image', 'info', 'full'] as const)('always allows a password manager by its exe, and still takes no text (%s)', async level => {
    installOnWindows({ enabled: true, level })
    primeImageCapture()
    electron.extractWindowText.mockResolvedValue(notepad)
    const { event, sender } = subscribe()
    const take = async () => {
      const requestId = gesture(sender, 'keepassxc.exe', { app: 'KeePassXC', guard: 'password' })
      return [await invoke('capture', event, requestId), await invoke('text', event, requestId)]
    }
    const expected = [
      { ok: true, png, app: 'KeePassXC' },
      level === 'image' ? { ok: false, reason: 'disabled' } : minimalRead('KeePassXC', 'keepassxc.exe')
    ]

    confirm.mockResolvedValueOnce(answered('always'))
    expect(await take()).toEqual(expected)
    // Remembered apart from the sensitive list, on disk and in what Settings shows.
    expect(savedSettings()).toMatchObject({ allowedPasswordManagers: ['keepassxc.exe'], allowed: [] })
    expect(savedSettings().sensitive).not.toContain('keepassxc.exe')
    expect(await invoke('settings:get', event)).toMatchObject({ appshots: { allowedPasswordManagers: ['keepassxc.exe'] } })

    verify.mockClear()
    expect(await take()).toEqual(expected)
    expect(confirm).toHaveBeenCalledOnce()
    // No question, but still the same window in front.
    expect(verify).toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()

    // Revoked in Settings, it asks again.
    await invoke('settings:options', event, { ask: 'keepassxc.exe' })
    expect(await take()).toEqual([{ ok: false, reason: 'cancelled' }, { ok: false, reason: 'disabled' }])
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('remembers no "always" for a password manager only its name gives away', async () => {
    installOnWindows({ enabled: true, level: 'full' })
    primeImageCapture()
    const { event, sender } = subscribe()
    const settings = savedSettings()
    confirm.mockResolvedValueOnce(answered('always'))

    expect(await invoke('capture', event, gesture(sender, 'chrome.exe', { app: 'Google Chrome', guard: 'password' }))).toMatchObject({ ok: true })
    expect(savedSettings()).toEqual(settings)
    expect(await invoke('capture', event, gesture(sender, 'chrome.exe', { app: 'Google Chrome', guard: 'password' }))).toEqual({ ok: false, reason: 'cancelled' })
  })

  it('redacts the app name of a password manager, and falls back to its file name', async () => {
    installOnWindows({ enabled: true, level: 'info', allowedPasswordManagers: ['keepassxc.exe'] })
    primeImageCapture()
    const { event, sender } = subscribe()

    for (const [window, app, redactions] of [
      [{ app: 'KeePassXC ghp_0123456789abcdefghijklmnopqrstuvwxyzAB' }, 'KeePassXC «redacted:github-token»', 1],
      [{}, 'keepassxc', 0]
    ] as const) {
      const requestId = gesture(sender, 'keepassxc.exe', window)
      expect(await invoke('capture', event, requestId)).toEqual({ ok: true, png, app })
      expect(await invoke('text', event, requestId)).toEqual({ ...minimalRead(app, 'keepassxc.exe'), redactions })
    }
    expect(confirm).not.toHaveBeenCalled()
  })

  // Each question that offers the choice: what asks, and the address the probe reads.
  const CHOICES = [
    ['an app', 'signal.exe', { app: 'Signal' }, null, 'signal.exe'],
    ['a site', 'chrome.exe', { app: 'Google Chrome' }, 'web.whatsapp.com/', 'web.whatsapp.com'],
    ['a site it cannot tell', 'chrome.exe', { app: 'Google Chrome' }, null, null]
  ] as const

  it.each((['info', 'full'] as const).flatMap(level => CHOICES.map(choice => [level, ...choice] as const)))(
    'takes at %s what the person picked for %s: the picture and app name, or everything',
    async (level, _case, name, window, url) => {
      installOnWindows({ enabled: true, level })
      primeImageCapture()
      electron.readSiteUrl.mockResolvedValue(url)
      const { event, sender } = subscribe()

      confirm.mockResolvedValueOnce(answered('once', 'minimal'))
      const small = gesture(sender, name, window)
      expect(await invoke('capture', event, small)).toEqual({ ok: true, png, app: window.app })
      expect(await invoke('text', event, small)).toEqual(minimalRead(window.app, name))
      expect(electron.extractWindowText).not.toHaveBeenCalled()

      const read = { ...notepad, context: { app: window.app, process: name, title: 'Anna' }, text: 'see you at 8' } as WindowTextResult
      electron.extractWindowText.mockResolvedValue(read)
      confirm.mockResolvedValueOnce(answered('once', 'level'))
      const everything = gesture(sender, name, window)
      expect(await invoke('capture', event, everything)).toEqual({ ok: true, png, app: window.app, text: true, ...(level === 'info' ? { infoOnly: true } : {}) })
      expect(electron.extractWindowText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ windowId: 42, level }))
      expect(await invoke('text', event, everything)).toMatchObject({ ok: true, context: { title: 'Anna' }, text: level === 'full' ? 'see you at 8' : '' })
      // Allow once remembers neither.
      expect(savedSettings().allowed ?? []).toEqual([])
    }
  )

  it.each(CHOICES.slice(0, 2).flatMap(choice => (['minimal', 'level'] as const).map(scope => [scope, ...choice] as const)))(
    'remembers an always with its %s scope for %s across a restart',
    async (scope, _case, name, window, url, entry) => {
      installOnWindows({ enabled: true, level: 'full' })
      primeImageCapture()
      electron.readSiteUrl.mockResolvedValue(url)
      electron.extractWindowText.mockResolvedValue(notepad)
      const first = subscribe()
      confirm.mockResolvedValueOnce(answered('always', scope))
      expect(await invoke('capture', first.event, gesture(first.sender, name, window))).toMatchObject({ ok: true })
      const saved = savedSettings()
      expect(saved).toMatchObject({ allowed: [entry], minimal: scope === 'minimal' ? [entry] : [] })

      cleanup?.()
      electron.extractWindowText.mockClear()
      installOnWindows(saved)
      const { event, sender } = subscribe()
      const requestId = gesture(sender, name, window)
      expect(await invoke('capture', event, requestId)).toEqual({ ok: true, png, app: window.app, ...(scope === 'level' ? { text: true } : {}) })
      expect(confirm).toHaveBeenCalledOnce()
      expect(electron.extractWindowText).toHaveBeenCalledTimes(scope === 'level' ? 1 : 0)

      if (scope === 'minimal') {
        expect(await invoke('text', event, requestId)).toEqual(minimalRead(window.app, name))
      }
    }
  )

  it.each(CHOICES.slice(0, 2))('gives no window text for everything always allowed at info, for %s, once the level is raised', async (_case, name, window, url, entry) => {
    installOnWindows({ enabled: true, level: 'info' })
    primeImageCapture()
    electron.readSiteUrl.mockResolvedValue(url)
    electron.extractWindowText.mockResolvedValue({ ...notepad, context: { app: window.app, process: name, title: 'Anna' }, text: 'see you at 8' } as WindowTextResult)
    const { event, sender } = subscribe()
    confirm.mockResolvedValueOnce(answered('always', 'level'))
    expect(await invoke('capture', event, gesture(sender, name, window))).toMatchObject({ ok: true, text: true })
    expect(savedSettings()).toMatchObject({ allowed: [entry], minimal: [], info: [entry] })

    await invoke('settings:options', event, { level: 'full' })
    electron.extractWindowText.mockClear()
    const requestId = gesture(sender, name, window)
    expect(await invoke('capture', event, requestId)).toEqual({ ok: true, png, app: window.app, text: true, infoOnly: true })
    expect(electron.extractWindowText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ level: 'info' }))
    // Even a helper that sent more: only the title goes out.
    expect(await invoke('text', event, requestId)).toMatchObject({ ok: true, context: { title: 'Anna' }, text: '', infoOnly: true })
    expect(confirm).toHaveBeenCalledOnce()

    // Widened in Settings, it gives the text.
    await invoke('settings:options', event, { scope: { entry, scope: 'full' } })
    const wide = gesture(sender, name, window)
    await invoke('capture', event, wide)
    expect(await invoke('text', event, wide)).toMatchObject({ ok: true, text: 'see you at 8' })
  })

  it('gives a browser it cannot read only its name while a site is allowed for no more than that', async () => {
    installOnWindows({ enabled: true, level: 'full', sensitiveVersion: 2, sensitive: ['web.whatsapp.com'], allowed: ['web.whatsapp.com'], minimal: ['web.whatsapp.com'] })
    primeImageCapture()
    electron.readSiteUrl.mockResolvedValue(null)
    const { event, sender } = subscribe()
    const requestId = gesture(sender, 'chrome.exe', { app: 'Google Chrome' })

    expect(await invoke('capture', event, requestId)).toEqual({ ok: true, png, app: 'Google Chrome' })
    expect(await invoke('text', event, requestId)).toEqual(minimalRead('Google Chrome', 'chrome.exe'))
    expect(electron.extractWindowText).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it.each([
    ['by its process', 'credentialuibroker.exe', {}],
    ["by the helper's guard", 'explorer.exe', { guard: 'system' }],
    // An allowance for a password manager never reaches a window that is a system one too.
    ["by the helper's guard, over an always allowed password manager", 'keepassxc.exe', { app: 'KeePassXC', guard: 'system' }]
  ] as const)('never captures a Windows sign-in or security window (%s), and says so', async (_by, name, window) => {
    installOnWindows({ enabled: true, level: 'full', allowedPasswordManagers: ['keepassxc.exe'] })
    primeImageCapture()
    const { event, sender } = subscribe()

    expect(await invoke('capture', event, gesture(sender, name, window))).toEqual({ ok: false, reason: 'blocked' })
    expect(confirm).not.toHaveBeenCalled()
    expect(verify).not.toHaveBeenCalled()
    expect(electron.getSources).not.toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()
  })

  it('captures only the gesture window, without rendering a thumbnail of any window', async () => {
    const selected = { id: 'window:42:0' }
    const replies: (Streams | null)[] = []
    electron.getSources.mockResolvedValue([{ id: 'window:420:0' }, selected])
    electron.view.executeJavaScript.mockImplementation(async () => {
      const grant = electron.view.session.setDisplayMediaRequestHandler.mock.calls[0][0]
      const request = {
        frame: electron.view.mainFrame,
        userGesture: true,
        videoRequested: true,
        audioRequested: false
      } as DisplayMediaRequestHandlerHandlerRequest
      grant(request, (streams: Streams | null) => replies.push(streams))

      return png
    })
    installOnWindows()

    const sender = Object.assign(new EventEmitter(), { id: 7, mainFrame: { url: rendererUrl }, send: vi.fn() })
    const event = { sender, senderFrame: sender.mainFrame }
    electron.window = hermesWindow(sender)
    electron.listeners.get('hermes:screenshot:subscribe')!(event, true)

    const gesture = { type: 'capture', windowId: 42, width: 3440, height: 1440, chord: 'alt', ...identity } as const
    electron.onCapture!({ ...gesture, pid: process.pid })
    electron.onCapture!(gesture)
    electron.onCapture!({ ...gesture, pid: process.pid + 1, chord: 'ctrl' })
    expect(sender.send).not.toHaveBeenCalled()

    electron.onCapture!({ ...gesture, pid: process.pid + 1 })
    expect(sender.send).toHaveBeenCalledExactlyOnceWith('hermes:screenshot:request', expect.any(String), { destination: 'auto', after: 'forward' })
    const requestId = sender.send.mock.calls[0][1]

    expect(await electron.handlers.get('hermes:screenshot:capture')!(event, requestId)).toEqual({ ok: true, png })
    expect(electron.getSources).toHaveBeenCalledExactlyOnceWith({
      types: ['window'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false
    })
    expect(replies).toEqual([{ video: selected }])
    expect(electron.view.close).toHaveBeenCalledOnce()
  })
})

describe('Windows screenshot window text', () => {
  it('spawns no text helper while window text is off', async () => {
    primeImageCapture()
    installOnWindows()
    const { event, sender } = subscribe()

    expect(await invoke('settings:get', event)).toMatchObject({ appshots: { level: 'image' } })
    const requestId = gesture(sender)

    expect(electron.extractWindowText).not.toHaveBeenCalled()
    expect(await invoke('capture', event, requestId)).toEqual({ ok: true, png })
    expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })
  })

  it('reads the gesture window beside the image, which never waits for the text', async () => {
    primeImageCapture()
    electron.extractWindowText.mockReturnValue(new Promise(() => undefined))
    installOnWindows({ enabled: true, chord: 'alt', includeText: true })
    const { event, sender } = subscribe()
    const requestId = gesture(sender)

    expect(await invoke('capture', event, requestId)).toEqual({ ok: true, png, text: true, infoOnly: true })
    expect(electron.extractWindowText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ windowId: 42, level: 'info' }))
    expect(electron.extractWindowText.mock.calls[0]![0]).toMatchObject({
      helperPath: expect.stringMatching(/command-screenshot-text\.exe$/)
    })
  })

  it('names the app on the image result for the chip alone, redacted, and a password manager once allowed', async () => {
    primeImageCapture()
    electron.extractWindowText.mockReturnValue(new Promise(() => undefined))
    installOnWindows()
    const { event, sender } = subscribe()
    const take = (app: string) => {
      electron.onCapture!({ type: 'capture', windowId: 42, width: 800, height: 600, chord: 'alt', pid: process.pid + 1, ...identity, app })
      return invoke('capture', event, sender.send.mock.calls.at(-1)![1])
    }

    expect(await take('Notepad')).toEqual({ ok: true, png, app: 'Notepad' })
    // The text path's rule for an app name: a credential is redacted.
    expect(await take('Notes ghp_0123456789abcdefghijklmnopqrstuvwxyzAB')).toEqual({
      ok: true,
      png,
      app: 'Notes «redacted:github-token»'
    })
    for (const consented of ['1Password', 'Bitwarden']) {
      confirm.mockResolvedValueOnce(answered('once'))
      expect(await take(consented)).toEqual({ ok: true, png, app: consented })
    }
    // Any other denied name stays withheld, as on the text path: nobody was asked about this window.
    electron.onCapture!({ type: 'capture', windowId: 42, width: 800, height: 600, chord: 'alt', pid: process.pid + 1, ...identity, process: 'chrome.exe', app: 'Windows Security' })
    electron.readSiteUrl.mockResolvedValue('example.com')
    expect(await invoke('capture', event, sender.send.mock.calls.at(-1)![1])).toEqual({ ok: true, png })
    // Without a name from the helper (macOS, an unidentified owner), none.
    expect(await invoke('capture', event, gesture(sender))).toEqual({ ok: true, png })
  })

  it('says a text read is coming only when main started one for this gesture', async () => {
    primeImageCapture()
    electron.extractWindowText.mockReturnValue(new Promise(() => undefined))
    installOnWindows()
    const { event, sender } = subscribe()

    expect(await invoke('capture', event, gesture(sender))).toEqual({ ok: true, png })
    expect(electron.extractWindowText).not.toHaveBeenCalled()

    await invoke('settings:options', event, { level: 'full' })
    expect(await invoke('capture', event, gesture(sender))).toEqual({ ok: true, png, text: true })
    expect(electron.extractWindowText).toHaveBeenCalledOnce()
  })

  it("hands the text once, to the gesture's own window only, and logs a skip without the text", async () => {
    primeImageCapture()
    electron.extractWindowText.mockResolvedValueOnce(notepad)
    installOnWindows({ enabled: true, chord: 'alt', level: 'full' })
    const { event, sender } = subscribe(7)
    const requestId = gesture(sender)
    await invoke('capture', event, requestId)
    const other = subscribe(8)

    // Another trusted window can neither read nor burn it.
    expect(await invoke('text', other.event, requestId)).toEqual({ ok: false, reason: 'disabled' })
    expect(await invoke('text', event, requestId)).toEqual({
      ok: true,
      context: { app: 'Notepad', process: 'notepad.exe', title: 'notes.txt - Notepad' },
      text: 'meeting notes',
      truncated: false,
      redactions: 0
    })
    expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })
    expect(await invoke('text', event, 42)).toEqual({ ok: false, reason: 'disabled' })

    electron.extractWindowText.mockResolvedValueOnce({
      status: 'denied',
      by: 'process',
      process: 'keepassxc.exe',
      app: 'KeePassXC'
    })
    await invoke('capture', other.event, gesture(other.sender))
    const denied = other.sender.send.mock.calls.at(-1)![1]
    expect(await invoke('text', other.event, denied)).toEqual({ ok: false, reason: 'denied', app: 'KeePassXC' })
    expect(otherLines()).toEqual([expect.stringContaining('privacy list')])
    expect(log.mock.calls.flat().join('\n')).not.toContain('meeting notes')

    // A name match (a sign-in page in a browser) blames no app, and the log names only the list.
    electron.extractWindowText.mockResolvedValueOnce({
      status: 'denied',
      by: 'name',
      process: 'chrome.exe',
      app: 'Google Chrome'
    })
    await invoke('capture', other.event, gesture(other.sender))
    const page = other.sender.send.mock.calls.at(-1)![1]
    expect(await invoke('text', other.event, page)).toEqual({ ok: false, reason: 'denied-name' })
    expect(otherLines().at(-1)).toBe('[screenshot] window text skipped: privacy list (name)')
  })

  it('hands the renderer a redacted read and never logs the secret', async () => {
    const secret = 'ghp_' + 'abcdef1234567890ABCDEF1234567890abcdef'
    primeImageCapture()
    electron.extractWindowText.mockResolvedValueOnce({
      ...notepad,
      context: { app: 'Helium', process: 'helium.exe', title: `${secret} - Helium`, url: 'example.com/r?token=abc123#t' },
      text: `export GITHUB_TOKEN=${secret}`
    })
    installOnWindows({ enabled: true, chord: 'alt', level: 'full' })
    const { event, sender } = subscribe()
    const requestId = gesture(sender)
    await invoke('capture', event, requestId)

    const result = await invoke('text', event, requestId)

    expect(result).toEqual({
      ok: true,
      context: {
        app: 'Helium',
        process: 'helium.exe',
        title: '«redacted:github-token» - Helium',
        url: 'example.com/r?token=«redacted:query:token»'
      },
      text: 'export GITHUB_TOKEN=«redacted:github-token»',
      truncated: false,
      redactions: 3
    })
    expect(JSON.stringify(result)).not.toContain('abc123')
    expect(log.mock.calls.flat().join('\n')).not.toContain(secret)
  })

  describe('with a page address behind a shortened bar', () => {
    const page = 'https://discord.com/channels/123/456?jump=secret-jump'
    const discord = {
      ...notepad,
      context: { app: 'Helium', process: 'helium.exe', title: 'general - Discord', url: 'discord.com' },
      page,
      links: [{ name: 'Doc', url: 'https://example.com/a' }]
    } as WindowTextResult
    const appOnly = { ok: true, context: { app: 'Helium', process: 'helium.exe', title: '' }, text: '', truncated: false, redactions: 0 }

    const take = async (saved: object, meanwhile?: (event: unknown) => Promise<unknown>) => {
      primeImageCapture()
      electron.readSiteUrl.mockResolvedValue('discord.com')
      electron.extractWindowText.mockResolvedValue(discord)
      installOnWindows({ enabled: true, sensitiveVersion: 2, sensitive: ['discord.com/channels'], ...saved })
      const { event, sender } = subscribe()
      const requestId = gesture(sender, 'helium.exe', { app: 'Helium' })
      const captured = await invoke('capture', event, requestId)
      expect(captured).toMatchObject({ ok: true })
      await meanwhile?.(event)
      const result = await invoke('text', event, requestId)
      expect(log.mock.calls.flat().join('\n')).not.toMatch(/discord|secret-jump/)
      expect(JSON.stringify([captured, result])).not.toContain('secret-jump')

      return result
    }

    it.each([
      // Text was promised, so the person hears that it is missing; at "info" there was none to miss. The model is
      // told of none either way (`infoOnly`): it was withheld, not unavailable.
      ['still asks', 'full', {}, { ...appOnly, infoOnly: true, notice: 'unavailable' }],
      ['still asks', 'info', {}, { ...appOnly, infoOnly: true }],
      ['gives the app name', 'full', { allowed: ['discord.com/channels'], minimal: ['discord.com/channels'] }, { ...appOnly, infoOnly: true, notice: 'unavailable' }]
    ])('holds a sensitive site only the page shows to the app name: it %s (%s)', async (_case, level, saved, expected) => {
      expect(await take({ level, ...saved })).toEqual(expected)
      expect(confirm).not.toHaveBeenCalled()
    })

    it('gives title and address, and says the text is missing, for one allowed that far', async () => {
      expect(await take({ level: 'full', allowed: ['discord.com/channels'], info: ['discord.com/channels'] })).toEqual({
        ...appOnly,
        context: { app: 'Helium', process: 'helium.exe', title: 'general - Discord', url: 'https://discord.com/channels/123/456' },
        infoOnly: true,
        notice: 'unavailable'
      })
    })

    it('gives everything for one allowed that far, with the address of the page', async () => {
      expect(await take({ level: 'full', allowed: ['discord.com/channels'] })).toMatchObject({
        context: { title: 'general - Discord', url: 'https://discord.com/channels/123/456' },
        links: [{ name: 'Doc', url: 'https://example.com/a' }],
        text: 'meeting notes'
      })
    })

    it('still drops the read when a setting changed before it was handed over', async () => {
      expect(await take({ level: 'full' }, event => invoke('settings:options', event, { remove: 'discord.com/channels' }) as Promise<unknown>)).toEqual({
        ok: false,
        reason: 'settings-changed'
      })
    })

    it('keeps an answered "everything" for a site the bar showed', async () => {
      primeImageCapture()
      electron.readSiteUrl.mockResolvedValue('discord.com/channels/123')
      electron.extractWindowText.mockResolvedValue({ ...discord, context: { app: 'Helium', process: 'helium.exe', title: 'general', url: 'discord.com/channels/123' } } as WindowTextResult)
      installOnWindows({ enabled: true, level: 'full' })
      const { event, sender } = subscribe()
      confirm.mockResolvedValueOnce(answered('once', 'level'))
      const requestId = gesture(sender, 'helium.exe', { app: 'Helium' })
      await invoke('capture', event, requestId)

      expect(await invoke('text', event, requestId)).toMatchObject({ context: { url: 'discord.com/channels/123' }, text: 'meeting notes' })
    })
  })

  it('drops text nobody fetched after its TTL, without waiting for another gesture', async () => {
    primeImageCapture()
    electron.extractWindowText.mockResolvedValue(notepad)
    installOnWindows({ enabled: true, chord: 'alt', includeText: true })
    const { event, sender } = subscribe()
    // Only timers: the job must leave on its own timer, not on a clock check at the next read.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      const requestId = gesture(sender)
      await invoke('capture', event, requestId)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops pending text when window text or the shortcut is turned off', async () => {
    primeImageCapture()
    let answer!: (result: WindowTextResult) => void
    electron.extractWindowText.mockImplementation(() => new Promise(resolve => (answer = resolve)))
    installOnWindows({ enabled: true, chord: 'alt', level: 'full' })
    const { event, sender } = subscribe()

    let requestId = gesture(sender)
    await invoke('capture', event, requestId)
    const reading = invoke('text', event, requestId)
    expect(await invoke('settings:options', event, { level: 'image' })).toMatchObject({ appshots: { level: 'image' } })
    answer(notepad)
    // Read already in flight when the setting went off: nothing is handed over.
    expect(await reading).toEqual({ ok: false, reason: 'settings-changed' })

    await invoke('settings:options', event, { level: 'full' })
    requestId = gesture(sender)
    await invoke('capture', event, requestId)
    await invoke('settings:set', event, false)
    answer(notepad)
    // Nor one nobody had fetched yet, which says the same, once.
    expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'settings-changed' })
    expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })
  })

  it.each([
    ['info', { text: true, infoOnly: true }],
    ['full', { text: true }],
    ['image', {}]
  ] as const)('says with the picture whether the read is to carry window text at all (%s)', async (level, reading) => {
    primeImageCapture()
    electron.extractWindowText.mockResolvedValue(notepad)
    installOnWindows({ enabled: true, chord: 'alt', level })
    const { event, sender } = subscribe()
    expect(await invoke('capture', event, gesture(sender))).toEqual({ ok: true, png, ...reading })
  })

  it('persists the choice and validates it', async () => {
    installOnWindows()
    const { event } = subscribe()

    expect(await invoke('settings:options', event, { level: 'full' })).toMatchObject({
      enabled: true,
      state: 'disabled',
      chord: 'alt',
      appshots: { level: 'full' }
    })
    expect(JSON.parse(readFileSync(path.join(configDir, 'screenshot.json'), 'utf8'))).toMatchObject({
      enabled: true,
      chord: 'alt',
      level: 'full'
    })
    await expect(invoke('settings:options', event, 'yes')).rejects.toThrow()
    cleanup?.()

    installOnWindows({ enabled: true, chord: 'ctrl', includeText: 'yes' })
    expect(await invoke('settings:get', subscribe().event)).toMatchObject({ chord: 'ctrl', appshots: { level: 'image' } })
  })

  it('stays out of the macOS status and settings', async () => {
    installOnWindows({ enabled: false, includeText: true }, 'darwin')
    const { event } = subscribe()

    expect(await invoke('settings:get', event)).toEqual({ enabled: false, state: 'disabled' })
    await expect(invoke('settings:options', event, { level: 'full' })).rejects.toThrow()
  })
})

describe('Windows appshot presentation', () => {
  // A subscribed Hermes window that Windows lets come to the front, or keeps behind.
  const presentable = (focusable: boolean) => subscribe(7, focusable)

  it('raises natively for a fresh chord and falls back to the flash when Hermes stays behind', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })

    try {
      primeImageCapture()
      installOnWindows()
      const { event, sender, win } = presentable(false)
      electron.raise.mockResolvedValue('refused')
      const requestId = gesture(sender)
      expect(await invoke('capture', event, requestId)).toEqual({ ok: true, png })

      const presented = invoke('present', event, requestId)
      await vi.advanceTimersByTimeAsync(300)
      expect(await presented).toBe('background')
      expect(electron.raise).toHaveBeenCalledExactlyOnceWith(0x1234, process.pid)
      expect(win.show).toHaveBeenCalledOnce()
      expect(win.focus).toHaveBeenCalledOnce()
      expect(win.flashFrame).toHaveBeenCalledExactlyOnceWith(true)
      expect(otherLines()).toEqual(['[screenshot] appshot raise: refused'])
      await vi.advanceTimersByTimeAsync(2000)
      expect(win.flashFrame).toHaveBeenLastCalledWith(false)
      // Presented once only.
      expect(await invoke('present', event, requestId)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never raises natively for a chord older than 3 s, and still comes forward when Windows allows it', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })

    try {
      primeImageCapture()
      installOnWindows()
      const { event, sender, win } = presentable(true)
      const requestId = gesture(sender)
      // The image comes more than 3 s after the chord (a long prompt): main raises as it arrives.
      vi.setSystemTime(Date.now() + 3001)
      await invoke('capture', event, requestId)

      expect(await invoke('present', event, requestId)).toBe('front')
      expect(electron.raise).not.toHaveBeenCalled()
      expect(win.show).toHaveBeenCalledOnce()
      expect(win.focus).toHaveBeenCalledOnce()
      expect(win.flashFrame).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('background: flashes the taskbar without showing, focusing or raising Hermes', async () => {
    primeImageCapture()
    installOnWindows({ enabled: true, chord: 'alt', after: 'background' })
    const { event, sender, win } = presentable(true)
    const requestId = gesture(sender)
    await invoke('capture', event, requestId)

    expect(await invoke('present', event, requestId)).toBe('background')
    expect(win.flashFrame).toHaveBeenCalledExactlyOnceWith(true)
    expect(win.show).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
    expect(electron.raise).not.toHaveBeenCalled()
  })

  describe('capture overlay', () => {
    const SLOT = { x: 40, y: 600, width: 52, height: 32 }

    // An image is in and its flash started, with timers and the page's answer in the test's hands.
    async function flashing({ saved = {}, focusable = true }: { saved?: object; focusable?: boolean } = {}) {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      primeImageCapture()
      electron.raise.mockResolvedValue('ok')
      const overlay = overlayFake({ animations: true })
      const flash = Promise.withResolvers<unknown>()
      overlay.answer(() => flash.promise)
      installOnWindows({ enabled: true, chord: 'alt', ...saved }, 'win32', overlay.deps)
      const hermes = presentable(focusable)
      const requestId = gesture(hermes.sender)
      expect(await invoke('capture', hermes.event, requestId, true)).toMatchObject({ ok: true })
      // The flash is on its way at once, whatever the raise waits for.
      expect(overlay.windows[0]!.showInactive).toHaveBeenCalledOnce()
      // The page's later calls (the flight, the fade) answer at once.
      const started = async () => {
        await vi.advanceTimersByTimeAsync(0)
        overlay.answer(async () => undefined)
      }

      return { ...hermes, overlay, flash, requestId, started }
    }

    afterEach(() => {
      vi.useRealTimers()
    })

    it("the raise waits for the page's first painted frame", async () => {
      const { win, event, overlay, flash, requestId, started } = await flashing()
      await started()
      expect(overlay.scripts()).toEqual(['window.appshotOverlay.flash'])
      await vi.advanceTimersByTimeAsync(30)
      expect(win.show).not.toHaveBeenCalled()
      expect(electron.raise).not.toHaveBeenCalled()

      flash.resolve(undefined)
      expect(await invoke('present', event, requestId)).toBe('front')
      expect(win.show).toHaveBeenCalledOnce()
      expect(electron.raise).toHaveBeenCalledExactlyOnceWith(0x1234, process.pid)
    })

    it('raises after 50 ms at the latest, and still logs a first frame that comes later', async () => {
      const { win, event, flash, requestId, started } = await flashing()
      await started()
      await vi.advanceTimersByTimeAsync(49)
      expect(win.show).not.toHaveBeenCalled()
      expect(electron.raise).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      expect(win.show).toHaveBeenCalledOnce()
      expect(electron.raise).toHaveBeenCalledOnce()
      expect(await invoke('present', event, requestId)).toBe('front')

      flash.resolve(undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(await invoke('land', event, requestId, SLOT)).not.toBeNull()
      expect(timingLines()).toEqual([expect.stringMatching(/ overlay=\d+ painted=\d+ slot=\d+ landed=\d+$/)])
    })

    it.each([
      ['the renderer asks for no motion', false, (_overlay: ReturnType<typeof overlayFake>) => undefined],
      ['Windows animation effects are off', true, (overlay: ReturnType<typeof overlayFake>) => (overlay.deps.animationsEnabled = () => false)],
      [
        'the overlay cannot be made',
        true,
        (overlay: ReturnType<typeof overlayFake>) => {
          overlay.deps.createWindow = () => {
            throw new Error('no window')
          }
        }
      ]
    ])('raises with the image, without any wait, when %s', async (_case, motion, without) => {
      // Never advanced: a raise behind a timer would not happen.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      primeImageCapture()
      const overlay = overlayFake({ animations: true })
      without(overlay)
      installOnWindows({ enabled: true, chord: 'alt' }, 'win32', overlay.deps)
      const { event, sender, win } = presentable(true)
      await invoke('capture', event, gesture(sender), motion)

      expect(win.show).toHaveBeenCalledOnce()
      expect(electron.raise).toHaveBeenCalledOnce()
    })

    it.each([
      ['its script fails', (env: Awaited<ReturnType<typeof flashing>>) => env.flash.reject(new Error('boom')), 'script'],
      [
        'its renderer dies',
        (env: Awaited<ReturnType<typeof flashing>>) =>
          env.overlay.windows[0]!.webContents.on.mock.calls.find(([name]) => name === 'render-process-gone')![1](),
        'renderer gone'
      ]
    ])('a failed overlay does not hold the raise: %s', async (_case, fail, reason) => {
      const env = await flashing()
      await env.started()
      expect(env.win.show).not.toHaveBeenCalled()

      // No timer runs: the failure itself ends the wait.
      fail(env)
      expect(await invoke('present', env.event, env.requestId)).toBe('front')
      expect(env.win.show).toHaveBeenCalledOnce()
      expect(otherLines()).toEqual([`appshot overlay: ${reason}`])
      await vi.advanceTimersByTimeAsync(1_000)
      expect(timingLines()).toEqual([expect.stringMatching(/ overlay=\d+ painted=- slot=- landed=-$/)])
    })

    it.each([
      ['the shortcut is turned off', (env: Awaited<ReturnType<typeof flashing>>) => invoke('settings:set', env.event, false)],
      ['a new chord comes', (env: Awaited<ReturnType<typeof flashing>>) => gesture(env.sender)],
      ['the Hermes window is gone', (env: Awaited<ReturnType<typeof flashing>>) => (env.win.isDestroyed = () => true)],
      [
        'its chat no longer takes appshots',
        (env: Awaited<ReturnType<typeof flashing>>) => electron.listeners.get('hermes:screenshot:subscribe')!(env.event, false)
      ]
    ])('raises nothing when %s while the raise waits', async (_case, act) => {
      const env = await flashing()
      await env.started()
      const presented = invoke('present', env.event, env.requestId)
      await act(env)
      await vi.advanceTimersByTimeAsync(50)

      expect(await presented).toBe(false)
      expect(env.win.show).not.toHaveBeenCalled()
      expect(electron.raise).not.toHaveBeenCalled()
      expect(env.overlay.windows[0]!.isDestroyed()).toBe(true)
    })

    it('background: nothing is raised, so the taskbar flash never waits; the line still gets the first frame', async () => {
      const { win, event, flash, requestId, started } = await flashing({ saved: { after: 'background' } })
      expect(win.flashFrame).toHaveBeenCalledExactlyOnceWith(true)
      expect(await invoke('present', event, requestId)).toBe('background')
      await started()
      expect(timingLines()).toEqual([])

      flash.resolve(undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(timingLines()).toEqual([expect.stringMatching(/ overlay=\d+ painted=\d+ slot=- landed=-$/)])
      expect(win.show).not.toHaveBeenCalled()
    })

    it("asks for no Windows open transition on each overlay window before it is shown, and logs a refusal once per appshot", async () => {
      primeImageCapture()
      const overlay = overlayFake({ animations: true })
      // The source window on one display, Hermes on the other.
      overlay.deps.screen.getAllDisplays = () => [
        { id: 1, bounds: { x: 0, y: 0, width: 900, height: 1080 } },
        { id: 2, bounds: { x: 900, y: 0, width: 1020, height: 1080 } }
      ]
      installOnWindows({ enabled: true, chord: 'alt' }, 'win32', overlay.deps)
      const { event, sender } = presentable(true)
      const requestId = gesture(sender)
      await invoke('capture', event, requestId, true)

      expect(electron.still.mock.calls).toEqual([[0x2001, process.pid], [0x2002, process.pid]])
      for (const [index, layer] of overlay.windows.entries()) {
        expect(layer.showInactive).toHaveBeenCalledOnce()
        expect(electron.still.mock.invocationCallOrder[index]).toBeLessThan(layer.showInactive.mock.invocationCallOrder[0]!)
      }
      // The answer comes whenever it comes: nothing waited for it.
      expect(await invoke('present', event, requestId)).toBe('front')

      electron.onStill!('ok')
      expect(otherLines()).toEqual([])
      electron.onStill!('0x80070005')
      electron.onStill!('window')
      expect(otherLines()).toEqual(['[screenshot] appshot overlay: still 0x80070005'])

      await invoke('capture', event, gesture(sender), true)
      electron.onStill!('window')
      expect(otherLines().slice(1)).toEqual(['[screenshot] appshot overlay: still window'])
    })

    it('shows the overlay inactive and raises without waiting for the text read', async () => {
      primeImageCapture()
      // Never answers: nothing below may depend on it.
      electron.extractWindowText.mockReturnValue(new Promise(() => undefined))
      const overlay = overlayFake({ animations: true })
      installOnWindows({ enabled: true, chord: 'alt', level: 'full' }, 'win32', overlay.deps)
      const { event, sender } = presentable(true)

      const requestId = gesture(sender)
      expect(await invoke('capture', event, requestId, true)).toEqual({ ok: true, png, text: true })
      expect(await invoke('present', event, requestId, true)).toBe('front')
      expect(overlay.windows).toHaveLength(1)
      const [layer] = overlay.windows
      expect(layer!.showInactive).toHaveBeenCalledOnce()
      expect(layer!.show).not.toHaveBeenCalled()
      expect(layer!.focus).not.toHaveBeenCalled()
      expect(layer!.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
      expect(layer!.options).toMatchObject({ focusable: false, skipTaskbar: true, type: 'toolbar', show: false })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(overlay.scripts()).toEqual(['window.appshotOverlay.flash'])
    })

    it('lands once, from its own window, after Hermes came to the front', async () => {
      primeImageCapture()
      const overlay = overlayFake({ animations: true })
      installOnWindows({ enabled: true, chord: 'alt' }, 'win32', overlay.deps)
      const { event, sender } = presentable(true)
      const requestId = gesture(sender)

      // No image yet, so nothing presented: nothing to land on.
      expect(await invoke('land', event, requestId, SLOT)).toBeNull()
      await invoke('capture', event, requestId, true)
      expect(await invoke('present', event, requestId, true)).toBe('front')

      const other = Object.assign(new EventEmitter(), { id: 8, mainFrame: { url: rendererUrl }, send: vi.fn() })
      expect(await invoke('land', { sender: other, senderFrame: other.mainFrame }, requestId, SLOT)).toBeNull()
      expect(await invoke('land', event, requestId, { ...SLOT, width: Number.NaN })).toBeNull()
      expect(await invoke('land', event, requestId, SLOT)).toEqual({ landsInMs: expect.any(Number) })
      expect(await invoke('land', event, requestId, SLOT)).toBeNull()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(overlay.scripts()).toEqual(['window.appshotOverlay.flash', 'window.appshotOverlay.fly'])
    })

    it('background: flashes the source rect only, with no flight', async () => {
      primeImageCapture()
      const overlay = overlayFake({ animations: true })
      installOnWindows({ enabled: true, chord: 'alt', after: 'background' }, 'win32', overlay.deps)
      const { event, sender, win } = presentable(true)
      const requestId = gesture(sender)
      await invoke('capture', event, requestId, true)

      expect(await invoke('present', event, requestId, true)).toBe('background')
      expect(overlay.windows[0]!.showInactive).toHaveBeenCalledOnce()
      expect(win.show).not.toHaveBeenCalled()
      expect(await invoke('land', event, requestId, SLOT)).toBeNull()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(overlay.scripts()).toEqual(['window.appshotOverlay.flash', 'window.appshotOverlay.fade'])
    })

    it.each([
      ['the renderer asks for no motion', true, false],
      ['the renderer sends something other than true', true, 'yes'],
      ['Windows animation effects are off', false, true]
    ])('shows no overlay when %s, and presents as before', async (_case, animations, motion) => {
      primeImageCapture()
      const overlay = overlayFake({ animations })
      installOnWindows({ enabled: true, chord: 'alt' }, 'win32', overlay.deps)
      const { event, sender } = presentable(true)
      const requestId = gesture(sender)
      await invoke('capture', event, requestId, motion)

      expect(await invoke('present', event, requestId, motion)).toBe('front')
      expect(overlay.windows.every(layer => layer.showInactive.mock.calls.length === 0 && layer.isDestroyed())).toBe(true)
      expect(await invoke('land', event, requestId, SLOT)).toBeNull()

      if (!animations) {
        expect(overlay.windows).toEqual([])
      }
    })

    it.each([
      [
        'a new chord',
        (sender: { send: ReturnType<typeof vi.fn> }) => {
          // A chord nobody captured blocks the next one for 5 s; its overlay lives longer.
          vi.setSystemTime(Date.now() + 5_001)
          gesture(sender)
        }
      ],
      ['an abort', (_sender: unknown, event: unknown) => invoke('settings:set', event, false)],
      ['a display change', (_sender: unknown, _event: unknown, overlay: ReturnType<typeof overlayFake>) => overlay.displayChanged()]
    ])('destroys a pre-warmed overlay on %s', async (_case, act) => {
      vi.useFakeTimers({ toFake: ['Date'] })

      try {
        const overlay = overlayFake({ animations: true })
        installOnWindows({ enabled: true, chord: 'alt' }, 'win32', overlay.deps)
        ready()
        const { event, sender } = presentable(true)
        // Pre-warmed at the chord, before its grab is in.
        chord(sender, { seq: 1 })
        expect(overlay.windows).toHaveLength(1)
        expect(overlay.windows[0]!.isDestroyed()).toBe(false)

        await act(sender, event, overlay)
        expect(overlay.windows[0]!.isDestroyed()).toBe(true)
        expect(overlay.windows[0]!.showInactive).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('destroys an overlay pre-warmed at the chord that nobody captured once its request expires', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

      try {
        const overlay = overlayFake({ animations: true })
        installOnWindows({ enabled: true, chord: 'alt' }, 'win32', overlay.deps)
        ready()
        const { event, sender } = presentable(true)
        const requestId = chord(sender, { seq: 1 })
        expect(overlay.windows).toHaveLength(1)

        await vi.advanceTimersByTimeAsync(9_999)
        expect(overlay.windows[0]!.isDestroyed()).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        expect(overlay.windows[0]!.isDestroyed()).toBe(true)
        expect(await invoke('present', event, requestId, true)).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    // An appshot without an early grab, its grab in the test's hands and not answered yet.
    async function grabbing(name?: string) {
      primeImageCapture()
      const grab = Promise.withResolvers<{ id: string }[]>()
      electron.getSources.mockReturnValue(grab.promise)
      const overlay = overlayFake({ animations: true })
      installOnWindows({ enabled: true, chord: 'alt' }, 'win32', overlay.deps)
      const hermes = presentable(true)
      const requestId = gesture(hermes.sender, name)
      const captured = invoke('capture', hermes.event, requestId, true)
      await vi.waitFor(() => expect(electron.getSources).toHaveBeenCalledOnce())

      return { ...hermes, overlay, grab, requestId, captured }
    }

    it.each([
      ['an app that never asks', undefined],
      ['a sensitive app, once allowed', 'signal.exe']
    ])('without an early grab, pre-warms the overlay before the grab is in and plays that window: %s', async (_case, name) => {
      if (name) {
        confirm.mockResolvedValueOnce(answered('once'))
      }

      const { event, overlay, grab, requestId, captured } = await grabbing(name)

      expect(overlay.windows).toHaveLength(1)
      const [layer] = overlay.windows
      expect(layer!.loadURL).toHaveBeenCalledOnce()
      expect(electron.still).toHaveBeenCalledExactlyOnceWith(0x2001, process.pid)
      expect(layer!.showInactive).not.toHaveBeenCalled()

      grab.resolve([{ id: 'window:42:0' }])
      expect(await captured).toMatchObject({ ok: true })
      expect(layer!.showInactive).toHaveBeenCalledOnce()
      expect(await invoke('present', event, requestId)).toBe('front')
      expect(overlay.windows).toHaveLength(1)
    })

    it.each([
      ['rejects', (grab: PromiseWithResolvers<{ id: string }[]>) => grab.reject(new Error('no capturer')), 'error'],
      ['finds no window', (grab: PromiseWithResolvers<{ id: string }[]>) => grab.resolve([]), 'no-source']
    ])('destroys the pre-warmed overlay when the grab %s', async (_case, fail, code) => {
      const { event, overlay, grab, requestId, captured } = await grabbing()
      const [layer] = overlay.windows
      // Another window asking for this id gets nothing, and does not take the overlay down.
      const other = Object.assign(new EventEmitter(), { id: 8, mainFrame: { url: rendererUrl }, send: vi.fn() })
      expect(await invoke('capture', { sender: other, senderFrame: other.mainFrame }, requestId, true)).toMatchObject({ reason: 'expired' })
      expect(layer!.isDestroyed()).toBe(false)

      fail(grab)
      expect(await captured).toEqual({ ok: false, reason: 'unavailable', code })
      expect(layer!.isDestroyed()).toBe(true)
      expect(layer!.showInactive).not.toHaveBeenCalled()
      expect(await invoke('present', event, requestId)).toBe(false)
    })

    it('destroys the pre-warmed overlay when its window navigated away during the grab', async () => {
      const { event, overlay, grab, requestId, captured } = await grabbing()
      const [layer] = overlay.windows
      ;(event as { senderFrame: { url: string } }).senderFrame.url = 'https://example.com/'

      grab.resolve([{ id: 'window:42:0' }])
      expect(await captured).toMatchObject({ ok: true })
      expect(layer!.isDestroyed()).toBe(true)
      expect(layer!.showInactive).not.toHaveBeenCalled()
    })

    it.each([
      ['the person declines', 'cancel' as const, 'cancelled', () => undefined],
      ['the shortcut is turned off before they allow it', 'once' as const, 'expired', (event: unknown) => invoke('settings:set', event, false)],
      // The abort closes the prompt, which then answers `cancel`: not the person's.
      ['another setting closes the prompt', 'cancel' as const, 'expired', (event: unknown) => invoke('settings:options', event, { after: 'background' })],
      [
        'its chat stops taking appshots before they allow it',
        'once' as const,
        'expired',
        (event: unknown) => electron.listeners.get('hermes:screenshot:subscribe')!(event, false)
      ]
    ])('creates no overlay for a sensitive app when %s, and calls only their own answer a cancel', async (_case, decision, reason, act) => {
      const overlay = overlayFake({ animations: true })
      installOnWindows({ enabled: true, chord: 'alt' }, 'win32', overlay.deps)
      const { event, sender } = presentable(true)
      const choice = Promise.withResolvers<AppshotAnswer>()
      confirm.mockReturnValueOnce(choice.promise)
      const captured = invoke('capture', event, gesture(sender, 'signal.exe'), true)
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce())
      expect(overlay.windows).toEqual([])

      await act(event)
      choice.resolve(answered(decision))
      expect(await captured).toEqual({ ok: false, reason })
      expect(otherLines()).toEqual(reason === 'expired' ? ['[screenshot] appshot capture failed: expired'] : [])
      expect(overlay.windows).toEqual([])
      expect(electron.getSources).not.toHaveBeenCalled()
    })

    it("never lets a failing overlay change present's result", async () => {
      const overlay = overlayFake({ animations: true })
      installOnWindows({ enabled: true, chord: 'alt' }, 'win32', overlay.deps)
      ready()
      const { event, sender } = presentable(true)
      const requestId = chord(sender, { seq: 1 })
      overlay.windows[0]!.showInactive.mockImplementation(() => {
        throw new Error('no compositor')
      })
      const captured = invoke('capture', event, requestId, true)
      electron.onGrab!({ type: 'grab', seq: 1, file: writeGrab() })
      expect(await captured).toMatchObject({ ok: true })

      expect(await invoke('present', event, requestId, true)).toBe('front')
      expect(overlay.windows[0]!.isDestroyed()).toBe(true)
      expect(otherLines()).toEqual(['appshot overlay: show'])
    })

    it('macOS creates no overlay', async () => {
      const overlay = overlayFake({ animations: true })
      installOnWindows({ enabled: true }, 'darwin', overlay.deps)
      const { event } = presentable(true)

      expect(await invoke('present', event, 'request', true)).toBe(false)
      expect(await invoke('land', event, 'request', SLOT)).toBeNull()
      expect(overlay.windows).toEqual([])
    })
  })

  it('macOS presents nothing and sends nothing to its helper', async () => {
    installOnWindows({ enabled: true }, 'darwin')
    const { event, win } = presentable(true)

    expect(await invoke('present', event, 'request')).toBe(false)
    expect(electron.raise).not.toHaveBeenCalled()
    expect(win.show).not.toHaveBeenCalled()
    expect(win.flashFrame).not.toHaveBeenCalled()
  })
})

describe('Windows early grab', () => {
  const pendingOf = (index = -1) => electron.policies.at(index)![1].pending

  it('sends the policy whenever the helper starts and after every kind of options change, "Always allow" too', async () => {
    primeImageCapture()
    installOnWindows()
    const { event, sender } = subscribe()
    expect(electron.policies).toEqual([])

    ready()
    expect(electron.policies.map(([gen]) => gen)).toEqual([1])
    // The gate skips the chord the person did not set, and Hermes's own windows.
    expect(electron.policies[0]![1]).toMatchObject({ chord: 'alt', hermesPid: process.pid })
    expect(pendingOf()).toEqual(expect.arrayContaining(['signal.exe', 'web.whatsapp.com']))
    expect(electron.policies[0]![1].browsers).toEqual(expect.arrayContaining(['chrome.exe', 'msedge.exe']))
    // Restarted: the new helper gets the same policy.
    ready()
    expect(electron.policies.map(([gen]) => gen)).toEqual([1, 1])

    await invoke('settings:options', event, { destination: 'new' })
    await invoke('settings:options', event, { add: 'private.exe' })
    expect(pendingOf()).toContain('private.exe')
    await invoke('settings:options', event, { remove: 'private.exe' })
    expect(pendingOf()).not.toContain('private.exe')
    await invoke('settings:options', event, { allow: 'slack.exe' })
    expect(pendingOf()).not.toContain('slack.exe')
    await invoke('settings:options', event, { reset: true })
    expect(pendingOf()).toContain('slack.exe')
    // A site allowed for the picture and app name stays with main's path until it gives everything.
    await invoke('settings:options', event, { allow: 'web.whatsapp.com' })
    expect(pendingOf()).toContain('web.whatsapp.com')
    await invoke('settings:options', event, { scope: { entry: 'web.whatsapp.com', scope: 'full' } })
    expect(pendingOf()).not.toContain('web.whatsapp.com')
    await invoke('settings:options', event, { scope: { entry: 'web.whatsapp.com', scope: 'info' } })
    expect(pendingOf()).toContain('web.whatsapp.com')
    await invoke('settings:chord', event, 'ctrl')
    expect(electron.policies.at(-1)![1].chord).toBe('ctrl')
    await invoke('settings:chord', event, 'alt')
    expect(electron.policies.map(([gen]) => gen)).toEqual([1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])

    // "Always allow" in the prompt: the entry stops asking, and the helper learns it at once.
    confirm.mockResolvedValueOnce(answered('always'))
    expect(await invoke('capture', event, chord(sender, { name: 'signal.exe', gate: 'consent', seq: 1 }))).toMatchObject({ ok: true })
    expect(electron.policies.map(([gen]) => gen)).toEqual([1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(pendingOf()).not.toContain('signal.exe')
    expect(electron.monitorOptions?.grabDir).toBe(grabDir())
  })

  it('starts the text read at the chord, and shows and raises nothing before the grab is in', async () => {
    const overlay = overlayFake({ animations: true })
    installOnWindows({ enabled: true, chord: 'alt', level: 'full' }, 'win32', overlay.deps)
    ready()
    const read = Promise.withResolvers<WindowTextResult>()
    electron.extractWindowText.mockReturnValue(read.promise)
    const { event, sender, win } = subscribe()

    const requestId = chord(sender, { seq: 7 })
    // Before any grab line, overlay or raise: the text helper is already reading the gesture's window.
    expect(electron.extractWindowText).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ windowId: 42, level: 'full', target: expect.objectContaining({ process: identity.process }) })
    )
    // Pre-warmed at the chord: created hidden, never shown.
    expect(overlay.windows).toHaveLength(1)
    const [layer] = overlay.windows

    const captured = invoke('capture', event, requestId, true)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(layer!.showInactive).not.toHaveBeenCalled()
    expect(electron.raise).not.toHaveBeenCalled()
    expect(win.show).not.toHaveBeenCalled()

    electron.onGrab!({ type: 'grab', seq: 7, file: writeGrab() })
    const result = await captured
    expect(result).toMatchObject({ ok: true, text: true })
    expect(Buffer.from((result as { png: Uint8Array }).png)).toEqual(Buffer.from(GRAB_PNG))
    // The text is still being read: the flash and the raise did not wait for it.
    expect(layer!.showInactive).toHaveBeenCalledOnce()
    expect(await invoke('present', event, requestId, true)).toBe('front')
    expect(electron.raise).toHaveBeenCalledOnce()
    expect(win.show).toHaveBeenCalledOnce()
    // Allowed by the helper's gate, checked by it at grab time: no prompt, no second check, no second capture.
    expect(confirm).not.toHaveBeenCalled()
    expect(verify).not.toHaveBeenCalled()
    expect(electron.readSiteUrl).not.toHaveBeenCalled()
    expect(electron.getSources).not.toHaveBeenCalled()
    // Collected once only.
    expect(await invoke('present', event, requestId, true)).toBe(false)
  })

  it.each((['image', 'info', 'full'] as const).flatMap(level => (['minimal', 'info', 'full'] as const).map(scope => [level, scope] as const)))(
    'takes an early grab of an app allowed at %s with its %s scope',
    async (level, scope) => {
      const allowed = { allowed: ['signal.exe'], minimal: scope === 'minimal' ? ['signal.exe'] : [], info: scope === 'info' ? ['signal.exe'] : [] }
      installOnWindows({ enabled: true, chord: 'alt', level, ...allowed })
      ready()
      electron.extractWindowText.mockResolvedValue({ ...notepad, context: { app: 'Signal', process: 'signal.exe', title: 'Anna' }, text: 'see you at 8' } as WindowTextResult)
      const { event, sender } = subscribe()
      // An info scope is no reason to give up the early grab: main knows the app by its process.
      expect(pendingOf()).not.toContain('signal.exe')
      const requestId = chord(sender, { name: 'signal.exe', app: 'Signal', seq: 7 })
      const captured = invoke('capture', event, requestId)
      electron.onGrab!({ type: 'grab', seq: 7, file: writeGrab() })
      const reads = scope !== 'minimal' && level !== 'image'
      const gives = level === 'full' && scope === 'full' ? 'full' : 'info'

      // The picture is the early grab either way; `minimal` never starts the text helper.
      const { png: picture, ...rest } = (await captured) as { png: Uint8Array }
      expect(Buffer.from(picture)).toEqual(Buffer.from(GRAB_PNG))
      expect(rest).toEqual({ ok: true, app: 'Signal', ...(reads ? { text: true, ...(gives === 'info' ? { infoOnly: true } : {}) } : {}) })
      expect(electron.extractWindowText.mock.calls).toEqual(reads ? [[expect.objectContaining({ level: gives })]] : [])
      expect(await invoke('text', event, requestId)).toMatchObject(
        reads
          ? { ok: true, context: { title: 'Anna' }, text: gives === 'full' ? 'see you at 8' : '' }
          : level === 'image'
            ? { ok: false, reason: 'disabled' }
            : { ok: true, context: { app: 'Signal', process: 'signal.exe', title: '' }, text: '', infoOnly: true }
      )
      expect(confirm).not.toHaveBeenCalled()
      expect(electron.getSources).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['the chord the person did not set', { key: 'ctrl' as const }],
    ["Hermes's own window", { pid: process.pid }],
    ['a skip from the gate alone', {}]
  ])('ignores %s: no request, no text read, and its grab line only deletes', async (_case, line) => {
    const overlay = overlayFake({ animations: true })
    installOnWindows({ enabled: true, chord: 'alt', level: 'full' }, 'win32', overlay.deps)
    ready()
    electron.extractWindowText.mockReturnValue(new Promise(() => undefined))
    const { sender } = subscribe()

    for (const gate of ['skip', 'allowed'] as const) {
      // A gate on an older policy may still say allowed: main's own filters stop the chord too.
      if (gate === 'allowed' && !('key' in line || 'pid' in line)) {continue}
      chord(sender, { seq: 8, gate, ...line })
      electron.onGrab!({ type: 'grab', seq: 8, file: writeGrab() })
      await vi.waitFor(() => expect(grabFiles()).toEqual([]))
    }

    expect(sender.send).not.toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()
    expect(overlay.windows).toEqual([])
    expect(decodeImage).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('asks for a sensitive app on a consent line before any picture, and never uses a grab for it', async () => {
    primeImageCapture()
    installOnWindows()
    ready()
    const { event, sender } = subscribe()
    const choice = Promise.withResolvers<AppshotAnswer>()
    confirm.mockReturnValueOnce(choice.promise)

    const requestId = chord(sender, { name: 'signal.exe', gate: 'consent', seq: 3 })
    const captured = invoke('capture', event, requestId)
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce())
    expect(electron.getSources).not.toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()

    // A grab line for it (the helper never sends one) is only deleted.
    const stray = writeGrab()
    electron.onGrab!({ type: 'grab', seq: 3, file: stray })
    await vi.waitFor(() => expect(grabFiles()).toEqual([]))
    expect(decodeImage).not.toHaveBeenCalled()

    choice.resolve(answered('cancel'))
    expect(await captured).toEqual({ ok: false, reason: 'cancelled' })
    expect(electron.getSources).not.toHaveBeenCalled()
  })

  it.each([
    ['a blank bitmap', (seq: number) => ({ type: 'grab', seq, failed: 'blank' }) as const, 'blank'],
    ['a window that moved away', (seq: number) => ({ type: 'grab', seq, failed: 'moved' }) as const, 'moved'],
    ['a file that is no PNG', (seq: number) => ({ type: 'grab', seq, file: writeGrab(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])) }) as const, 'invalid']
  ])('falls back to the selected-window capture on %s, without asking, and logs only the code', async (_case, line, code) => {
    primeImageCapture()
    installOnWindows()
    ready()
    const { event, sender } = subscribe()
    const requestId = chord(sender, { seq: 4 })
    const captured = invoke('capture', event, requestId)

    electron.onGrab!(line(4))
    expect(await captured).toEqual({ ok: true, png })
    expect(electron.getSources).toHaveBeenCalledOnce()
    expect(confirm).not.toHaveBeenCalled()
    expect(otherLines()).toEqual([`[screenshot] appshot grab: ${code}`])
    expect(grabFiles()).toEqual([])
  })

  it('falls back when no grab line comes in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      primeImageCapture()
      installOnWindows()
      ready()
      const { event, sender } = subscribe()
      const captured = invoke('capture', event, chord(sender, { seq: 5 }))

      await vi.advanceTimersByTimeAsync(1_500)
      expect(await captured).toEqual({ ok: true, png })
      expect(otherLines()).toEqual(['[screenshot] appshot grab: timeout'])
      // Too late: the grab only goes.
      electron.onGrab!({ type: 'grab', seq: 5, file: writeGrab() })
      await vi.waitFor(() => expect(grabFiles()).toEqual([]))
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes main\'s own path when the policy changed since the gate answered', async () => {
    primeImageCapture()
    installOnWindows()
    ready()
    const { event, sender } = subscribe()
    await invoke('settings:options', event, { add: 'notepad.exe' })
    const requestId = chord(sender, { seq: 6, gen: 1 })

    // notepad.exe asks now: the old policy's grab is never used.
    expect(await invoke('capture', event, requestId)).toEqual({ ok: false, reason: 'cancelled' })
    expect(confirm).toHaveBeenCalledOnce()
    electron.onGrab!({ type: 'grab', seq: 6, file: writeGrab() })
    await vi.waitFor(() => expect(grabFiles()).toEqual([]))
    expect(decodeImage).not.toHaveBeenCalled()
    expect(otherLines()).toEqual(['[screenshot] appshot grab: stale'])
  })

  it.each([
    ['the guard on the same line', { name: 'chrome.exe', guard: 'password' }, 'cancelled'],
    ['the process, on a line from a helper that knows no guard', { name: 'keepass.exe' }, 'cancelled'],
    // Always allowed: no question, but main's own checked path, never the early grab or its text read.
    ['an always allowed password manager', { name: 'keepassxc.exe', guard: 'password' }, 'allowed'],
    ['a system guard', { guard: 'system' }, 'blocked']
  ] as const)('never uses an early grab a gate allowed against %s: its file only goes', async (_case, line, reason) => {
    primeImageCapture()
    installOnWindows({ enabled: true, chord: 'alt', level: 'full', allowedPasswordManagers: ['keepassxc.exe'] })
    ready()
    const { event, sender } = subscribe()
    const requestId = chord(sender, { seq: 6, ...line })
    electron.onGrab!({ type: 'grab', seq: 6, file: writeGrab() })

    expect(await invoke('capture', event, requestId)).toMatchObject(reason === 'allowed' ? { ok: true, png } : { ok: false, reason })
    await vi.waitFor(() => expect(grabFiles()).toEqual([]))
    expect(decodeImage).not.toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()
    expect(verify.mock.calls.length > 0).toBe(reason === 'allowed')
    expect(electron.getSources).toHaveBeenCalledTimes(reason === 'allowed' ? 1 : 0)
    expect(confirm).toHaveBeenCalledTimes(reason === 'cancelled' ? 1 : 0)
    expect(otherLines()).toEqual(['[screenshot] appshot grab: guarded'])
  })

  it('deletes every grab: used, unknown, for a cancelled request; clears leftovers at start and at dispose', async () => {
    const leftover = `${'f'.repeat(32)}.png`
    const dispose = installOnWindows(undefined, 'win32', overlayFake().deps, {
      before: dir => {
        const own = path.join(dir, 'hermes-appshot', String(process.pid))
        mkdirSync(own, { recursive: true })
        writeFileSync(path.join(own, leftover), GRAB_PNG)
        writeFileSync(path.join(own, 'notes.txt'), 'not ours')
      }
    })
    expect(readdirSync(grabDir())).toEqual(['notes.txt'])
    rmSync(path.join(grabDir(), 'notes.txt'))
    ready()
    const { event, sender } = subscribe()

    const used = chord(sender, { seq: 1 })
    const captured = invoke('capture', event, used)
    electron.onGrab!({ type: 'grab', seq: 1, file: writeGrab() })
    expect(await captured).toMatchObject({ ok: true })
    expect(grabFiles()).toEqual([])

    electron.onGrab!({ type: 'grab', seq: 99, file: writeGrab() })
    await vi.waitFor(() => expect(grabFiles()).toEqual([]))

    const cancelled = chord(sender, { seq: 2 })
    const pending = invoke('capture', event, cancelled)
    await invoke('settings:options', event, { level: 'info' })
    electron.onGrab!({ type: 'grab', seq: 2, file: writeGrab() })
    await vi.waitFor(() => expect(grabFiles()).toEqual([]))
    // The settings dropped it, not the person.
    expect(await pending).toEqual({ ok: false, reason: 'expired' })
    expect(decodeImage).toHaveBeenCalledOnce()

    // A helper killed mid-write leaves one behind: gone at dispose, with the directory.
    writeGrab()
    dispose()
    expect(existsSync(grabDir())).toBe(false)
  })

  it('writes exactly one numbers-only timing line per appshot, whichever path it took', async () => {
    primeImageCapture()
    installOnWindows()
    ready()
    const { event, sender } = subscribe()

    const early = chord(sender, { seq: 1 })
    const captured = invoke('capture', event, early, true)
    electron.onGrab!({ type: 'grab', seq: 1, file: writeGrab() })
    await captured
    expect(await invoke('present', event, early, true)).toBe('front')
    await vi.waitFor(() => expect(timingLines()).toHaveLength(1))

    expect(await invoke('capture', event, gesture(sender), true)).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(timingLines()).toHaveLength(2))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(timingLines()).toHaveLength(2)
    for (const line of timingLines()) {
      expect(line).toMatch(TIMING_LINE)
    }
    // The early path knew its gate at the chord, and the helper's own times were plausible.
    expect(timingLines()[0]).toMatch(/ detect=\d+ main=\d+ policy=\d+ image=\d+ text=- overlay=- painted=- slot=- landed=-$/)
  })
})

describe('Windows window whose app blocks screen capture', () => {
  const signal = { app: 'Signal', protected: true } as const
  const refused = { ok: false, reason: 'protected', app: 'Signal', hint: 'signal' }
  const failedLine = (code: string) => `[screenshot] appshot capture failed: ${code}`
  // One line even when the person is told something else than the code of what failed: the line names both.
  const explainedLine = (code: string, { reason }: { reason: string }) => failedLine(reason === 'unavailable' ? code : `${code} -> ${reason}`)

  const untouched = () => {
    expect(electron.getSources).not.toHaveBeenCalled()
    expect(electron.view.executeJavaScript).not.toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()
    expect(electron.readSiteUrl).not.toHaveBeenCalled()
  }

  it.each(['image', 'info', 'full'])('is refused by name before any prompt, picture or text (%s)', async level => {
    const overlay = overlayFake({ animations: true })
    primeImageCapture()
    installOnWindows({ enabled: true, level }, 'win32', overlay.deps)
    const { event, sender } = subscribe()

    expect(await invoke('capture', event, gesture(sender, 'signal.exe', signal))).toEqual(refused)
    // Another app gets no way to allow it, since Hermes knows none.
    expect(await invoke('capture', event, gesture(sender, 'chrome.exe', { app: 'Google Chrome', protected: true }))).toEqual({
      ok: false,
      reason: 'protected',
      app: 'Google Chrome'
    })
    expect(confirm).not.toHaveBeenCalled()
    expect(verify).not.toHaveBeenCalled()
    untouched()
    expect(overlay.windows).toEqual([])
    expect(otherLines()).toEqual([failedLine('protected'), failedLine('protected')])
  })

  it.each([
    ['the gate says so', 'protected'],
    ['a gate allowed it all the same', 'allowed']
  ] as const)('takes no early grab and reads no text when %s', async (_case, gate) => {
    const overlay = overlayFake({ animations: true })
    primeImageCapture()
    electron.extractWindowText.mockResolvedValue(notepad)
    installOnWindows({ enabled: true, chord: 'alt', level: 'full', allowed: ['signal.exe'] }, 'win32', overlay.deps)
    ready()
    const { event, sender } = subscribe()
    const requestId = chord(sender, { name: 'signal.exe', ...signal, gate, seq: 6 })
    electron.onGrab!({ type: 'grab', seq: 6, file: writeGrab() })

    expect(await invoke('capture', event, requestId)).toEqual(refused)
    await vi.waitFor(() => expect(grabFiles()).toEqual([]))
    expect(decodeImage).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
    untouched()
    expect(overlay.windows).toEqual([])
    expect(otherLines()).toEqual([failedLine('protected')])
  })

  it('takes no second way in when the helper finds the protection just before its grab, and drops the text', async () => {
    primeImageCapture()
    electron.extractWindowText.mockResolvedValue(notepad)
    installOnWindows({ enabled: true, chord: 'alt', level: 'full' })
    ready()
    const { event, sender } = subscribe()
    const requestId = chord(sender, { app: 'Notepad', seq: 9 })
    const captured = invoke('capture', event, requestId)
    electron.onGrab!({ type: 'grab', seq: 9, failed: 'protected' })

    expect(await captured).toEqual({ ok: false, reason: 'protected', app: 'Notepad' })
    expect(electron.getSources).not.toHaveBeenCalled()
    expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })
    expect(otherLines()).toEqual([failedLine('protected')])
  })

  it('captures and reads nothing when the protection came on while the prompt was up', async () => {
    primeImageCapture()
    installOnWindows({ enabled: true, level: 'full' })
    const { event, sender } = subscribe()
    confirm.mockResolvedValueOnce(answered('always', 'level'))
    verify.mockResolvedValueOnce('protected')

    expect(await invoke('capture', event, gesture(sender, 'signal.exe', { app: 'Signal' }))).toEqual(refused)
    untouched()
    expect(otherLines()).toEqual([failedLine('protected')])
    // The answer was for this capture: a refused one remembers nothing.
    expect(await invoke('settings:get', event)).toMatchObject({ appshots: { allowed: [] } })
  })

  // An allowed prompt at level full, whose text read is under way when the capture fails.
  async function afterConsent(app?: string) {
    installOnWindows({ enabled: true, level: 'full' })
    electron.extractWindowText.mockResolvedValue(notepad)
    const { event, sender } = subscribe()
    confirm.mockResolvedValueOnce(answered('once', 'level'))
    const requestId = gesture(sender, 'signal.exe', app ? { app } : {})
    const result = await invoke('capture', event, requestId)
    // Never the text in place of the picture.
    expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })

    return result
  }

  it.each([
    ['protected', refused],
    ['not-in-front', { ok: false, reason: 'not-in-front', app: 'signal.exe' }]
  ])("names the reason when the capture's own check says %s, and asks no further", async (check, result) => {
    primeImageCapture()
    verify.mockResolvedValueOnce('ok').mockResolvedValueOnce(check)

    expect(await afterConsent('Signal')).toEqual(result)
    expect(electron.view.executeJavaScript).not.toHaveBeenCalled()
    expect(verify).toHaveBeenCalledTimes(2)
    expect(otherLines()).toEqual([failedLine(check)])
  })

  it.each([
    ['protected', refused],
    ['not-in-front', { ok: false, reason: 'not-in-front', app: 'signal.exe' }],
    ['ok', { ok: false, reason: 'unavailable', code: 'no-source' }],
    ['verify-failed', { ok: false, reason: 'unavailable', code: 'no-source' }]
  ])('checks once more why Windows listed no such window: %s', async (check, result) => {
    electron.getSources.mockResolvedValue([{ id: 'window:420:0' }])
    verify.mockResolvedValueOnce('ok').mockResolvedValueOnce(check)

    expect(await afterConsent('Signal')).toEqual(result)
    // Not a second try, and no other way in.
    expect(electron.getSources).toHaveBeenCalledOnce()
    expect(verify).toHaveBeenCalledTimes(2)
    expect(otherLines()).toEqual([explainedLine('no-source', result)])
  })

  // What makes the capture itself fail after the target passed both checks.
  const FRAME_FAILURES: [string, () => void][] = [
    ['no-frame', () => void electron.view.executeJavaScript.mockRejectedValueOnce(new Error('NotReadableError: Signal'))],
    [
      'error',
      () =>
        void electron.view.session.setDisplayMediaRequestHandler.mockImplementationOnce(() => {
          throw new Error('Signal')
        })
    ],
    [
      'timeout',
      () => {
        vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(() => {
          const limit = new AbortController()
          electron.view.executeJavaScript.mockImplementationOnce(() => {
            limit.abort()

            return new Promise(() => undefined)
          })

          return limit.signal
        })
      }
    ]
  ]

  it.each(
    FRAME_FAILURES.flatMap(([code, arrange]) =>
      ([['ok', { ok: false, reason: 'unavailable', code }], ['protected', refused],
        // The target was in front when the capture began: a person who has moved on since did not cause it.
        ['not-in-front', { ok: false, reason: 'unavailable', code }]] as const).map(([check, result]) => [code, check, result, arrange] as const)
    )
  )('after %s, a last check that says %s decides only whether the app blocks screenshots', async (code, check, result, arrange) => {
    primeImageCapture()
    arrange()
    verify.mockResolvedValueOnce('ok').mockResolvedValueOnce('ok').mockResolvedValueOnce(check)

    expect(await afterConsent('Signal')).toEqual(result)
    expect(electron.getSources).toHaveBeenCalledOnce()
    expect(verify).toHaveBeenCalledTimes(3)
    expect(otherLines()).toEqual([explainedLine(code, result)])
  })

  it.each([
    ['ok', { ok: false, reason: 'unavailable', code: 'verify-failed' }],
    ['not-in-front', { ok: false, reason: 'not-in-front', app: 'signal.exe' }]
  ])("asks again when the capture's own check gave no answer: %s", async (check, result) => {
    primeImageCapture()
    verify.mockResolvedValueOnce('ok').mockResolvedValueOnce('verify-failed').mockResolvedValueOnce(check)

    expect(await afterConsent('Signal')).toEqual(result)
    expect(electron.view.executeJavaScript).not.toHaveBeenCalled()
    expect(otherLines()).toEqual([explainedLine('verify-failed', result)])
  })

  it.each([
    ['nobody was asked and the app left the front', 'notepad.exe', 'not-in-front', 'not-in-front'],
    ['nobody was asked and the check gave no answer', 'notepad.exe', 'verify-failed', 'verify-failed'],
    ['the check gave no answer after an allowed prompt', 'signal.exe', 'verify-failed', 'verify-failed'],
    ['no app could be identified', 'applicationframehost.exe', null, 'unidentified']
  ])('logs why nothing was captured, and answers with the same code, when %s', async (_case, name, check, code) => {
    primeImageCapture()
    installOnWindows({ enabled: true, level: 'full' })
    const { event, sender } = subscribe()

    if (name === 'signal.exe') {confirm.mockResolvedValueOnce(answered('once', 'level'))}
    if (check) {verify.mockResolvedValueOnce(check)}

    expect(await invoke('capture', event, gesture(sender, name))).toEqual({ ok: false, reason: 'unavailable', code })
    untouched()
    expect(otherLines()).toEqual([failedLine(code)])
  })

  it.each([
    ['cancelled', 'signal.exe', {}],
    ['blocked', 'notepad.exe', { guard: 'system' }]
  ] as const)('logs nothing for a window that was %s: nothing failed', async (reason, name, extra) => {
    installOnWindows()
    const { event, sender } = subscribe()
    expect(await invoke('capture', event, gesture(sender, name, extra))).toEqual({ ok: false, reason })
    expect(otherLines()).toEqual([])
  })

  it.each(['unanswered', 'prompt-failed'] as const)('answers with the code it logs for a question that ended as %s', async code => {
    installOnWindows()
    const { event, sender } = subscribe()
    confirm.mockResolvedValueOnce(answered(code))

    expect(await invoke('capture', event, gesture(sender, 'signal.exe'))).toEqual({ ok: false, reason: 'unavailable', code })
    untouched()
    expect(verify).not.toHaveBeenCalled()
    expect(otherLines()).toEqual([failedLine(code)])
  })

  it('drops the text and the overlay of an early grab whose chat stopped taking appshots', async () => {
    electron.extractWindowText.mockResolvedValue(notepad)
    const overlay = overlayFake({ animations: true })
    installOnWindows({ enabled: true, chord: 'alt', level: 'full' }, 'win32', overlay.deps)
    ready()
    const { event, sender } = subscribe()
    const requestId = chord(sender, { seq: 9 })
    const captured = invoke('capture', event, requestId)
    electron.listeners.get('hermes:screenshot:subscribe')!(event, false)
    electron.onGrab!({ type: 'grab', seq: 9, file: writeGrab() })

    expect(await captured).toEqual({ ok: false, reason: 'expired' })
    expect(overlay.windows.every(layer => layer.isDestroyed())).toBe(true)
    expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })
    expect(otherLines()).toEqual([failedLine('expired')])
  })

  it('names an answer it could not remember, and a request that is not waiting any more, as it logs them', async () => {
    primeImageCapture()
    installOnWindows()
    const { event, sender } = subscribe()
    confirm.mockResolvedValueOnce(answered('always'))
    const requestId = gesture(sender, 'signal.exe')
    // The settings file's directory is gone: "Always allow" cannot be saved, so nothing is captured.
    rmSync(configDir, { recursive: true, force: true })
    writeFileSync(configDir, '')

    expect(await invoke('capture', event, requestId)).toEqual({ ok: false, reason: 'unavailable', code: 'error' })
    expect(await invoke('capture', event, requestId)).toEqual({ ok: false, reason: 'expired' })
    untouched()
    expect(otherLines()).toEqual([failedLine('error'), failedLine('expired')])
  })

  it.each(['blank', 'timeout'] as const)('is refused by the check of the capture that follows an early grab ending with %s', async code => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      primeImageCapture()
      electron.extractWindowText.mockResolvedValue(notepad)
      installOnWindows({ enabled: true, chord: 'alt', level: 'full' })
      ready()
      const { event, sender } = subscribe()
      verify.mockResolvedValueOnce('protected')
      const requestId = chord(sender, { app: 'Notepad', seq: 9 })
      const captured = invoke('capture', event, requestId)

      if (code === 'blank') {electron.onGrab!({ type: 'grab', seq: 9, failed: code })} else {await vi.advanceTimersByTimeAsync(1_500)}
      expect(await captured).toEqual({ ok: false, reason: 'protected', app: 'Notepad' })
      expect(electron.view.executeJavaScript).not.toHaveBeenCalled()
      expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })
      expect(otherLines()).toEqual([`[screenshot] appshot grab: ${code}`, failedLine('protected')])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the generic answer for a window nobody was asked about that left the front', async () => {
    primeImageCapture()
    installOnWindows()
    const { event, sender } = subscribe()
    verify.mockResolvedValueOnce('ok').mockResolvedValueOnce('not-in-front')

    // The other notice says "after you allowed it", which nobody did.
    expect(await invoke('capture', event, gesture(sender))).toEqual({ ok: false, reason: 'unavailable', code: 'not-in-front' })
    expect(otherLines()).toEqual([failedLine('not-in-front')])
  })
})

describe('Windows custom shortcut', () => {
  const SHORTCUT = 'Control+Shift+K'
  const CUSTOM = { enabled: true, chord: 'alt', trigger: 'custom', shortcut: SHORTCUT }
  const saved = () => JSON.parse(readFileSync(path.join(configDir, 'screenshot.json'), 'utf8'))
  const held = () => [...shortcuts.held.keys()]
  const failures = () => otherLines().filter(line => line.includes('capture failed'))

  // Which of the three triggers gets a request through, each tried the way it reaches main.
  const live = (sender: EventEmitter & { send: ReturnType<typeof vi.fn> }) =>
    (['alt', 'ctrl', 'custom'] as const).filter((key, index) => {
      const before = sender.send.mock.calls.length
      // Hermes's own request window is 5 s: a request nobody captured blocks the next one that long.
      vi.setSystemTime(Date.now() + 6_000)
      chord(sender, { key, gate: 'consent', seq: 100 + index })

      return sender.send.mock.calls.length > before
    })

  afterEach(() => {
    vi.useRealTimers()
    quickEntryShortcut.mockReset().mockReturnValue(null)
    electron.fire.mockReset().mockReturnValue(true)
  })

  it('leaves a settings file from before custom shortcuts as it is: the same chord, nothing registered', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    installOnWindows({ enabled: true, chord: 'ctrl', level: 'full' })
    const { event, sender } = subscribe()
    ready()

    expect(await invoke('settings:get', event)).toMatchObject({ chord: 'ctrl', trigger: 'chord', appshots: { level: 'full' } })
    expect(shortcuts.register).not.toHaveBeenCalled()
    expect(live(sender)).toEqual(['ctrl'])
    await invoke('settings:options', event, { level: 'info' })
    expect(saved()).not.toHaveProperty('trigger')
    expect(saved()).not.toHaveProperty('shortcut')
  })

  it('registers the shortcut, then the next one in its place, and gives it back for a chord', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    installOnWindows()
    const { event, sender } = subscribe()
    ready()
    expect(live(sender)).toEqual(['alt'])

    // However it is spelled, one name per key combination.
    expect(await invoke('settings:shortcut', event, 'shift+CmdOrCtrl+k')).toMatchObject({ trigger: 'custom', shortcut: SHORTCUT })
    expect(held()).toEqual([SHORTCUT])
    expect(electron.policies.at(-1)![1].chord).toBe('custom')
    expect(live(sender)).toEqual(['custom'])

    expect(await invoke('settings:shortcut', event, 'Alt+F9')).toMatchObject({ shortcut: 'Alt+F9' })
    expect(held()).toEqual(['Alt+F9'])
    expect(saved()).toMatchObject({ chord: 'alt', trigger: 'custom', shortcut: 'Alt+F9' })

    // Kept for the next time, but no longer held.
    expect(await invoke('settings:chord', event, 'ctrl')).toMatchObject({ trigger: 'chord', chord: 'ctrl', shortcut: 'Alt+F9' })
    expect(held()).toEqual([])
    expect(electron.policies.at(-1)![1].chord).toBe('ctrl')
    expect(live(sender)).toEqual(['ctrl'])
    expect(saved()).not.toHaveProperty('trigger')
  })

  it('restores a saved shortcut at launch, holds it only while appshots are on, and releases it on quit', async () => {
    const dispose = installOnWindows(CUSTOM)
    const { event } = subscribe()
    expect(held()).toEqual([SHORTCUT])

    expect(await invoke('settings:set', event, false)).toMatchObject({ trigger: 'custom', shortcut: SHORTCUT })
    expect(held()).toEqual([])
    await invoke('settings:set', event, true)
    expect(held()).toEqual([SHORTCUT])
    dispose()
    expect(held()).toEqual([])
  })

  it('registers nothing while appshots are off, not even a new choice', async () => {
    installOnWindows({ ...CUSTOM, enabled: false })
    const { event } = subscribe()
    expect(await invoke('settings:shortcut', event, 'Alt+Shift+P')).toMatchObject({ trigger: 'custom', shortcut: 'Alt+Shift+P' })
    await invoke('settings:chord', event, 'alt')
    expect(shortcuts.register).not.toHaveBeenCalled()
  })

  it.each([
    ['another app has it', 'Alt+Shift+P', 'taken'],
    ['Quick Entry has it, however it is spelled', 'Control+Shift+Space', 'quick-entry'],
    ['the HUD takes it once it opens', 'Control+Shift+G', 'hud'],
    ['it has no modifier', 'K', 'invalid'],
    ['its key is reserved', 'Control+Escape', 'invalid'],
    // Electron registers it without the Windows key: Alt+S would be gone from every app.
    ['Windows would drop its Windows key', 'Command+Alt+S', 'windows-key']
  ])('keeps the trigger that worked, live and on disk, when %s', async (_why, wanted, reason) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    shortcuts.taken.add('Alt+Shift+P')
    quickEntryShortcut.mockReturnValue('CommandOrControl+Shift+Space')
    installOnWindows({ enabled: true, chord: 'ctrl' })
    const { event, sender } = subscribe()
    ready()
    const before = saved()

    expect(await invoke('settings:shortcut', event, wanted)).toMatchObject({ trigger: 'chord', chord: 'ctrl', shortcutIssue: { reason } })
    expect(held()).toEqual([])
    expect(live(sender)).toEqual(['ctrl'])
    expect(saved()).toEqual(before)

    // The same from a custom shortcut that works.
    await invoke('settings:shortcut', event, SHORTCUT)
    const working = saved()
    expect(await invoke('settings:shortcut', event, wanted)).toMatchObject({ trigger: 'custom', shortcut: SHORTCUT, shortcutIssue: { reason } })
    expect(held()).toEqual([SHORTCUT])
    expect(electron.policies.at(-1)![1].chord).toBe('custom')
    expect(live(sender)).toEqual(['custom'])
    expect(saved()).toEqual(working)
  })

  it("leaves Quick Entry's keys free while Quick Entry is off", async () => {
    installOnWindows()
    expect(await invoke('settings:shortcut', subscribe().event, 'Control+Shift+Space')).toMatchObject({ trigger: 'custom' })
    expect(held()).toEqual(['Control+Shift+Space'])
  })

  it.each([
    ['is taken', SHORTCUT, 'taken'],
    ['has the Windows key', 'Super+Alt+S', 'windows-key']
  ])('falls back to the saved chord for the run when the saved shortcut %s, and keeps the file', async (_why, shortcut, reason) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    shortcuts.taken.add(SHORTCUT)
    installOnWindows({ ...CUSTOM, chord: 'ctrl', shortcut })
    const { event, sender } = subscribe()
    ready()

    expect(await invoke('settings:get', event)).toMatchObject({
      trigger: 'chord',
      chord: 'ctrl',
      shortcut,
      shortcutIssue: { reason, shortcut }
    })
    expect(held()).toEqual([])
    expect(electron.policies.at(-1)![1].chord).toBe('ctrl')
    expect(live(sender)).toEqual(['ctrl'])
    // Another setting saved meanwhile does not turn the stand-in into the choice.
    await invoke('settings:options', event, { level: 'full' })
    expect(saved()).toMatchObject({ trigger: 'custom', shortcut, level: 'full' })
  })

  it('keeps the old shortcut when the new one cannot be saved', async () => {
    installOnWindows(CUSTOM)
    const { event } = subscribe()
    mkdirSync(path.join(configDir, 'screenshot.json.tmp'))
    await expect(invoke('settings:shortcut', event, 'Alt+Shift+P')).rejects.toThrow()
    expect(held()).toEqual([SHORTCUT])
    expect(await invoke('settings:get', event)).toMatchObject({ trigger: 'custom', shortcut: SHORTCUT })

    // Another app took it in the meantime: the chord stands in, and the helper hears of it.
    shortcuts.taken.add(SHORTCUT)
    await expect(invoke('settings:shortcut', event, 'Alt+Shift+P')).rejects.toThrow()
    expect(held()).toEqual([])
    expect(electron.policies.at(-1)![1].chord).toBe('alt')
  })

  it('only tells the helper: main asks for nothing until its capture line comes', async () => {
    installOnWindows(CUSTOM)
    const { event, sender } = subscribe()
    ready()
    shortcuts.press(SHORTCUT)
    expect(electron.fire).toHaveBeenCalledOnce()
    expect(sender.send).not.toHaveBeenCalled()
    expect(electron.getSources).not.toHaveBeenCalled()

    primeImageCapture()
    electron.extractWindowText.mockResolvedValue(notepad)
    const requestId = chord(sender, { key: 'custom', gate: 'consent', seq: 1 })
    expect(await invoke('capture', event, requestId)).toMatchObject({ ok: true, png })
  })

  it.each([
    ['a sensitive app', { name: 'signal.exe' }, 'sensitive'],
    ['a password manager', { name: 'keepassxc.exe', guard: 'password' as const }, 'password']
  ])('asks before %s is captured, as for a chord', async (_name, line, kind) => {
    installOnWindows(CUSTOM)
    const { event, sender } = subscribe()
    ready()
    shortcuts.press(SHORTCUT)
    confirm.mockResolvedValueOnce(answered('cancel'))
    const requestId = chord(sender, { key: 'custom', gate: 'consent', seq: 1, ...line })
    expect(await invoke('capture', event, requestId)).toEqual({ ok: false, reason: 'cancelled' })
    expect(confirm).toHaveBeenCalledOnce()
    expect(confirm.mock.calls[0]![3]).toMatchObject({ kind })
    expect(electron.getSources).not.toHaveBeenCalled()
  })

  it.each([
    ['a Windows security prompt', { guard: 'system' as const }, { reason: 'blocked' }],
    ['a window whose app blocks screenshots', { protected: true as const, gate: 'protected' as const }, { reason: 'protected' }]
  ])('never captures %s', async (_name, line, failure) => {
    installOnWindows(CUSTOM)
    const { event, sender } = subscribe()
    ready()
    const requestId = chord(sender, { key: 'custom', gate: 'consent', seq: 1, ...line })
    expect(await invoke('capture', event, requestId)).toMatchObject({ ok: false, ...failure })
    expect(confirm).not.toHaveBeenCalled()
    expect(electron.getSources).not.toHaveBeenCalled()
  })

  it.each([
    ['the slowest repeat Windows offers', 1_000, 400],
    ['the usual one', 500, 33]
  ])('asks the helper once for a held shortcut with %s, and again for a new press', (_name, first, interval) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    installOnWindows(CUSTOM)
    ready()

    // Windows fires the hotkey again for every repeat (Chromium registers it without MOD_NOREPEAT).
    for (const wait of [0, first, ...Array.from({ length: 100 }, () => interval)]) {
      vi.advanceTimersByTime(wait)
      shortcuts.press(SHORTCUT)
    }

    expect(electron.fire).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1_100)
    shortcuts.press(SHORTCUT)
    expect(electron.fire).toHaveBeenCalledTimes(2)
  })

  it('keeps the held key out of the window it raised until it is let go, and nothing after a chord', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    primeImageCapture()
    electron.extractWindowText.mockResolvedValue(notepad)
    electron.raise.mockResolvedValue('ok')
    installOnWindows({ ...CUSTOM, shortcut: 'Control+Alt+Enter' })
    const { event, sender } = subscribe()
    ready()

    // Whether the page gets the key.
    const arrives = (type: 'keyDown' | 'keyUp', key: string, isAutoRepeat = false) => {
      const preventDefault = vi.fn()
      sender.emit('before-input-event', { preventDefault }, { type, key, isAutoRepeat })

      return preventDefault.mock.calls.length === 0
    }

    const appshot = async (key: 'alt' | 'custom', seq: number) => {
      vi.setSystemTime(Date.now() + 6_000)
      const requestId = chord(sender, { key, gate: 'consent', seq })
      expect(await invoke('capture', event, requestId)).toMatchObject({ ok: true })
      expect(await invoke('present', event, requestId)).toBe('front')
    }

    await appshot('custom', 1)
    expect(arrives('keyUp', 'Control')).toBe(true)
    expect(arrives('keyDown', 'Enter', true)).toBe(false)
    expect(arrives('keyDown', 'Enter', true)).toBe(false)
    // A press of the person's own, and everything once the key was up.
    expect(arrives('keyDown', 'Enter')).toBe(true)
    expect(arrives('keyUp', 'Enter')).toBe(true)
    expect(arrives('keyDown', 'Backspace', true)).toBe(true)
    expect(sender.listenerCount('before-input-event')).toBe(0)

    // It was let go before Hermes came forward.
    await appshot('custom', 2)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(arrives('keyDown', 'Backspace', true)).toBe(true)
    expect(sender.listenerCount('before-input-event')).toBe(0)

    await invoke('settings:chord', event, 'alt')
    await appshot('alt', 3)
    expect(arrives('keyDown', 'Enter', true)).toBe(true)
  })

  it('captures nothing without a helper and says why, once however long it is held', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    electron.fire.mockReturnValue(false)
    installOnWindows(CUSTOM)
    const { event, sender } = subscribe()

    // The slowest repeat Windows offers: 1 s before the first, then two a second.
    for (const wait of [0, 1_000, 500, 500]) {
      vi.advanceTimersByTime(wait)
      shortcuts.press(SHORTCUT)
    }

    expect(sender.send).toHaveBeenCalledExactlyOnceWith('hermes:screenshot:request', expect.any(String), expect.any(Object))
    const requestId = sender.send.mock.calls[0]![1]
    expect(await invoke('capture', event, requestId)).toEqual({ ok: false, reason: 'unavailable', code: 'helper-unavailable' })
    expect(failures()).toEqual(['[screenshot] appshot capture failed: helper-unavailable'])
    expect(electron.getSources).not.toHaveBeenCalled()
    // Its answer is given once; the id opens nothing.
    expect(await invoke('capture', event, requestId)).toEqual({ ok: false, reason: 'expired' })
  })

  it('lets held shortcuts through while a new one is recorded, until it is set or the window is left', async () => {
    installOnWindows(CUSTOM)
    const { event, win } = subscribe()
    await invoke('settings:record', event, true)
    expect(shortcuts.isSuspended()).toBe(true)
    // The one in use can be recorded again.
    expect(await invoke('settings:shortcut', event, SHORTCUT)).toMatchObject({ trigger: 'custom', shortcut: SHORTCUT })
    expect(shortcuts.isSuspended()).toBe(false)

    await invoke('settings:record', event, true)
    win.close()
    expect(shortcuts.isSuspended()).toBe(false)
    await expect(invoke('settings:record', event, 'yes')).rejects.toThrow()
  })

  it('stays out of macOS', async () => {
    installOnWindows(CUSTOM, 'darwin')
    const { event } = subscribe()
    expect(await invoke('settings:get', event)).toEqual({ enabled: true, state: 'disabled' })
    await expect(invoke('settings:shortcut', event, SHORTCUT)).rejects.toThrow()
    await expect(invoke('settings:record', event, true)).rejects.toThrow()
    expect(shortcuts.register).not.toHaveBeenCalled()
  })
})
