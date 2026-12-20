import { EventEmitter } from 'node:events'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type ConsentDependencies, createAppshotConsent } from './appshot-consent'
import type { AppshotDecision, ScreenshotWindow } from './command-screenshot-types'

const PROMPT = 'hermes:screenshot:prompt'
const DECIDE = 'hermes:screenshot:decide'
const WORK_AREA = { x: 0, y: 0, width: 1920, height: 1040 }
const rendererUrl = 'http://127.0.0.1:5173/index.html'
const question = { app: 'signal.exe', level: 'full' } as const
const target: ScreenshotWindow = {
  windowId: 0x5678,
  width: 1200,
  height: 800,
  pid: 7,
  ownerPid: 8,
  process: 'signal.exe',
  bounds: { x: 100, y: 50, width: 1200, height: 800 }
}

class FakeContents extends EventEmitter {
  mainFrame = { name: 'main' }
  setWindowOpenHandler = vi.fn()
}

// The window's observable life: what main did to it, in order.
class FakeWindow extends EventEmitter {
  static instances: FakeWindow[] = []
  webContents = new FakeContents()
  focused = false
  destroyed = false
  visible = false
  log: string[] = []
  bounds: { x: number; y: number; width: number; height: number }
  load = Promise.withResolvers<void>()

  constructor(readonly options: Record<string, unknown>) {
    super()
    const { x, y, width, height } = options as FakeWindow['bounds']
    this.bounds = { x, y, width, height }
    FakeWindow.instances.push(this)
  }

  isDestroyed() {
    return this.destroyed
  }

  isFocused() {
    return this.focused
  }

  show() {
    this.visible = true
    this.log.push('show')
  }

  hide() {
    this.visible = false
    this.log.push('hide')

    if (this.focused) {
      this.focused = false
      this.emit('blur')
    }
  }

  destroy() {
    this.destroyed = true
    this.log.push('destroy')
    this.emit('closed')
  }

  loadURL = vi.fn(() => this.load.promise)
}

type Listener = (...args: unknown[]) => void

function fakeIpc() {
  const handlers = new Map<string, Listener>()
  const listeners = new Map<string, Set<Listener>>()

  return {
    handlers,
    listeners,
    handle: (channel: string, handler: Listener) => {
      handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    },
    on: (channel: string, listener: Listener) => {
      listeners.set(channel, (listeners.get(channel) ?? new Set()).add(listener))
    },
    removeListener: (channel: string, listener: Listener) => {
      listeners.get(channel)?.delete(listener)
    }
  }
}

const fakeScreen = {
  screenToDipRect: (_window: unknown, rect: object) => rect,
  getDisplayMatching: () => ({ workArea: WORK_AREA })
}

function open({ bounds = target.bounds }: { bounds?: ScreenshotWindow['bounds'] } = {}) {
  const ipc = fakeIpc()
  const controller = new AbortController()

  const confirm = createAppshotConsent({
    BrowserWindow: FakeWindow as unknown as ConsentDependencies['BrowserWindow'],
    ipcMain: ipc as unknown as ConsentDependencies['ipcMain'],
    screen: fakeScreen as unknown as ConsentDependencies['screen']
  })

  let settled: AppshotDecision | undefined
  const decision = confirm(rendererUrl, 'preload.js', { ...target, bounds }, question, controller.signal)
  void decision.then(value => (settled = value))
  const window = FakeWindow.instances.at(-1)!
  const own = { sender: window.webContents, senderFrame: window.webContents.mainFrame }

  const send = (channel: string, value: unknown, event: object = own) =>
    [...(ipc.listeners.get(channel) ?? [])].forEach(listener => listener(event, value))

  return {
    ipc,
    controller,
    window,
    own,
    send,
    show: () => window.emit('ready-to-show'),
    /** The decision once main has settled, or undefined while the prompt is still open. */
    settled: async () => {
      await vi.advanceTimersByTimeAsync(0)

      return settled
    }
  }
}

function expectTornDown(prompt: ReturnType<typeof open>) {
  expect(prompt.window.log.slice(-2)).toEqual(['hide', 'destroy'])
  expect(prompt.ipc.handlers.size).toBe(0)
  expect(prompt.ipc.listeners.get(DECIDE)?.size).toBe(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeWindow.instances = []
})

afterEach(() => {
  vi.useRealTimers()
})

describe('appshot consent window', () => {
  it('opens hidden and sandboxed, and answers its question only to its own main frame', async () => {
    const prompt = open()
    const { options } = prompt.window

    expect(options).toMatchObject({ show: false, frame: false, alwaysOnTop: true, skipTaskbar: true })
    expect(options.webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true })
    expect(prompt.window.loadURL).toHaveBeenCalledExactlyOnceWith(`${rendererUrl}?win=appshot`)

    const ask = prompt.ipc.handlers.get(PROMPT)!
    expect(ask(prompt.own)).toEqual(question)
    expect(ask({ ...prompt.own, sender: new FakeContents() })).toBeNull()
    expect(ask({ ...prompt.own, senderFrame: { name: 'child' } })).toBeNull()
    expect(prompt.window.visible).toBe(false)
    expect(await prompt.settled()).toBeUndefined()
  })

  it('opens over the target, kept on the work area, and shows when ready', async () => {
    const prompt = open()
    expect(prompt.window.bounds).toEqual({ x: 490, y: 82, width: 420, height: 264 })
    expect(prompt.window.visible).toBe(false)
    prompt.show()
    expect(prompt.window.visible).toBe(true)

    const corner = open({ bounds: { x: 1800, y: 1000, width: 400, height: 300 } })
    expect(corner.window.bounds).toEqual({ x: 1500, y: 776, width: 420, height: 264 })
  })

  it('ignores a decision from another sender or another frame', async () => {
    const prompt = open()
    prompt.show()
    prompt.window.focused = true

    prompt.send(DECIDE, 'once', { ...prompt.own, sender: new FakeContents() })
    prompt.send(DECIDE, 'cancel', { ...prompt.own, senderFrame: { name: 'child' } })
    expect(await prompt.settled()).toBeUndefined()

    prompt.send(DECIDE, 'once')
    expect(await prompt.settled()).toBe('once')
    expectTornDown(prompt)
  })

  it('turns an unfocused allow into cancel, and an unknown answer too', async () => {
    const prompt = open()
    prompt.show()
    prompt.send(DECIDE, 'always')

    expect(await prompt.settled()).toBe('cancel')
    expectTornDown(prompt)

    const odd = open()
    odd.show()
    odd.window.focused = true
    odd.send(DECIDE, 'twice')
    expect(await odd.settled()).toBe('cancel')
  })

  const ENDINGS: [string, (prompt: ReturnType<typeof open>) => void][] = [
    ['abort', prompt => prompt.controller.abort()],
    [
      'Esc',
      prompt => {
        const preventDefault = vi.fn()
        prompt.window.webContents.emit('before-input-event', { preventDefault }, { key: 'a' })
        expect(preventDefault).not.toHaveBeenCalled()
        prompt.window.webContents.emit('before-input-event', { preventDefault }, { key: 'Escape' })
        expect(preventDefault).toHaveBeenCalledOnce()
      }
    ],
    [
      'blur',
      prompt => {
        prompt.window.focused = false
        prompt.window.emit('blur')
      }
    ],
    [
      'navigation',
      prompt => {
        const preventDefault = vi.fn()
        prompt.window.webContents.emit('will-navigate', { preventDefault })
        expect(preventDefault).toHaveBeenCalledOnce()
      }
    ],
    ['the timeout', () => void vi.advanceTimersByTime(30_000)],
    ['a load failure', prompt => prompt.window.load.reject(new Error('ERR_ABORTED'))],
    ['an allowed answer', prompt => prompt.send(DECIDE, 'once')]
  ]

  it.each(ENDINGS)('%s ends it: hidden, then destroyed, and both IPC handlers removed', async (name, end) => {
    const prompt = open()
    prompt.show()
    prompt.window.focused = true

    end(prompt)

    expect(await prompt.settled()).toBe(name === 'an allowed answer' ? 'once' : 'cancel')
    expectTornDown(prompt)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a closed window cancels without touching it again', async () => {
    const prompt = open()
    prompt.show()
    prompt.window.destroyed = true
    prompt.window.emit('closed')

    expect(await prompt.settled()).toBe('cancel')
    expect(prompt.window.log).toEqual(['show'])
    expect(prompt.ipc.handlers.size).toBe(0)
  })

  it('never shows a window that was answered before it was ready', async () => {
    const prompt = open()
    prompt.send(DECIDE, 'cancel')
    prompt.show()

    expect(await prompt.settled()).toBe('cancel')
    expect(prompt.window.log).toEqual(['hide', 'destroy'])
  })

  it('never opens a window for an already aborted gesture', async () => {
    const controller = new AbortController()
    controller.abort()
    const confirm = createAppshotConsent({
      BrowserWindow: FakeWindow as unknown as ConsentDependencies['BrowserWindow'],
      ipcMain: fakeIpc() as unknown as ConsentDependencies['ipcMain'],
      screen: fakeScreen as unknown as ConsentDependencies['screen']
    })

    expect(await confirm(rendererUrl, '', target, question, controller.signal)).toBe('cancel')
    expect(FakeWindow.instances).toEqual([])
  })
})
