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

import type { AppshotDecision, AppshotPrompt, ScreenshotWindow } from './command-screenshot-types'

interface ConsentWindow {
  readonly webContents: BrowserWindow['webContents']
  isDestroyed(): boolean
  isFocused(): boolean
  show(): void
  hide(): void
  destroy(): void
  setBounds(bounds: Partial<Rectangle>): void
  loadURL(url: string): Promise<void>
  once(event: 'blur' | 'closed', listener: () => void): unknown
}

export interface ConsentDependencies {
  BrowserWindow: new (options: BrowserWindowConstructorOptions) => ConsentWindow
  ipcMain: Pick<IpcMain, 'handle' | 'on' | 'removeHandler' | 'removeListener'>
  screen: Pick<Screen, 'screenToDipRect' | 'getDisplayMatching'>
}

export type AppshotConfirm = (
  rendererUrl: string,
  preload: string,
  target: ScreenshotWindow,
  prompt: AppshotPrompt,
  signal: AbortSignal
) => Promise<AppshotDecision>

// The window's largest size; the renderer's card is fitted inside it before the first show.
const MAX_WIDTH = 420
const MAX_HEIGHT = 264
const TIMEOUT_MS = 30_000
/** Allow once / Always allow ignore clicks and Enter this long after the show, as browser permission prompts do. */
export const APPSHOT_ARM_MS = 500

const PROMPT_CHANNEL = 'hermes:screenshot:prompt'
const DECIDE_CHANNEL = 'hermes:screenshot:decide'
const FIT_CHANNEL = 'hermes:screenshot:fit'

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

/**
 * The sensitive-app question in its own frameless window, anchored over the target. Only that
 * window's main frame may answer its one-shot question. Never put a process name, title or
 * captured content in a URL or notification. Every end hides the window before destroying it, so
 * Windows hands the foreground back to the target before main verifies it is in front.
 */
export function createAppshotConsent(dependencies: Partial<ConsentDependencies> = {}): AppshotConfirm {
  const {
    BrowserWindow: Window = BrowserWindow,
    ipcMain: ipc = ipcMain,
    screen: displays = screen
  } = dependencies

  return (rendererUrl, preload, target, prompt, signal) => {
    if (!target.bounds || signal.aborted) {
      return Promise.resolve('cancel')
    }

    const dip = displays.screenToDipRect(null, target.bounds)
    const area = displays.getDisplayMatching(dip).workArea
    const maxWidth = Math.min(MAX_WIDTH, area.width)
    const maxHeight = Math.min(MAX_HEIGHT, area.height)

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

    return new Promise<AppshotDecision>(resolve => {
      let answered = false
      let shown = false
      let armed = false
      let armTimer: ReturnType<typeof setTimeout> | undefined
      const cancel = () => finish('cancel')
      const timer = setTimeout(cancel, TIMEOUT_MS)

      const fromPrompt = (event: IpcMainEvent | IpcMainInvokeEvent) =>
        !answered && event.sender === contents && event.senderFrame === contents.mainFrame

      function finish(decision: AppshotDecision) {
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

        if (!window.isDestroyed()) {
          // Hidden first, the foreground goes back to the window that had it before (the target);
          // destroying a visible window lets Windows pick any window.
          window.hide()
          window.destroy()
        }

        resolve(decision)
      }

      function decide(event: IpcMainEvent, choice: unknown) {
        if (!fromPrompt(event)) {
          return
        }

        if (choice !== 'once' && choice !== 'always') {
          return cancel()
        }

        // Too soon after the show: ignored, not cancelled, and the prompt stays.
        if (!armed) {
          return
        }

        finish(window.isFocused() ? choice : 'cancel')
      }

      // The renderer's card size: fit the window to it (no transparent padding over the target)
      // and show it. Only once, before the first show.
      function fit(event: IpcMainEvent, size: unknown) {
        if (!fromPrompt(event) || shown) {
          return
        }

        const { width, height } = (size && typeof size === 'object' ? size : {}) as Record<string, unknown>

        if (!positive(width) || !positive(height)) {
          return cancel()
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
      }

      ipc.handle(PROMPT_CHANNEL, event => (fromPrompt(event) ? prompt : null))
      ipc.on(DECIDE_CHANNEL, decide)
      ipc.on(FIT_CHANNEL, fit)
      signal.addEventListener('abort', cancel, { once: true })
      contents.on('will-navigate', event => {
        event.preventDefault()
        cancel()
      })
      contents.on('before-input-event', (event, input) => {
        if (input.key === 'Escape') {
          event.preventDefault()
          cancel()
        }
      })
      window.once('blur', cancel)
      window.once('closed', cancel)
      void window.loadURL(url.href).catch(cancel)
    })
  }
}
