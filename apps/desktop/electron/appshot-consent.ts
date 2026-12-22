import {
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  type IpcMain,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Rectangle,
  screen,
  type Screen
} from 'electron'

import {
  type AppshotAnswer,
  type AppshotPick,
  type AppshotPrompt,
  type ConsentEvent,
  offersAlways,
  offersChoice,
  type ScreenshotWindow
} from './command-screenshot-types'

/** Starts the helper's watch for an unfocused prompt (prompt and target HWNDs); returns the stop. */
export type ConsentWatch = (prompt: number, target: number, onEvent: (event: ConsentEvent) => void) => () => void

interface ConsentWindow {
  readonly webContents: BrowserWindow['webContents']
  isDestroyed(): boolean
  isFocused(): boolean
  show(): void
  hide(): void
  destroy(): void
  setBounds(bounds: Partial<Rectangle>): void
  getNativeWindowHandle(): Buffer
  loadURL(url: string): Promise<void>
  once(event: 'blur' | 'closed', listener: () => void): unknown
}

export interface ConsentDependencies {
  BrowserWindow: new (options: BrowserWindowConstructorOptions) => ConsentWindow
  ipcMain: Pick<IpcMain, 'handle' | 'on' | 'removeHandler' | 'removeListener'>
  screen: Pick<Screen, 'screenToDipRect' | 'getDisplayMatching'>
  /** Windows only: the resident helper's watch. Without it an unfocused prompt ends by its timeout. */
  watch?: ConsentWatch
}

export type AppshotConfirm = (
  rendererUrl: string,
  preload: string,
  target: ScreenshotWindow,
  prompt: AppshotPrompt,
  signal: AbortSignal
) => Promise<AppshotAnswer>

// The window's largest size; the renderer's card is fitted inside it before the first show.
const MAX_WIDTH = 420
/**
 * How tall each question's card may get: its tallest locale with a wide interface font on a work area 320 wide,
 * and a title line or two more for a long site name. A taller card scrolls.
 */
const MAX_HEIGHTS: Record<AppshotPrompt['kind'], number> = {
  sensitive: 370,
  // Also says why Hermes asks.
  'unknown-site': 400,
  // Says what is left out, and offers no choice.
  password: 340
}
const TIMEOUT_MS = 30_000
/** Allow once / Always allow ignore clicks and Enter this long after the show, as browser permission prompts do. */
export const APPSHOT_ARM_MS = 500

const PROMPT_CHANNEL = 'hermes:screenshot:prompt'
const DECIDE_CHANNEL = 'hermes:screenshot:decide'
const FIT_CHANNEL = 'hermes:screenshot:fit'

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

// HWNDs are 32-bit values, even in 64-bit processes; anything else is not a handle the helper takes.
function windowHandle(buffer: Buffer): number | null {
  const value = buffer.length >= 8 ? buffer.readBigUInt64LE(0) : buffer.length >= 4 ? BigInt(buffer.readUInt32LE(0)) : 0n

  return value > 0n && value <= 0xffffffffn ? Number(value) : null
}

/**
 * The question before a capture in its own frameless window, anchored over the target. Only that
 * window's main frame may answer its one-shot question. Never put a process name, title or
 * captured content in a URL or notification.
 *
 * Hermes is in the background when the chord fires, so the prompt often cannot take focus. It then
 * stays visible and clickable (a click focuses it and works normally), and the Windows helper's
 * watch cancels it, while it is shown and not focused, on a non-modifier key (the person went back
 * to typing), a click outside it, or another window than the target coming to the front. Focused,
 * Esc and blur cancel instead. Every end hides the window before destroying it, so Windows hands the
 * foreground back to the target before main verifies it is in front.
 */
export function createAppshotConsent(dependencies: Partial<ConsentDependencies> = {}): AppshotConfirm {
  const {
    BrowserWindow: Window = BrowserWindow,
    ipcMain: ipc = ipcMain,
    screen: displays = screen,
    watch
  } = dependencies

  return (rendererUrl, preload, target, prompt, signal) => {
    if (!target.bounds || signal.aborted) {
      return Promise.resolve({ decision: 'cancel', scope: 'minimal' })
    }

    const dip = displays.screenToDipRect(null, target.bounds)
    const area = displays.getDisplayMatching(dip).workArea
    const maxWidth = Math.min(MAX_WIDTH, area.width)
    const always = offersAlways(prompt)
    const maxHeight = Math.min(MAX_HEIGHTS[prompt.kind], area.height)

    // Centered over the target, a little below its top edge, always on the work area.
    const place = (width: number, height: number) => ({
      width,
      height,
      x: Math.round(clamp(dip.x + (dip.width - width) / 2, area.x, area.x + area.width - width)),
      y: Math.round(clamp(dip.y + 32, area.y, area.y + area.height - height))
    })

    const window = new Window({
      ...place(maxWidth, maxHeight),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      show: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true }
    })

    const url = new URL(rendererUrl)
    url.searchParams.set('win', 'appshot')
    const contents = window.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))

    return new Promise<AppshotAnswer>(resolve => {
      let answered = false
      let shown = false
      let armed = false
      let armTimer: ReturnType<typeof setTimeout> | undefined
      let stopWatch: () => void = () => undefined
      const cancel = () => finish('cancel')
      const fail = () => finish('prompt-failed')
      // Not shown by then, the page never came up: nobody left it unanswered.
      const timer = setTimeout(() => finish(shown ? 'unanswered' : 'prompt-failed'), TIMEOUT_MS)

      const fromPrompt = (event: IpcMainEvent | IpcMainInvokeEvent) =>
        !answered && event.sender === contents && event.senderFrame === contents.mainFrame

      function finish(decision: AppshotAnswer['decision'], scope: AppshotPick = 'minimal') {
        if (answered) {
          return
        }

        answered = true
        clearTimeout(timer)
        clearTimeout(armTimer)
        signal.removeEventListener('abort', cancel)
        ipc.removeListener(DECIDE_CHANNEL, decide)
        ipc.removeListener(FIT_CHANNEL, fit)
        ipc.removeHandler(PROMPT_CHANNEL)
        stopWatch()

        if (!window.isDestroyed()) {
          // Hidden first, the foreground goes back to the window that had it before (the target);
          // destroying a visible window lets Windows pick any window.
          window.hide()
          window.destroy()
        }

        resolve({ decision, scope })
      }

      function decide(event: IpcMainEvent, choice: unknown, scope: unknown) {
        if (!fromPrompt(event)) {
          return
        }

        if (choice !== 'once' && !(always && choice === 'always')) {
          return cancel()
        }

        // Too soon after the show: ignored, not cancelled, and the prompt stays.
        if (!armed) {
          return
        }

        // Everything only when the card offered it and says so; whatever else came with the answer is `minimal`.
        finish(window.isFocused() ? choice : 'cancel', scope === 'level' && offersChoice(prompt) ? 'level' : 'minimal')
      }

      // The renderer's card size: fit the window to it (no transparent padding over the target)
      // and show it. Only once, before the first show.
      function fit(event: IpcMainEvent, size: unknown) {
        if (!fromPrompt(event) || shown) {
          return
        }

        const { width, height } = (size && typeof size === 'object' ? size : {}) as Record<string, unknown>

        if (!positive(width) || !positive(height)) {
          return fail()
        }

        window.setBounds(place(Math.min(Math.ceil(width), maxWidth), Math.min(Math.ceil(height), maxHeight)))
        show()
      }

      function show() {
        shown = true
        window.show()
        armTimer = setTimeout(() => {
          armed = true
        }, APPSHOT_ARM_MS)
        const handle = watch ? windowHandle(window.getNativeWindowHandle()) : null

        if (watch && handle !== null) {
          stopWatch = watch(handle, target.windowId, onWatch)
        }
      }

      // Focused, the prompt owns its keys and its blur covers a click elsewhere.
      function onWatch() {
        if (!answered && !window.isDestroyed() && !window.isFocused()) {
          cancel()
        }
      }

      ipc.handle(PROMPT_CHANNEL, event => (fromPrompt(event) ? prompt : null))
      ipc.on(DECIDE_CHANNEL, decide)
      ipc.on(FIT_CHANNEL, fit)
      signal.addEventListener('abort', cancel, { once: true })
      contents.on('will-navigate', event => {
        event.preventDefault()
        fail()
      })
      contents.on('render-process-gone', fail)
      contents.on('before-input-event', (event, input) => {
        if (input.key === 'Escape') {
          event.preventDefault()
          cancel()
        } else if (input.isAutoRepeat && (input.key === ' ' || input.key === 'Enter')) {
          // The custom shortcut's own key, still down when the prompt took focus (Ctrl+Alt+Space): its repeats
          // must not press Cancel, which has the focus. Without a key-down here, its release presses nothing either.
          event.preventDefault()
        }
      })
      window.once('blur', cancel)
      window.once('closed', () => finish(shown ? 'cancel' : 'prompt-failed'))
      void window.loadURL(url.href).catch(fail)
    })
  }
}
