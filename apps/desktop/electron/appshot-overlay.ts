/**
 * The appshot capture motion on the desktop (Windows): as soon as the image is grabbed, without
 * waiting for the text read, a click-through, never-activated overlay window per covered display
 * flashes the source window's real screen rect, then, when Hermes came to the front, flies the
 * captured picture into the real screen rect of the composer's attachment slot ("Recording 3
 * (side-by-side)" in the appshot animation spec).
 *
 * Cosmetic only: nothing here blocks or delays the attachment or the notice, and the raise waits
 * only for the flash's first painted frame, at most RAISE_AFTER_FLASH_MAX_MS (50 ms, in
 * command-screenshot.ts). Every overlay is gone at most CAP_MS after it was shown, and at once on
 * abort, a display change, the Hermes window closing, its renderer dying or any error (one bounded
 * log line, never a title, a URL or a rect).
 */
import {
  displaysToCover,
  type OverlayDisplay,
  type OverlayRect,
  slotRectToScreen,
  sourceRectToDip,
  toDisplayLocal
} from './appshot-overlay-geometry'
import { APPSHOT_OVERLAY_URL, type AppshotOverlayPage, APPSHOT_OVERLAY_TIMING as TIMING } from './appshot-overlay-page'
import type { AppshotLanding, AppshotPresentation } from './command-screenshot-types'

/** No `land` by then: no flight, the veil fades. The latest flight still closes inside CAP_MS (~740 ms). */
const LAND_DEADLINE_MS = 400
/** The copy's land fade, plus a frame or so. */
const CLOSE_AFTER_LANDING_MS = TIMING.landFadeMs + 20
const CLOSE_AFTER_FADE_MS = 20
/** Every overlay is destroyed this long after it was shown, whatever happens. */
export const APPSHOT_OVERLAY_CAP_MS = 1000
const COPY_MAX_WIDTH = 1600

/** Focus-less, click-through, no taskbar or Alt+Tab entry (`toolbar`: WS_EX_TOOLWINDOW); shown only with showInactive. */
export const APPSHOT_OVERLAY_WINDOW_OPTIONS = {
  show: false,
  frame: false,
  transparent: true,
  backgroundColor: '#00000000',
  hasShadow: false,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  fullscreenable: false,
  focusable: false,
  skipTaskbar: true,
  type: 'toolbar',
  alwaysOnTop: true,
  webPreferences: {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    devTools: false,
    backgroundThrottling: false,
    spellcheck: false
  }
} as const

export type AppshotOverlayWindowOptions = typeof APPSHOT_OVERLAY_WINDOW_OPTIONS & OverlayRect

/** The part of a BrowserWindow an overlay uses. */
export interface OverlayWindow {
  isDestroyed(): boolean
  destroy(): void
  showInactive(): void
  getNativeWindowHandle(): Buffer
  setAlwaysOnTop(flag: boolean, level: 'screen-saver'): void
  setIgnoreMouseEvents(ignore: boolean): void
  loadURL(url: string): Promise<void>
  webContents: {
    executeJavaScript(code: string): Promise<unknown>
    setWindowOpenHandler(handler: () => { action: 'deny' }): void
    on(event: 'will-navigate', listener: (event: { preventDefault(): void }) => void): unknown
    on(event: 'render-process-gone', listener: () => void): unknown
  }
}

/** The Hermes window the appshot lands in. */
export interface OverlayHost {
  isDestroyed(): boolean
  getBounds(): OverlayRect
  getContentBounds(): OverlayRect
  webContents: { getZoomFactor(): number }
  once(event: 'closed', listener: () => void): unknown
  removeListener(event: 'closed', listener: () => void): unknown
}

export interface AppshotOverlayDeps {
  createWindow(options: AppshotOverlayWindowOptions): OverlayWindow
  /**
   * Asks for no Windows open transition (a fade and a scale) on a new, still hidden window: it would
   * distort the flash. Fire and forget: pre-warmed at the chord or as the grab starts, the window is
   * shown some 35 ms later at the earliest, ample for the answer. A late answer only lets the
   * transition play.
   */
  stillWindow?(window: OverlayWindow): void
  screen: {
    getAllDisplays(): OverlayDisplay[]
    /** Electron's `screen.screenToDipRect(null, rect)`. */
    screenToDipRect(rect: OverlayRect): OverlayRect
    /** Calls `listener` on any display added, removed or changed; returns the unsubscribe. */
    onChange(listener: () => void): () => void
  }
  /** `systemPreferences.getAnimationSettings().shouldRenderRichAnimation`: false under Windows' "Animation effects" off. */
  animationsEnabled(): boolean
  /** The captured PNG as a JPEG `data:` URL at most `maxWidth` wide; null when it does not decode. Never persisted or logged. */
  encodeImage(png: Uint8Array, maxWidth: number): string | null
  /** Epoch ms: the overlay pages share this clock through `performance.timeOrigin`. */
  now(): number
  log(line: string): void
  timers?: { set(callback: () => void, ms: number): unknown; clear(handle: unknown): void }
}

export interface AppshotOverlay {
  /** Hidden overlay windows for a captured window, loading the page so showing them later costs nothing. */
  prewarm(id: string, owner: number, bounds: unknown, host: OverlayHost): void
  /**
   * Shows the overlays and starts the flash; null when nothing is shown. The promise never rejects:
   * true once every overlay has painted the flash's first frame, false at once when one failed or
   * the overlays went away before that.
   */
  play(id: string, owner: number, png: Uint8Array | undefined): Promise<boolean> | null
  /** How the raise ended: only `front` waits for a landing. */
  outcome(id: string, result: AppshotPresentation): void
  /** The renderer's slot rect (CSS px): starts the flight, or null when it cannot land. */
  land(id: string, owner: number, rect: unknown): AppshotLanding | null
  /** Destroys the overlays (of `id` only, when given). */
  cancel(id?: string): void
}

interface Layer {
  win: OverlayWindow
  origin: OverlayRect
  loaded: Promise<void>
}

interface Session {
  id: string
  owner: number
  host: OverlayHost
  source: OverlayRect
  layers: Layer[]
  phase: 'warm' | 'flash' | 'fly' | 'fade'
  t0: number
  outcome?: AppshotPresentation
  timers: unknown[]
  cleanups: (() => void)[]
  failed: boolean
}

const defaultTimers = {
  set: (callback: () => void, ms: number) => {
    const handle = setTimeout(callback, ms)
    handle.unref?.()

    return handle
  },
  clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export function createAppshotOverlay(deps: AppshotOverlayDeps): AppshotOverlay {
  const timers = deps.timers ?? defaultTimers
  let session: Session | undefined

  const end = (current = session) => {
    if (!current || session !== current) {
      return
    }

    session = undefined
    current.timers.forEach(timers.clear)
    current.cleanups.forEach(cleanup => cleanup())
    current.layers.forEach(({ win }) => {
      if (!win.isDestroyed()) {
        win.destroy()
      }
    })
  }

  // One bounded line per appshot: the reason only.
  const fail = (current: Session | undefined, reason: string) => {
    if (!current || session !== current) {
      return
    }

    if (!current.failed) {
      current.failed = true
      deps.log(`appshot overlay: ${reason}`)
    }

    end(current)
  }

  const after = (current: Session, ms: number, callback: () => void) => {
    current.timers.push(timers.set(callback, Math.max(0, ms)))
  }

  const send = <K extends keyof AppshotOverlayPage>(current: Session, method: K, plan: (layer: Layer) => Parameters<AppshotOverlayPage[K]>[0]) => {
    return current.layers.map(layer => {
      const code = `window.appshotOverlay.${method}(${JSON.stringify(plan(layer))})`

      return layer.loaded
        .then(() => (session === current && !layer.win.isDestroyed() ? layer.win.webContents.executeJavaScript(code) : undefined))
        .catch(() => fail(current, 'script'))
    })
  }

  const spawn = (current: Session, origin: OverlayRect) => {
    const win = deps.createWindow({ ...APPSHOT_OVERLAY_WINDOW_OPTIONS, ...origin })
    // Owned from here on: a later throw still destroys it.
    const layer: Layer = { win, origin, loaded: Promise.resolve() }
    current.layers.push(layer)
    deps.stillWindow?.(win)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setIgnoreMouseEvents(true)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', event => event.preventDefault())
    win.webContents.on('render-process-gone', () => fail(current, 'renderer gone'))
    layer.loaded = win.loadURL(APPSHOT_OVERLAY_URL)
    layer.loaded.catch(() => fail(current, 'load'))
  }

  const fade = (current: Session) => {
    if (session !== current || current.phase !== 'flash') {
      return
    }

    current.phase = 'fade'
    const now = deps.now()
    const at = Math.max(now, current.t0 + TIMING.flashEndMs)
    void send(current, 'fade', () => ({ start: current.t0, at }))
    after(current, at - now + TIMING.fadeMs + CLOSE_AFTER_FADE_MS, () => end(current))
  }

  const owns = (current: Session | undefined, id: string, owner?: number): current is Session =>
    Boolean(current && current.id === id && (owner === undefined || current.owner === owner))

  return {
    prewarm(id, owner, bounds, host) {
      end()

      try {
        if (!deps.animationsEnabled() || host.isDestroyed()) {
          return
        }

        const source = sourceRectToDip(bounds, deps.screen.screenToDipRect)
        const displays = source ? displaysToCover(deps.screen.getAllDisplays(), [source, host.getBounds()]) : []

        if (!source || displays.length === 0) {
          return
        }

        const current: Session = { id, owner, host, source, layers: [], phase: 'warm', t0: 0, timers: [], cleanups: [], failed: false }
        session = current
        const close = () => end(current)
        current.cleanups.push(deps.screen.onChange(close))
        host.once('closed', close)
        current.cleanups.push(() => host.removeListener('closed', close))
        displays.forEach(display => spawn(current, display.bounds))
      } catch {
        fail(session, 'prewarm')
      }
    },

    play(id, owner, png) {
      const current = session

      if (!owns(current, id, owner) || current.phase !== 'warm') {
        return null
      }

      try {
        const image = png && !current.host.isDestroyed() ? deps.encodeImage(png, Math.min(COPY_MAX_WIDTH, Math.round(current.source.width))) : null

        if (!image) {
          end(current)

          return null
        }

        current.layers.forEach(({ win }) => win.showInactive())
        current.t0 = deps.now()
        current.phase = 'flash'
        const painted = Promise.withResolvers<boolean>()
        // Every failure ends the session, and a page that is gone may never answer.
        current.cleanups.push(() => painted.resolve(false))
        const flashes = send(current, 'flash', layer => ({ start: current.t0, source: toDisplayLocal(current.source, layer.origin), image }))
        void Promise.all(flashes).then(() => painted.resolve(true))
        after(current, APPSHOT_OVERLAY_CAP_MS, () => end(current))
        after(current, LAND_DEADLINE_MS, () => fade(current))

        return painted.promise
      } catch {
        fail(current, 'show')

        return null
      }
    },

    outcome(id, result) {
      const current = session

      if (!owns(current, id) || current.phase === 'warm' || current.outcome !== undefined) {
        return
      }

      current.outcome = result

      if (result !== 'front') {
        fade(current)
      }
    },

    land(id, owner, rect) {
      const current = session

      if (!owns(current, id, owner) || current.outcome !== 'front' || current.phase !== 'flash') {
        return null
      }

      try {
        const { host } = current
        const slot = host.isDestroyed() ? null : slotRectToScreen(rect, host.getContentBounds(), host.webContents.getZoomFactor())

        if (!slot) {
          return null
        }

        current.phase = 'fly'
        const now = deps.now()
        const at = Math.max(now, current.t0 + TIMING.flashEndMs)
        const lands = at + TIMING.flightMs
        void send(current, 'fly', layer => ({ start: current.t0, at, slot: toDisplayLocal(slot, layer.origin) }))
        after(current, lands - now + CLOSE_AFTER_LANDING_MS, () => end(current))

        return { landsInMs: lands - now }
      } catch {
        fail(current, 'land')

        return null
      }
    },

    cancel(id) {
      if (id === undefined || owns(session, id)) {
        end()
      }
    }
  }
}
