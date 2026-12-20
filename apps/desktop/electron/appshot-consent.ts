import {
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  type IpcMain,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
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
  loadURL(url: string): Promise<void>
  once(event: 'blur' | 'closed' | 'ready-to-show', listener: () => void): unknown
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

// The renderer's card sits in transparent padding (room for its own shadow), Quick Entry style.
const WIDTH = 420
const HEIGHT = 264
const TIMEOUT_MS = 30_000
/** Allow once / Always allow ignore clicks and Enter this long after the show, as browser permission prompts do. */
export const APPSHOT_ARM_MS = 500

const PROMPT_CHANNEL = 'hermes:screenshot:prompt'
const DECIDE_CHANNEL = 'hermes:screenshot:decide'

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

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
    const width = Math.min(WIDTH, area.width)
    const height = Math.min(HEIGHT, area.height)

    // Centered over the target, a little below its top edge, always on the work area.
    const window = new Window({
      width,
      height,
      x: Math.round(clamp(dip.x + (dip.width - width) / 2, area.x, area.x + area.width - width)),
      y: Math.round(clamp(dip.y + 32, area.y, area.y + area.height - height)),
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

      ipc.handle(PROMPT_CHANNEL, event => (fromPrompt(event) ? prompt : null))
      ipc.on(DECIDE_CHANNEL, decide)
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
      window.once('ready-to-show', () => {
        if (!answered) {
          window.show()
          armTimer = setTimeout(() => {
            armed = true
          }, APPSHOT_ARM_MS)
        }
      })
      void window.loadURL(url.href).catch(cancel)
    })
  }
}
