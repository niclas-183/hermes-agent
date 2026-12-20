import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { DisplayMediaRequestHandlerHandlerRequest, Streams } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CommandScreenshotCapture } from './command-screenshot-monitor'

const electron = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  window: null as unknown,
  onCapture: null as null | ((capture: CommandScreenshotCapture) => void),
  getSources: vi.fn(),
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
  CommandScreenshotMonitor: class {
    start(onCapture: (capture: CommandScreenshotCapture) => void) {
      electron.onCapture = onCapture
    }
    stop() {}
  }
}))

import { installCommandScreenshot } from './command-screenshot'

const rendererUrl = 'http://127.0.0.1:5173/index.html'
const png = new Uint8Array([137, 80, 78, 71])
let cleanup: (() => void) | undefined

function installOnWindows() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hermes-screenshot-'))
  writeFileSync(path.join(dir, 'screenshot.json'), JSON.stringify({ enabled: true, chord: 'alt' }))
  electron.userData = dir
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })

  try {
    const dispose = installCommandScreenshot({ rendererUrl })
    cleanup = () => {
      dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
}

afterEach(() => {
  cleanup?.()
  cleanup = undefined
  electron.onCapture = null
  electron.window = null
  vi.clearAllMocks()
})

describe('Windows screenshot gesture', () => {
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

    const gesture = { type: 'capture', windowId: 42, width: 3440, height: 1440, chord: 'alt' } as const
    electron.onCapture!({ ...gesture, pid: process.pid })
    electron.onCapture!(gesture)
    electron.onCapture!({ ...gesture, pid: process.pid + 1, chord: 'ctrl' })
    expect(sender.send).not.toHaveBeenCalled()

    electron.onCapture!({ ...gesture, pid: process.pid + 1 })
    expect(sender.send).toHaveBeenCalledExactlyOnceWith('hermes:screenshot:request', expect.any(String))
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
