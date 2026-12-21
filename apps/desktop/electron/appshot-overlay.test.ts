import { EventEmitter } from 'node:events'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  APPSHOT_OVERLAY_CAP_MS,
  type AppshotOverlayDeps,
  type AppshotOverlayWindowOptions,
  createAppshotOverlay,
  type OverlayHost
} from './appshot-overlay'
import type { OverlayDisplay } from './appshot-overlay-geometry'
import { APPSHOT_OVERLAY_URL } from './appshot-overlay-page'

const PRIMARY: OverlayDisplay = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }
const LEFT: OverlayDisplay = { id: 2, bounds: { x: -1920, y: 0, width: 1920, height: 1080 } }
const ABOVE: OverlayDisplay = { id: 3, bounds: { x: 0, y: -1080, width: 1920, height: 1080 } }
const SOURCE = { x: 100, y: 120, width: 800, height: 600 }
const HERMES = { x: 1000, y: 100, width: 880, height: 900 }
const SLOT = { x: 40, y: 600, width: 52, height: 32 }
const PNG = new Uint8Array([137, 80, 78, 71])
const OWNER = 7

type FakeWindow = ReturnType<typeof fakeWindow>

function fakeWindow(options: AppshotOverlayWindowOptions, script: () => Promise<unknown>) {
  const on = new Map<string, (event: { preventDefault(): void }) => void>()
  let destroyed = false

  return {
    options,
    on,
    plans: [] as { method: string; plan: Record<string, unknown> }[],
    isDestroyed: () => destroyed,
    destroy: vi.fn(() => {
      destroyed = true
    }),
    showInactive: vi.fn(),
    // Never part of the overlay's interface; present so a call would be seen.
    show: vi.fn(),
    focus: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
    getNativeWindowHandle: () => Buffer.alloc(8),
    loadURL: vi.fn(async (_url: string) => undefined),
    webContents: {
      executeJavaScript: vi.fn(async (_code: string) => script()),
      setWindowOpenHandler: vi.fn(),
      on: (event: string, listener: (event: { preventDefault(): void }) => void) => on.set(event, listener)
    }
  }
}

function setup({
  displays = [PRIMARY],
  animations = true,
  image = 'data:image/jpeg;base64,AA==' as string | null,
  timers = undefined as AppshotOverlayDeps['timers']
} = {}) {
  const windows: FakeWindow[] = []
  const display = new EventEmitter()
  const log = vi.fn<(line: string) => void>()
  let script: () => Promise<unknown> = async () => undefined

  const deps: AppshotOverlayDeps = {
    createWindow: options => {
      const win = fakeWindow(options, () => script())
      windows.push(win)

      return win
    },
    screen: {
      getAllDisplays: () => displays,
      screenToDipRect: rect => ({ ...rect }),
      onChange: listener => {
        display.on('change', listener)

        return () => display.off('change', listener)
      }
    },
    animationsEnabled: () => animations,
    encodeImage: vi.fn((_png: Uint8Array, _maxWidth: number) => image),
    now: () => Date.now(),
    log,
    timers
  }

  const hostEvents = new EventEmitter()
  let zoom = 1
  let hostDestroyed = false

  const host: OverlayHost = {
    isDestroyed: () => hostDestroyed,
    getBounds: () => HERMES,
    getContentBounds: () => HERMES,
    webContents: { getZoomFactor: () => zoom },
    once: (event, listener) => hostEvents.once(event, listener),
    removeListener: (event, listener) => hostEvents.removeListener(event, listener)
  }

  const overlay = createAppshotOverlay(deps)

  return {
    overlay,
    deps,
    windows,
    log,
    host,
    displayChange: () => display.emit('change'),
    closeHost: () => {
      hostDestroyed = true
      hostEvents.emit('closed')
    },
    setZoom: (value: number) => (zoom = value),
    failScripts: (fail: () => Promise<unknown>) => (script = fail),
    alive: () => windows.filter(win => !win.isDestroyed()),
    async plans(method: string) {
      await vi.advanceTimersByTimeAsync(0)

      return windows.map(win =>
        win.webContents.executeJavaScript.mock.calls
          .map(([code]) => /^window\.appshotOverlay\.(\w+)\((.*)\)$/s.exec(code)!)
          .filter(match => match[1] === method)
          .map(match => JSON.parse(match[2]) as Record<string, unknown>)
      )
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: 1_000_000 })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('appshot overlay windows', () => {
  it('pre-warms one hidden, click-through, focus-less window per covered display, never shown', () => {
    const { overlay, windows, host } = setup({ displays: [PRIMARY, LEFT, ABOVE] })
    overlay.prewarm('a', OWNER, { x: -1500, y: 100, width: 800, height: 600 }, host)

    expect(windows.map(win => win.options)).toEqual([
      expect.objectContaining(PRIMARY.bounds),
      expect.objectContaining(LEFT.bounds)
    ])

    for (const win of windows) {
      expect(win.options).toMatchObject({
        show: false,
        focusable: false,
        skipTaskbar: true,
        type: 'toolbar',
        transparent: true,
        frame: false,
        alwaysOnTop: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false }
      })
      expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
      expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
      expect(win.loadURL).toHaveBeenCalledExactlyOnceWith(APPSHOT_OVERLAY_URL)
      expect(win.showInactive).not.toHaveBeenCalled()
      // Navigation and popups go nowhere.
      expect(win.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: 'deny' })
      const navigate = { preventDefault: vi.fn() }
      win.on.get('will-navigate')!(navigate)
      expect(navigate.preventDefault).toHaveBeenCalledOnce()
    }
  })

  it('shows them only with showInactive and flashes the source rect in each display\'s own coordinates', async () => {
    const env = setup({ displays: [PRIMARY, LEFT] })
    env.overlay.prewarm('a', OWNER, { x: -1500, y: 100, width: 800, height: 600 }, env.host)

    expect(env.overlay.play('a', OWNER, PNG)).not.toBeNull()
    const t0 = Date.now()

    for (const win of env.windows) {
      expect(win.showInactive).toHaveBeenCalledOnce()
      expect(win.show).not.toHaveBeenCalled()
      expect(win.focus).not.toHaveBeenCalled()
    }

    expect(env.deps.encodeImage).toHaveBeenCalledExactlyOnceWith(PNG, 800)
    expect(await env.plans('flash')).toEqual([
      [{ start: t0, source: { x: -1500, y: 100, width: 800, height: 600 }, image: 'data:image/jpeg;base64,AA==' }],
      [{ start: t0, source: { x: 420, y: 100, width: 800, height: 600 }, image: 'data:image/jpeg;base64,AA==' }]
    ])
  })

  it('downscales the copy to at most 1600 px wide', () => {
    const env = setup()
    env.overlay.prewarm('a', OWNER, { x: 0, y: 0, width: 1910, height: 1000 }, env.host)
    void env.overlay.play('a', OWNER, PNG)

    expect(env.deps.encodeImage).toHaveBeenCalledWith(PNG, 1600)
  })

  it('creates no window when Windows animation effects are off or the source rect is unusable', () => {
    const off = setup({ animations: false })
    off.overlay.prewarm('a', OWNER, SOURCE, off.host)
    expect(off.overlay.play('a', OWNER, PNG)).toBeNull()
    expect(off.windows).toEqual([])

    const bad = setup()
    bad.overlay.prewarm('a', OWNER, { x: 0, y: 0, width: Number.NaN, height: 10 }, bad.host)
    expect(bad.windows).toEqual([])
  })

  it('plays only for its own appshot and owner, once', () => {
    const env = setup()
    env.overlay.prewarm('a', OWNER, SOURCE, env.host)

    expect(env.overlay.play('b', OWNER, PNG)).toBeNull()
    expect(env.overlay.play('a', OWNER + 1, PNG)).toBeNull()
    expect(env.overlay.play('a', OWNER, PNG)).not.toBeNull()
    expect(env.overlay.play('a', OWNER, PNG)).toBeNull()
    expect(env.windows[0]!.showInactive).toHaveBeenCalledOnce()
  })
})

describe('appshot overlay first frame', () => {
  // Two overlays flashing, each page's answer in the test's hands.
  function flashing() {
    const env = setup({ displays: [PRIMARY, LEFT] })
    const answers: PromiseWithResolvers<unknown>[] = []
    env.failScripts(() => {
      const answer = Promise.withResolvers<unknown>()
      answers.push(answer)

      return answer.promise
    })
    env.overlay.prewarm('a', OWNER, { x: -100, y: 0, width: 400, height: 300 }, env.host)
    const settled = vi.fn<(painted: boolean) => void>()
    void env.overlay.play('a', OWNER, PNG)!.then(settled)

    return { ...env, answers, settled }
  }

  it('settles once every overlay has painted the flash, and not before', async () => {
    const { answers, settled } = flashing()
    await vi.advanceTimersByTimeAsync(0)
    expect(answers).toHaveLength(2)

    answers[0]!.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).not.toHaveBeenCalled()

    answers[1]!.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toHaveBeenCalledExactlyOnceWith(true)
  })

  it.each([
    ['one page fails', (env: ReturnType<typeof flashing>) => env.answers[0]!.reject(new Error('boom'))],
    ['a renderer dies', (env: ReturnType<typeof flashing>) => env.windows[1]!.on.get('render-process-gone')!({ preventDefault: () => undefined })],
    ['the appshot is cancelled', (env: ReturnType<typeof flashing>) => env.overlay.cancel('a')]
  ])('settles at once, unpainted, when %s, though a page never answers', async (_case, act) => {
    const env = flashing()
    await vi.advanceTimersByTimeAsync(0)
    act(env)
    await vi.advanceTimersByTimeAsync(0)

    expect(env.settled).toHaveBeenCalledExactlyOnceWith(false)
    expect(env.alive()).toEqual([])
  })
})

describe('appshot overlay landing', () => {
  function flashing(options?: Parameters<typeof setup>[0]) {
    const env = setup(options)
    env.overlay.prewarm('a', OWNER, SOURCE, env.host)
    void env.overlay.play('a', OWNER, PNG)

    return { ...env, t0: Date.now() }
  }

  it('flies after the white hold (t0 + 160 ms) when the slot arrives early, and says when it lands', async () => {
    const env = flashing()
    env.overlay.outcome('a', 'front')
    vi.advanceTimersByTime(40)

    expect(env.overlay.land('a', OWNER, SLOT)).toEqual({ landsInMs: 160 + 260 - 40 })
    expect(await env.plans('fly')).toEqual([[{ start: env.t0, at: env.t0 + 160, slot: { x: 1040, y: 700, width: 52, height: 32 } }]])
    // Closed once the copy's 60 ms land fade is over (plus 20 ms), never later than the cap.
    await vi.advanceTimersByTimeAsync(160 + 260 + 60 + 20 - 40 - 1)
    expect(env.alive()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(env.alive()).toEqual([])
  })

  it('flies on arrival when the slot comes after the flash, through the window zoom', async () => {
    const env = flashing()
    env.setZoom(1.25)
    env.overlay.outcome('a', 'front')
    await vi.advanceTimersByTimeAsync(200)

    expect(env.overlay.land('a', OWNER, SLOT)).toEqual({ landsInMs: 260 })
    expect(await env.plans('fly')).toEqual([[{ start: env.t0, at: env.t0 + 200, slot: { x: 1050, y: 850, width: 65, height: 40 } }]])
  })

  it('still lands and closes inside the cap when the slot comes at the last moment before the deadline', async () => {
    const env = flashing()
    env.overlay.outcome('a', 'front')
    await vi.advanceTimersByTimeAsync(399)

    expect(env.overlay.land('a', OWNER, SLOT)).toEqual({ landsInMs: 260 })
    // Flight, land fade and close: gone by the landing's own timer, well before the cap's.
    await vi.advanceTimersByTimeAsync(260 + 60 + 20 - 1)
    expect(env.alive()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(env.alive()).toEqual([])
    expect(Date.now() - env.t0).toBeLessThan(APPSHOT_OVERLAY_CAP_MS)
    expect(await env.plans('fade')).toEqual([[]])
  })

  it('accepts one landing, from its owner, after a front outcome only', () => {
    const env = flashing()

    expect(env.overlay.land('a', OWNER, SLOT)).toBeNull()
    env.overlay.outcome('a', 'front')
    expect(env.overlay.land('a', OWNER + 1, SLOT)).toBeNull()
    expect(env.overlay.land('b', OWNER, SLOT)).toBeNull()
    expect(env.overlay.land('a', OWNER, { ...SLOT, width: 5000 })).toBeNull()
    expect(env.overlay.land('a', OWNER, { ...SLOT, x: 900 })).toBeNull()
    expect(env.overlay.land('a', OWNER, SLOT)).not.toBeNull()
    expect(env.overlay.land('a', OWNER, SLOT)).toBeNull()
  })

  it('refuses a landing for the background, chosen or fallen back to, and fades the flash instead', async () => {
    const env = flashing()
    env.overlay.outcome('a', 'background')

    expect(env.overlay.land('a', OWNER, SLOT)).toBeNull()
    // After the white hold.
    expect(await env.plans('fade')).toEqual([[{ start: env.t0, at: env.t0 + 160 }]])
    expect(await env.plans('fly')).toEqual([[]])
    await vi.advanceTimersByTimeAsync(160 + 150 + 20 - 1)
    expect(env.alive()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(env.alive()).toEqual([])
  })

  it('fades without a flight when no slot came by 400 ms, and refuses a late one', async () => {
    const env = flashing()
    env.overlay.outcome('a', 'front')
    await vi.advanceTimersByTimeAsync(400)

    expect(await env.plans('fade')).toEqual([[{ start: env.t0, at: env.t0 + 400 }]])
    expect(env.overlay.land('a', OWNER, SLOT)).toBeNull()
    expect(await env.plans('fly')).toEqual([[]])
  })
})

describe('appshot overlay cleanup', () => {
  it('is gone 1000 ms after it was shown, even if every phase timer were lost', async () => {
    // Only the hard cap's timer runs: the landing, fade and close timers are dropped.
    const env = setup({
      timers: {
        set: (callback, ms) => (ms >= APPSHOT_OVERLAY_CAP_MS ? setTimeout(callback, ms) : undefined),
        clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
      }
    })
    env.failScripts(() => new Promise(() => undefined))
    env.overlay.prewarm('a', OWNER, SOURCE, env.host)
    void env.overlay.play('a', OWNER, PNG)

    await vi.advanceTimersByTimeAsync(APPSHOT_OVERLAY_CAP_MS - 1)
    expect(env.alive()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(env.alive()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['an abort', (env: ReturnType<typeof setup>) => env.overlay.cancel()],
    ['its own cancel', (env: ReturnType<typeof setup>) => env.overlay.cancel('a')],
    ['a display change', (env: ReturnType<typeof setup>) => env.displayChange()],
    ['the Hermes window closing', (env: ReturnType<typeof setup>) => env.closeHost()],
    ['its renderer going away', (env: ReturnType<typeof setup>) => env.windows[0]!.on.get('render-process-gone')!({ preventDefault: () => undefined })]
  ])('destroys every overlay at once on %s, shown or not', (_case, act) => {
    for (const shown of [false, true]) {
      const env = setup({ displays: [PRIMARY, LEFT] })
      env.overlay.prewarm('a', OWNER, { x: -100, y: 0, width: 400, height: 300 }, env.host)

      if (shown) {
        void env.overlay.play('a', OWNER, PNG)
      }

      act(env)
      expect(env.windows).toHaveLength(2)
      expect(env.alive()).toEqual([])
      expect(env.overlay.play('a', OWNER, PNG)).toBeNull()
    }
  })

  it("keeps another appshot's overlay when an older one is cancelled, and replaces it on a new prewarm", () => {
    const env = setup()
    env.overlay.prewarm('a', OWNER, SOURCE, env.host)
    env.overlay.cancel('old')
    expect(env.alive()).toHaveLength(1)

    env.overlay.prewarm('b', OWNER, SOURCE, env.host)
    expect(env.windows[0]!.isDestroyed()).toBe(true)
    expect(env.alive()).toEqual([env.windows[1]])
  })

  it('logs one bounded line and cleans up when the page fails, never a rect or a picture', async () => {
    const env = setup({ displays: [PRIMARY, LEFT] })
    env.failScripts(() => Promise.reject(new Error(`boom at ${JSON.stringify(SOURCE)}`)))
    env.overlay.prewarm('a', OWNER, { x: -100, y: 0, width: 400, height: 300 }, env.host)
    void env.overlay.play('a', OWNER, PNG)
    await vi.advanceTimersByTimeAsync(0)

    expect(env.alive()).toEqual([])
    expect(env.log).toHaveBeenCalledExactlyOnceWith('appshot overlay: script')
  })

  it('never throws, and shows nothing, when a window cannot be made or the picture does not decode', () => {
    const env = setup()
    env.deps.createWindow = () => {
      throw new Error('no window')
    }
    expect(() => env.overlay.prewarm('a', OWNER, SOURCE, env.host)).not.toThrow()
    expect(env.log).toHaveBeenCalledExactlyOnceWith('appshot overlay: prewarm')

    const undecodable = setup({ image: null })
    undecodable.overlay.prewarm('a', OWNER, SOURCE, undecodable.host)
    expect(undecodable.overlay.play('a', OWNER, PNG)).toBeNull()
    expect(undecodable.windows[0]!.showInactive).not.toHaveBeenCalled()
    expect(undecodable.alive()).toEqual([])
  })

  it('shows nothing for an appshot without a picture', () => {
    const env = setup()
    env.overlay.prewarm('a', OWNER, SOURCE, env.host)

    expect(env.overlay.play('a', OWNER, undefined)).toBeNull()
    expect(env.windows[0]!.showInactive).not.toHaveBeenCalled()
    expect(env.alive()).toEqual([])
  })
})
