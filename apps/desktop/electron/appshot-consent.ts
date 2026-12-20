import { BrowserWindow, ipcMain, type IpcMainEvent, screen } from 'electron'

import type { AppshotDecision, AppshotPrompt, ScreenshotBounds } from './command-screenshot-types'

// Only the new window's main frame may answer its own one-shot question. Never
// put a process name, title or captured content in a URL or notification.
export function confirmAppshot(
  rendererUrl: string,
  preload: string,
  bounds: ScreenshotBounds,
  prompt: AppshotPrompt,
  signal: AbortSignal
) {
  const target = screen.screenToDipRect(null, bounds)
  const area = screen.getDisplayMatching(target).workArea
  // The renderer's card sits in transparent padding (room for its own shadow), Quick Entry style.
  const width = Math.min(420, area.width)
  const height = Math.min(264, area.height)
  const window = new BrowserWindow({
    width,
    height,
    x: Math.round(Math.max(area.x, Math.min(target.x + (target.width - width) / 2, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(target.y + 32, area.y + area.height - height))),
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
    const cancel = () => finish('cancel')
    const timer = setTimeout(cancel, 30_000)
    let answered = false
    function finish(decision: AppshotDecision) {
      if (answered) {return}
      answered = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      ipcMain.removeListener('hermes:screenshot:decide', decide)
      ipcMain.removeHandler('hermes:screenshot:prompt')
      if (!window.isDestroyed()) {window.destroy()}
      resolve(decision)
    }
    function decide(event: IpcMainEvent, choice: unknown) {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame) {return}
      finish(window.isFocused() && (choice === 'once' || choice === 'always') ? choice : 'cancel')
    }
    ipcMain.handle('hermes:screenshot:prompt', event =>
      event.sender === contents && event.senderFrame === contents.mainFrame ? prompt : null
    )
    ipcMain.on('hermes:screenshot:decide', decide)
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
      if (!answered) {window.show()}
    })
    void window.loadURL(url.href).catch(cancel)
  })
}
