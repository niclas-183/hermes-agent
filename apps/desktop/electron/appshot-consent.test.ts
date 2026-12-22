import { EventEmitter } from 'node:events'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { APPSHOT_ARM_MS, type ConsentDependencies, type ConsentWatch, createAppshotConsent } from './appshot-consent'
import type { AppshotAnswer, AppshotPrompt, ConsentEvent, ScreenshotWindow } from './command-screenshot-types'

const PROMPT = 'hermes:screenshot:prompt'
const DECIDE = 'hermes:screenshot:decide'
const FIT = 'hermes:screenshot:fit'
const WORK_AREA = { x: 0, y: 0, width: 1920, height: 1040 }
const HWND = 0x1234
const rendererUrl = 'http://127.0.0.1:5173/index.html'
const question = { kind: 'sensitive', app: 'signal.exe', level: 'full', choice: true } as const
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

  setBounds(bounds: Partial<FakeWindow['bounds']>) {
    this.bounds = { ...this.bounds, ...bounds }
    this.log.push('fit')
  }

  getNativeWindowHandle() {
    const buffer = Buffer.alloc(8)
    buffer.writeBigUInt64LE(BigInt(HWND))

    return buffer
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

function open({
  watch,
  bounds = target.bounds,
  asked = question
}: { watch?: ConsentWatch; bounds?: ScreenshotWindow['bounds']; asked?: AppshotPrompt } = {}) {
  const ipc = fakeIpc()
  const controller = new AbortController()

  const confirm = createAppshotConsent({
    BrowserWindow: FakeWindow as unknown as ConsentDependencies['BrowserWindow'],
    ipcMain: ipc as unknown as ConsentDependencies['ipcMain'],
    screen: fakeScreen as unknown as ConsentDependencies['screen'],
    watch
  })

  let settled: AppshotAnswer | undefined
  const decision = confirm(rendererUrl, 'preload.js', { ...target, bounds }, asked, controller.signal)
  void decision.then(value => (settled = value))
  const window = FakeWindow.instances.at(-1)!
  const own = { sender: window.webContents, senderFrame: window.webContents.mainFrame }

  const send = (channel: string, value: unknown, event: object = own, ...extra: unknown[]) =>
    [...(ipc.listeners.get(channel) ?? [])].forEach(listener => listener(event, value, ...extra))

  return {
    ipc,
    controller,
    window,
    own,
    send,
    fit: (size: unknown = { width: 420, height: 180 }) => send(FIT, size),
    /** The decision once main has settled, or undefined while the prompt is still open. */
    settled: async () => {
      await vi.advanceTimersByTimeAsync(0)

      return settled?.decision
    },
    /** The whole answer, scope included. */
    answer: async () => {
      await vi.advanceTimersByTimeAsync(0)

      return settled
    }
  }
}

function watcher() {
  const stop = vi.fn()
  const watch = vi.fn<ConsentWatch>(() => stop)
  const emit = (event: ConsentEvent) => watch.mock.calls.at(-1)![2](event)

  return { watch, stop, emit }
}

function expectTornDown(prompt: ReturnType<typeof open>) {
  expect(prompt.window.log.slice(-2)).toEqual(['hide', 'destroy'])
  expect(prompt.ipc.handlers.size).toBe(0)
  expect(prompt.ipc.listeners.get(DECIDE)?.size).toBe(0)
  expect(prompt.ipc.listeners.get(FIT)?.size).toBe(0)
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

  it('shows only once fitted to the card, never larger than before and kept on the work area', async () => {
    const prompt = open()
    const largest = prompt.window.bounds
    expect(largest).toMatchObject({ x: 490, y: 82, width: 420 })

    prompt.send(FIT, { width: 400, height: 150 }, { ...prompt.own, sender: new FakeContents() })
    expect(prompt.window.visible).toBe(false)

    prompt.fit({ width: 399.2, height: 180.4 })
    expect(prompt.window.log).toEqual(['fit', 'show'])
    expect(prompt.window.bounds).toEqual({ x: 500, y: 82, width: 400, height: 181 })

    // One fit, before the first show: the card cannot grow the window afterwards.
    prompt.fit({ width: 420, height: 240 })
    expect(prompt.window.bounds.height).toBe(181)

    const tall = open({ bounds: { x: 1800, y: 1000, width: 400, height: 300 } })
    tall.fit({ width: 9000, height: 9000 })
    expect(tall.window.bounds).toEqual({ x: 1500, y: WORK_AREA.height - largest.height, width: 420, height: largest.height })
  })

  it('gives the longer unknown-site card more room, up to its own limit', () => {
    const heights = ([question, { kind: 'unknown-site', app: 'Google Chrome', level: 'full', choice: true }] as const).map(asked => {
      const prompt = open({ asked })
      prompt.fit({ width: 420, height: 9000 })

      return prompt.window.bounds.height
    })

    expect(heights[1]).toBeGreaterThan(heights[0]!)
    expect(heights[1]).toBeLessThan(WORK_AREA.height)
  })

  it.each([{ width: 0, height: 100 }, { width: 420, height: Number.NaN }, 'big', null])(
    'says the prompt failed on a malformed card size (%s), which nobody chose',
    async size => {
      const prompt = open()
      prompt.fit(size)

      expect(await prompt.settled()).toBe('prompt-failed')
      expect(prompt.window.visible).toBe(false)
      expectTornDown(prompt)
    }
  )

  it('ignores a decision from another sender or another frame', async () => {
    const prompt = open()
    prompt.fit()
    prompt.window.focused = true
    await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)

    prompt.send(DECIDE, 'once', { ...prompt.own, sender: new FakeContents() })
    prompt.send(DECIDE, 'cancel', { ...prompt.own, senderFrame: { name: 'child' } })
    expect(await prompt.settled()).toBeUndefined()

    prompt.send(DECIDE, 'once')
    expect(await prompt.settled()).toBe('once')
    expectTornDown(prompt)
  })

  it.each(['once', 'always'] as const)(
    'ignores %s for 500 ms after the show, keeps the prompt, then accepts it',
    async choice => {
      const prompt = open()
      prompt.send(DECIDE, choice)
      prompt.fit()
      prompt.window.focused = true
      prompt.send(DECIDE, choice)
      await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS - 1)
      prompt.send(DECIDE, choice)

      expect(await prompt.settled()).toBeUndefined()
      expect(prompt.window.visible).toBe(true)
      expect(prompt.window.destroyed).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      prompt.send(DECIDE, choice)
      expect(await prompt.settled()).toBe(choice)
    }
  )

  it('cancels at once, before the guard and before the show, and on an unknown answer', async () => {
    const early = open()
    early.send(DECIDE, 'cancel')
    expect(await early.settled()).toBe('cancel')
    expectTornDown(early)

    const shown = open()
    shown.fit()
    shown.send(DECIDE, 'cancel')
    expect(await shown.settled()).toBe('cancel')

    const odd = open()
    odd.fit()
    odd.send(DECIDE, 'twice')
    expect(await odd.settled()).toBe('cancel')
  })

  it('turns an unfocused allow into cancel', async () => {
    const prompt = open()
    prompt.fit()
    await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)
    prompt.send(DECIDE, 'always')

    expect(await prompt.settled()).toBe('cancel')
    expectTornDown(prompt)
  })

  it.each([
    { kind: 'unknown-site', app: 'Google Chrome', level: 'full', choice: true },
    { kind: 'password', level: 'full' }
  ] as const)('takes "always" as cancel when the question ($kind) never offered it, and still takes "once"', async asked => {
    for (const [choice, decision] of [['always', 'cancel'], ['once', 'once']] as const) {
      const prompt = open({ asked })
      prompt.fit()
      prompt.window.focused = true
      await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)
      prompt.send(DECIDE, choice)

      expect(await prompt.settled()).toBe(decision)
      expectTornDown(prompt)
    }
  })

  it('takes "always" for a password manager its exe identifies', async () => {
    const prompt = open({ asked: { kind: 'password', app: 'keepassxc.exe', level: 'full' } })
    prompt.fit()
    prompt.window.focused = true
    prompt.send(DECIDE, 'always')
    // Still not before it is armed.
    expect(await prompt.settled()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)
    prompt.send(DECIDE, 'always')

    expect(await prompt.settled()).toBe('always')
    expectTornDown(prompt)
  })

  // The scope goes with the decision: from the prompt's own frame only, and only where it was offered.
  const PASSWORD = { kind: 'password', app: 'keepassxc.exe', level: 'full' } as const
  const UNKNOWN = { kind: 'unknown-site', app: 'Google Chrome', level: 'info', choice: true } as const

  async function answered(asked: AppshotPrompt, choice: string, ...scope: unknown[]) {
    const prompt = open({ asked })
    prompt.fit()
    prompt.window.focused = true
    await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)
    prompt.send(DECIDE, choice, prompt.own, ...scope)

    return prompt.answer()
  }

  it('hands on everything only from a prompt that offered the choice', async () => {
    for (const choice of ['once', 'always'] as const) {
      expect(await answered(question, choice, 'level')).toEqual({ decision: choice, scope: 'level' })
      expect(await answered(question, choice, 'minimal')).toEqual({ decision: choice, scope: 'minimal' })
      expect(await answered({ ...question, choice: false }, choice, 'level')).toEqual({ decision: choice, scope: 'minimal' })
      expect(await answered(PASSWORD, choice, 'level')).toEqual({ decision: choice, scope: 'minimal' })
    }

    expect(await answered(UNKNOWN, 'once', 'level')).toEqual({ decision: 'once', scope: 'level' })
    expect(await answered({ ...UNKNOWN, choice: false }, 'once', 'level')).toEqual({ decision: 'once', scope: 'minimal' })
  })

  it.each([[], [undefined], [null], ['full'], ['LEVEL'], [true], [['level']], [{ scope: 'level' }]])(
    'takes a missing or malformed scope (%j) as the picture and app name',
    async (...scope) => {
      expect(await answered(question, 'always', ...scope)).toEqual({ decision: 'always', scope: 'minimal' })
    }
  )

  it("ignores another sender's scope, and one sent before the prompt armed", async () => {
    const prompt = open()
    prompt.fit()
    prompt.window.focused = true
    prompt.send(DECIDE, 'once', prompt.own, 'level')
    await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)
    prompt.send(DECIDE, 'once', { ...prompt.own, sender: new FakeContents() }, 'level')
    prompt.send(DECIDE, 'once', { ...prompt.own, senderFrame: { name: 'child' } }, 'level')
    expect(await prompt.answer()).toBeUndefined()

    prompt.send(DECIDE, 'once', prompt.own, 'minimal')
    expect(await prompt.answer()).toEqual({ decision: 'once', scope: 'minimal' })
  })

  it('lets a held shortcut key press nothing in the prompt, and a new press of it through', async () => {
    const prompt = open()
    prompt.fit()
    prompt.window.focused = true
    const preventDefault = vi.fn()
    const press = (key: string, isAutoRepeat: boolean) => {
      preventDefault.mockClear()
      prompt.window.webContents.emit('before-input-event', { preventDefault }, { key, isAutoRepeat })

      return preventDefault.mock.calls.length > 0
    }

    // Ctrl+Alt+Space, Ctrl let go first: the prompt's focused Cancel would take the repeats.
    expect([press(' ', true), press('Enter', true)]).toEqual([true, true])
    expect([press(' ', false), press('Enter', false), press('Tab', true)]).toEqual([false, false, false])
    expect(await prompt.answer()).toBeUndefined()
  })

  // `cancel` is the person's own answer; what the prompt itself ran into has its own name.
  const ENDINGS: [string, AppshotAnswer['decision'], (prompt: ReturnType<typeof open>) => void][] = [
    ['abort', 'cancel', prompt => prompt.controller.abort()],
    [
      'Esc',
      'cancel',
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
      'cancel',
      prompt => {
        prompt.window.focused = false
        prompt.window.emit('blur')
      }
    ],
    [
      'navigation',
      'prompt-failed',
      prompt => {
        const preventDefault = vi.fn()
        prompt.window.webContents.emit('will-navigate', { preventDefault })
        expect(preventDefault).toHaveBeenCalledOnce()
      }
    ],
    ['the timeout', 'unanswered', () => void vi.advanceTimersByTime(30_000)],
    ['a crash of its page', 'prompt-failed', prompt => prompt.window.webContents.emit('render-process-gone', {}, { reason: 'crashed' })],
    ['a load failure', 'prompt-failed', prompt => prompt.window.load.reject(new Error('ERR_ABORTED'))],
    ['an allowed answer', 'once', prompt => prompt.send(DECIDE, 'once')]
  ]

  it.each(ENDINGS)('%s ends it as %s: hidden, then destroyed, IPC removed and the watch stopped', async (_name, decision, end) => {
    const { watch, stop } = watcher()
    const prompt = open({ watch })
    prompt.fit()
    prompt.window.focused = true
    await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)
    expect(stop).not.toHaveBeenCalled()

    end(prompt)

    expect(await prompt.settled()).toBe(decision)
    expectTornDown(prompt)
    expect(stop).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['was not up when its time ran out', () => void vi.advanceTimersByTime(30_000)],
    ['did not load', (prompt: ReturnType<typeof open>) => prompt.window.load.reject(new Error('ERR_FAILED'))],
    ['was gone before it was up', (prompt: ReturnType<typeof open>) => prompt.window.destroy()]
  ])('never takes a prompt nobody saw for an answer: it %s', async (_case, end) => {
    const prompt = open()
    end(prompt)

    expect(await prompt.settled()).toBe('prompt-failed')
    expect(prompt.window.visible).toBe(false)
    expect(prompt.ipc.handlers.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a closed window cancels without touching it again', async () => {
    const { watch, stop } = watcher()
    const prompt = open({ watch })
    prompt.fit()
    prompt.window.destroyed = true
    prompt.window.emit('closed')

    expect(await prompt.settled()).toBe('cancel')
    expect(prompt.window.log).toEqual(['fit', 'show'])
    expect(prompt.ipc.handlers.size).toBe(0)
    expect(stop).toHaveBeenCalledOnce()
  })

  it('never opens a window for an already aborted gesture', async () => {
    const controller = new AbortController()
    controller.abort()
    const confirm = createAppshotConsent({
      BrowserWindow: FakeWindow as unknown as ConsentDependencies['BrowserWindow'],
      ipcMain: fakeIpc() as unknown as ConsentDependencies['ipcMain'],
      screen: fakeScreen as unknown as ConsentDependencies['screen']
    })

    expect(await confirm(rendererUrl, '', target, question, controller.signal)).toMatchObject({ decision: 'cancel' })
    expect(FakeWindow.instances).toEqual([])
  })
})

describe('the unfocused prompt', () => {
  it('starts the helper watch with both window handles only once shown', async () => {
    const { watch } = watcher()
    const prompt = open({ watch })
    expect(watch).not.toHaveBeenCalled()

    prompt.fit()
    expect(watch).toHaveBeenCalledExactlyOnceWith(HWND, target.windowId, expect.any(Function))
    expect(await prompt.settled()).toBeUndefined()
  })

  it.each(['key', 'outside', 'away'] as const)('cancels on %s while not focused, even inside the guard', async event => {
    const { watch, emit, stop } = watcher()
    const prompt = open({ watch })
    prompt.fit()

    emit(event)

    expect(await prompt.settled()).toBe('cancel')
    expectTornDown(prompt)
    expect(stop).toHaveBeenCalledOnce()
  })

  it.each(['key', 'outside', 'away'] as const)('ignores %s while focused: the prompt owns its keys', async event => {
    const { watch, emit } = watcher()
    const prompt = open({ watch })
    prompt.fit()
    prompt.window.focused = true

    emit(event)
    expect(await prompt.settled()).toBeUndefined()

    // A click focused it: it works as normal.
    await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)
    prompt.send(DECIDE, 'once')
    expect(await prompt.settled()).toBe('once')
  })

  it('ignores a late helper event after the answer', async () => {
    const { watch, emit } = watcher()
    const prompt = open({ watch })
    prompt.fit()
    prompt.window.focused = true
    await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)
    prompt.send(DECIDE, 'always')

    emit('away')
    expect(await prompt.settled()).toBe('always')
  })

  it('works without a watch (macOS): the prompt still answers and still ends', async () => {
    const prompt = open()
    prompt.fit()
    prompt.window.focused = true
    await vi.advanceTimersByTimeAsync(APPSHOT_ARM_MS)
    prompt.send(DECIDE, 'once')

    expect(await prompt.settled()).toBe('once')
    expectTornDown(prompt)
  })
})
