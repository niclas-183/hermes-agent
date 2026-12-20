import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { app, BrowserWindow, desktopCapturer, ipcMain, shell, systemPreferences } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'

import { createScreenshotCapture } from './command-screenshot-capture'
import { CommandScreenshotMonitor } from './command-screenshot-monitor'
import {
  extractWindowText,
  resolveCommandScreenshotTextPath,
  toScreenshotTextResult,
  type WindowTextResult,
  windowTextSkipLog
} from './command-screenshot-text'
import type { ScreenshotChord, ScreenshotStatus, ScreenshotTextResult } from './command-screenshot-types'
import { sendToEveryWindow } from './presence'
// Shared with the Quick Entry window picker.
import { captureSelectedWindow } from './quick-entry-capture-win32'

// A text read is offered for one renderer read shortly after its gesture, then dropped.
const TEXT_JOB_TTL_MS = 10_000
const TEXT_JOBS_MAX = 4

/** Device-local, opt-in native gesture. No renderer can request an arbitrary screenshot. */
export function installCommandScreenshot({
  rendererUrl,
  log,
  platform = process.platform
}: {
  rendererUrl: string
  /** desktop.log: window-text skips, never the text. */
  log: (line: string) => void
  /** The OS whose gesture and capture path to install; tests pass one instead of faking `process.platform`. */
  platform?: NodeJS.Platform
}): () => void {
  const mac = platform === 'darwin'
  const windows = platform === 'win32'

  if (!mac && !windows) {
    return () => undefined
  }

  const configPath = path.join(app.getPath('userData'), 'screenshot.json')
  const expectedUrl = new URL(rendererUrl)
  const monitor = new CommandScreenshotMonitor({ appPath: app.getAppPath() })
  const textHelperPath = resolveCommandScreenshotTextPath(app.getAppPath())
  // Windows has no screen-capture consent gate for desktopCapturer.
  const hasScreenPermission = () => !mac || systemPreferences.getMediaAccessStatus('screen') === 'granted'

  // Windows: one window, not a full-size thumbnail of every window (a multi-second main-process stall).
  const capture = createScreenshotCapture(
    windows
      ? { captureWindow: captureSelectedWindow, hasScreenPermission }
      : { getSources: options => desktopCapturer.getSources(options), hasScreenPermission }
  )

  const recipients = new Map<number, () => void>()
  let lastRecipient: BrowserWindow | null = null
  let enabled = false
  let chord: ScreenshotChord = 'alt'
  let includeText = false
  let monitorState: ScreenshotStatus['state'] = 'disabled'
  let disposed = false
  let generation = 0
  // Window text runs beside the image capture, keyed by its requestId; nothing on the image path awaits it.
  const textJobs = new Map<string, { owner: number; promise: Promise<WindowTextResult> }>()
  let textGeneration = 0

  try {
    const saved = JSON.parse(readFileSync(configPath, 'utf8'))
    enabled = saved.enabled === true
    chord = saved.chord === 'ctrl' ? 'ctrl' : 'alt'
    includeText = saved.includeText === true
  } catch {
    // Missing or malformed device preference must never opt the user in.
  }

  const clearTextJobs = () => {
    textGeneration += 1
    textJobs.clear()
  }

  const clearCaptures = () => {
    capture.clear()
    clearTextJobs()
  }

  const startTextJob = (requestId: string, owner: number, windowId: number) => {
    // Oldest first: Map keeps insertion order.
    for (const id of textJobs.keys()) {
      if (textJobs.size < TEXT_JOBS_MAX) {
        break
      }

      textJobs.delete(id)
    }

    const promise = extractWindowText({ windowId, helperPath: textHelperPath })
    textJobs.set(requestId, { owner, promise })
    // Text nobody fetches leaves main's memory on its own; requestIds are never reused.
    setTimeout(() => textJobs.delete(requestId), TEXT_JOB_TTL_MS).unref?.()
    void promise.then(result => {
      const line = windowTextSkipLog(result)

      if (line) {
        log(line)
      }
    })
  }

  const save = (next: { enabled: boolean; chord: ScreenshotChord; includeText: boolean }) => {
    mkdirSync(path.dirname(configPath), { recursive: true })
    writeFileSync(`${configPath}.tmp`, JSON.stringify(next), { mode: 0o600 })
    renameSync(`${configPath}.tmp`, configPath)
  }

  const status = (): ScreenshotStatus => ({
    enabled,
    state: !enabled
      ? 'disabled'
      : monitorState === 'ready' && !hasScreenPermission()
        ? 'screen-permission'
        : monitorState,
    ...(windows ? { chord, includeText } : {})
  })

  const trustedWindow = (event: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | null => {
    const win = BrowserWindow.fromWebContents(event.sender)

    if (!win || win.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
      return null
    }

    try {
      const url = new URL(event.senderFrame.url)

      return url.protocol === expectedUrl.protocol &&
        url.host === expectedUrl.host &&
        url.pathname === expectedUrl.pathname
        ? win
        : null
    } catch {
      return null
    }
  }

  const publish = () => {
    sendToEveryWindow(BrowserWindow.getAllWindows(), 'hermes:screenshot:status', status())
  }

  const start = (requestPermission = false) => {
    const current = ++generation
    monitor.start(
      window => {
        if (disposed || !enabled || current !== generation) {
          return
        }

        // Hermes's own window is never a capture target; on Windows the helper
        // reports both chords and the setting picks one without a restart. A
        // Windows capture without a pid cannot prove it is not Hermes's own.
        if (window.pid === process.pid || (windows && (window.pid === undefined || window.chord !== chord))) {
          return
        }

        // Retain the last Hermes chat window when another application takes focus.
        // Closing it cancels this destination; never silently pick another chat.
        const focused = BrowserWindow.getFocusedWindow()
        const recipient = focused && recipients.has(focused.webContents.id) ? focused : lastRecipient

        if (!recipient || recipient.isDestroyed() || !recipients.has(recipient.webContents.id)) {
          return
        }

        const requestId = capture.request(recipient.webContents.id, window)

        if (requestId) {
          recipient.webContents.send('hermes:screenshot:request', requestId)

          // Opt-in only: with window text off, no helper is spawned at all.
          if (windows && includeText) {
            startTextJob(requestId, recipient.webContents.id, window.windowId)
          }
        }
      },
      result => {
        if (disposed || current !== generation) {
          return
        }

        monitorState =
          result.type === 'error'
            ? result.code === 'permission-required'
              ? 'input-permission'
              : 'unavailable'
            : result.type === 'stopped'
              ? 'disabled'
              : result.type
        publish()
      },
      requestPermission
    )
  }

  const onFocus = (_event: unknown, win: BrowserWindow) => {
    if (recipients.has(win.webContents.id)) {
      lastRecipient = win
    }
  }

  const onSubscribe = (event: IpcMainEvent, subscribed: unknown) => {
    const win = trustedWindow(event)

    if (!win) {
      return
    }

    if (subscribed === true) {
      if (!recipients.has(event.sender.id)) {
        const id = event.sender.id

        const onDestroyed = () => {
          recipients.delete(id)

          if (lastRecipient === win) {
            lastRecipient = null
          }
        }

        event.sender.once('destroyed', onDestroyed)
        recipients.set(id, () => event.sender.removeListener('destroyed', onDestroyed))
      }

      if (!lastRecipient || BrowserWindow.getFocusedWindow() === win) {
        lastRecipient = win
      }
    } else if (subscribed === false) {
      recipients.get(event.sender.id)?.()
      recipients.delete(event.sender.id)

      if (lastRecipient === win) {
        lastRecipient = null
      }
    }
  }

  const channels: string[] = []

  const handle = (name: string, callback: (event: IpcMainInvokeEvent, value: unknown) => unknown) => {
    const channel = `hermes:screenshot:${name}`
    channels.push(channel)
    ipcMain.handle(channel, async (event, value) => {
      if (!trustedWindow(event)) {
        throw new Error('Screenshot request from an untrusted frame')
      }

      return callback(event, value)
    })
  }

  handle('settings:get', () => status())
  handle('settings:set', async (_event, value) => {
    if (typeof value !== 'boolean') {
      throw new Error('Screenshot setting must be a boolean')
    }

    // Persist first: a failed authoritative write must not leave a live monitor.
    save({ enabled: value, chord, includeText })
    enabled = value
    generation += 1
    clearCaptures()
    monitor.stop()

    if (enabled) {
      start(true)

      if (mac && !hasScreenPermission()) {
        // Zero-size thumbnails skip content capture and may never request TCC
        // consent. Request the smallest thumbnail only on explicit opt-in;
        // discard it rather than retaining or attaching permission-probe pixels.
        await desktopCapturer
          .getSources({ types: ['window'], thumbnailSize: { width: 1, height: 1 }, fetchWindowIcons: false })
          .catch(() => undefined)
      }
    } else {
      monitorState = 'disabled'
    }

    publish()

    return status()
  })
  handle('settings:chord', (_event, value) => {
    if (value !== 'alt' && value !== 'ctrl') {
      throw new Error('Screenshot chord must be alt or ctrl')
    }

    // The helper reports both chords; main filters, so no restart is needed.
    save({ enabled, chord: value, includeText })
    chord = value
    publish()

    return status()
  })
  handle('settings:text', (_event, value) => {
    if (!windows) {
      throw new Error('Screenshot window text is Windows-only')
    }

    if (typeof value !== 'boolean') {
      throw new Error('Screenshot window text setting must be a boolean')
    }

    save({ enabled, chord, includeText: value })
    includeText = value

    if (!value) {
      clearTextJobs()
    }

    publish()

    return status()
  })
  handle('capture', async (event, requestId) => {
    const result = await capture.take(event.sender.id, requestId)

    if (result.ok === false && result.reason === 'screen-permission') {
      publish()
    }

    return result
  })
  handle('text', async (event, requestId): Promise<ScreenshotTextResult> => {
    const job = typeof requestId === 'string' ? textJobs.get(requestId) : undefined

    // Another window cannot read, or burn, this gesture's text.
    if (!job || job.owner !== event.sender.id) {
      return { ok: false, reason: 'disabled' }
    }

    textJobs.delete(requestId as string)
    const current = textGeneration
    // Already bounded: extractWindowText kills the helper at its deadline and never rejects.
    const result = await job.promise

    return current === textGeneration ? toScreenshotTextResult(result) : { ok: false, reason: 'disabled' }
  })
  handle('permission', async (_event, kind) => {
    if (!mac) {
      throw new Error('Screenshot permissions are macOS-only')
    }

    const pane = kind === 'input' ? 'Privacy_ListenEvent' : kind === 'screen' ? 'Privacy_ScreenCapture' : null

    if (!pane) {
      throw new Error('Unknown screenshot permission')
    }

    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
  })
  ipcMain.on('hermes:screenshot:subscribe', onSubscribe)
  app.on('browser-window-focus', onFocus)

  const dispose = () => {
    disposed = true
    clearCaptures()
    monitor.stop()
    recipients.forEach(unsubscribe => unsubscribe())
    recipients.clear()
    lastRecipient = null
    channels.forEach(channel => ipcMain.removeHandler(channel))
    ipcMain.removeListener('hermes:screenshot:subscribe', onSubscribe)
    app.removeListener('browser-window-focus', onFocus)
    app.removeListener('will-quit', dispose)
  }

  app.once('will-quit', dispose)

  if (enabled) {
    start()
  }

  return dispose
}
