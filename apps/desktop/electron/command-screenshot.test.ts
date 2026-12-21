import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { DisplayMediaRequestHandlerHandlerRequest, Streams } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CommandScreenshotCapture } from './command-screenshot-monitor'
import type * as TextModule from './command-screenshot-text'
import type { WindowTextResult } from './command-screenshot-text'

const electron = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  window: null as unknown,
  onCapture: null as null | ((capture: CommandScreenshotCapture) => void),
  getSources: vi.fn(),
  extractWindowText: vi.fn<(options: { windowId: number }) => Promise<WindowTextResult>>(),
  readSiteUrl: vi.fn<(options: { target: { windowId: number } }) => Promise<string | null>>(),
  raise: vi.fn<(hwnd: number, pid: number) => Promise<string>>(),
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

// The native helper process is the boundary; the test plays its output lines.
vi.mock('./command-screenshot-monitor', () => ({
  resolveCommandScreenshotMonitorPath: () => 'monitor.exe',
  CommandScreenshotMonitor: class {
    start(onCapture: (capture: CommandScreenshotCapture) => void) {
      electron.onCapture = onCapture
    }
    stop() {}
    raise(hwnd: number, pid: number) {
      return electron.raise(hwnd, pid)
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
const verify = vi.fn().mockResolvedValue(true)
const confirm = vi.fn().mockResolvedValue('cancel')
const identity = { process: 'notepad.exe', ownerPid: 8, bounds: { x: 0, y: 0, width: 800, height: 600 } }

function installOnWindows(saved: object = { enabled: true, chord: 'alt' }, platformName: NodeJS.Platform = 'win32') {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hermes-screenshot-'))
  writeFileSync(path.join(dir, 'screenshot.json'), JSON.stringify(saved))
  electron.userData = dir
  configDir = dir
  const dispose = installCommandScreenshot({ rendererUrl, log, platform: platformName, verify, confirm })
  cleanup = () => {
    dispose()
    rmSync(dir, { recursive: true, force: true })
  }
}

afterEach(() => {
  cleanup?.()
  cleanup = undefined
  electron.onCapture = null
  electron.window = null
  electron.extractWindowText.mockReset()
  electron.readSiteUrl.mockReset()
  electron.raise.mockReset()
  vi.clearAllMocks()
})

// A trusted renderer window subscribed for gestures.
function subscribe(id = 7) {
  const sender = Object.assign(new EventEmitter(), { id, mainFrame: { url: rendererUrl }, send: vi.fn() })
  const event = { sender, senderFrame: sender.mainFrame }
  electron.window = { webContents: sender, isDestroyed: () => false }
  electron.listeners.get('hermes:screenshot:subscribe')!(event, true)

  return { event, sender }
}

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

function gesture(sender: { send: ReturnType<typeof vi.fn> }, name = identity.process): string {
  electron.onCapture!({ type: 'capture', windowId: 42, width: 800, height: 600, chord: 'alt', pid: process.pid + 1, ...identity, process: name })
  const requestId = sender.send.mock.calls.at(-1)?.[1]
  expect(typeof requestId).toBe('string')

  return requestId
}

const invoke = (name: string, event: unknown, value?: unknown) =>
  electron.handlers.get(`hermes:screenshot:${name}`)!(event, value)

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
    const choice = Promise.withResolvers<string>()
    confirm.mockReturnValueOnce(choice.promise).mockResolvedValueOnce('always')
    const request = invoke('capture', event, gesture(sender, 'signal.exe'))
    expect(confirm).toHaveBeenCalledOnce()
    expect(electron.getSources).not.toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()
    choice.resolve('cancel')
    expect(await request).toEqual({ ok: false, reason: 'cancelled' })
    // Allowed, but Signal was not back in front in time: nothing, with a reason naming the app.
    verify.mockResolvedValueOnce(false)
    expect(await invoke('capture', event, gesture(sender, 'signal.exe'))).toEqual({ ok: false, reason: 'not-in-front', app: 'signal.exe' })
    verify.mockResolvedValueOnce(false)
    expect(await invoke('capture', event, gesture(sender, 'notepad.exe'))).toEqual({ ok: false, reason: 'unavailable' })
    expect(electron.getSources).not.toHaveBeenCalled()
    expect(electron.extractWindowText).not.toHaveBeenCalled()
    expect(await invoke('settings:get', event)).toMatchObject({ appshots: { allowed: [] } })
  })

  it('only persists a verified always decision and never grants another app', async () => {
    installOnWindows()
    primeImageCapture()
    const { event, sender } = subscribe()
    confirm.mockResolvedValueOnce('always')
    for (const name of ['signal.exe', 'signal.exe']) {
      expect(await invoke('capture', event, gesture(sender, name))).toEqual({ ok: true, png })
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
      confirm.mockResolvedValueOnce('always')

      expect(await invoke('capture', event, gesture(sender, 'chrome.exe'))).toEqual({ ok: true, png })
      expect(electron.readSiteUrl).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ target: expect.objectContaining({ windowId: 42, process: 'chrome.exe' }) })
      )
      expect(confirm).toHaveBeenCalledExactlyOnceWith(rendererUrl, '', expect.objectContaining({ windowId: 42, bounds: identity.bounds }), { app: 'web.whatsapp.com', level }, expect.anything())
      const saved = readFileSync(path.join(configDir, 'screenshot.json'), 'utf8')
      // The list saved before sites existed gained them once; the site, not the browser, is allowed.
      expect(JSON.parse(saved)).toMatchObject({ sensitiveVersion: 2, allowed: ['web.whatsapp.com'] })
      expect(JSON.parse(saved).sensitive).toEqual(expect.arrayContaining(['signal.exe', 'web.whatsapp.com']))

      expect(await invoke('capture', event, gesture(sender, 'chrome.exe'))).toEqual({ ok: true, png })
      expect(confirm).toHaveBeenCalledOnce()
      // Nothing else asks for a plain app, and nothing probes it.
      expect(await invoke('capture', event, gesture(sender, 'notepad.exe'))).toEqual({ ok: true, png })
      expect(electron.readSiteUrl).toHaveBeenCalledTimes(2)

      const status = await invoke('settings:get', event)
      for (const leak of [saved, JSON.stringify(status), JSON.stringify(confirm.mock.calls), log.mock.calls.flat().join('\n')]) {
        expect(leak).not.toContain('secret-thread')
        expect(leak).not.toContain(url)
      }
    }
  )

  it('falls back to the process rules when the site probe finds nothing', async () => {
    installOnWindows()
    primeImageCapture()
    electron.readSiteUrl.mockResolvedValue(null)
    const { event, sender } = subscribe()

    expect(await invoke('capture', event, gesture(sender, 'msedge.exe'))).toEqual({ ok: true, png })
    expect(electron.readSiteUrl).toHaveBeenCalledOnce()
    expect(confirm).not.toHaveBeenCalled()
    expect(await invoke('capture', event, gesture(sender, 'signal.exe'))).toEqual({ ok: false, reason: 'cancelled' })
    expect(confirm).toHaveBeenCalledExactlyOnceWith(rendererUrl, '', expect.objectContaining({ windowId: 42, bounds: identity.bounds }), { app: 'signal.exe', level: 'image' }, expect.anything())
    expect(electron.readSiteUrl).toHaveBeenCalledOnce()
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
    electron.window = { webContents: sender, isDestroyed: () => false }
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

    expect(await invoke('capture', event, requestId)).toEqual({ ok: true, png })
    expect(electron.extractWindowText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ windowId: 42, level: 'info' }))
    expect(electron.extractWindowText.mock.calls[0]![0]).toMatchObject({
      helperPath: expect.stringMatching(/command-screenshot-text\.exe$/)
    })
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
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('privacy list'))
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
    expect(log).toHaveBeenLastCalledWith('[screenshot] window text skipped: privacy list (name)')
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
    installOnWindows({ enabled: true, chord: 'alt', includeText: true })
    const { event, sender } = subscribe()

    let requestId = gesture(sender)
    await invoke('capture', event, requestId)
    const reading = invoke('text', event, requestId)
    expect(await invoke('settings:options', event, { level: 'image' })).toMatchObject({ appshots: { level: 'image' } })
    answer(notepad)
    // Read already in flight when the setting went off: nothing is handed over.
    expect(await reading).toEqual({ ok: false, reason: 'disabled' })

    await invoke('settings:options', event, { level: 'full' })
    requestId = gesture(sender)
    await invoke('capture', event, requestId)
    await invoke('settings:set', event, false)
    answer(notepad)
    expect(await invoke('text', event, requestId)).toEqual({ ok: false, reason: 'disabled' })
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
  function presentable(focusable: boolean) {
    const { event, sender } = subscribe()
    let focused = false
    const win = {
      webContents: sender,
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
    electron.window = win

    return { event, sender, win }
  }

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
      expect(log).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot raise: refused')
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
      await invoke('capture', event, requestId)
      vi.setSystemTime(Date.now() + 3001)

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

  it('macOS presents nothing and sends nothing to its helper', async () => {
    installOnWindows({ enabled: true }, 'darwin')
    const { event, win } = presentable(true)

    expect(await invoke('present', event, 'request')).toBe(false)
    expect(electron.raise).not.toHaveBeenCalled()
    expect(win.show).not.toHaveBeenCalled()
    expect(win.flashFrame).not.toHaveBeenCalled()
  })
})
