/**
 * Bringing Hermes forward after an appshot (Windows). The one sanctioned exception to
 * "Hermes never takes the foreground" (window-focus-policy.ts): only when the person chose
 * "Bring Hermes forward", and the native raise only within APPSHOT_RAISE_WINDOW_MS of their
 * own chord. Windows' foreground lock refuses a background process's show()/focus(), so the
 * resident helper raises the window (RaiseGate and Raise in command-screenshot-monitor-win.cs).
 * When Hermes is still not in front shortly after, the appshot falls back to the background
 * path: a taskbar flash, and the renderer's "attached" notice.
 */
import type { Event, Input, WebContents } from 'electron'

import type { NativeRaiseResult } from './command-screenshot-monitor'
import type { AppshotOptions, AppshotPresentation } from './command-screenshot-types'

/** How long after the chord the helper honours a raise; RaiseGate.WindowMs agrees. */
export const APPSHOT_RAISE_WINDOW_MS = 3000
const FOCUS_CHECK_MS = 300
const FOCUS_POLL_MS = 30
const FLASH_MS = 2000
const HELD_KEY_MS = 3000

/** The part of a BrowserWindow the raise touches. */
export interface RaiseWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
  isFocused(): boolean
  flashFrame(flag: boolean): void
}

export interface AppshotRaise {
  win: RaiseWindow
  after: AppshotOptions['after']
  /** When main saw the gesture's chord (ms, same clock as `now`); undefined when unknown. */
  chordAt: number | undefined
  now: number
  /** The window's native handle and Hermes's pid, for the helper's ownership check. */
  handle: number
  pid: number
  /** Undefined where there is no native raise (not Windows). */
  nativeRaise?: (hwnd: number, pid: number) => Promise<NativeRaiseResult>
  sleep?: (ms: number) => Promise<void>
  /** One bounded line per fallback: the reason only, never a title or handle. */
  log: (line: string) => void
}

/** The native raise runs only for "Bring Hermes forward", and only right after the person's own chord. */
export function mayRaiseForAppshot(after: AppshotOptions['after'], chordAt: number | undefined, now: number): boolean {
  return after === 'forward' && chordAt !== undefined && now >= chordAt && now - chordAt <= APPSHOT_RAISE_WINDOW_MS
}

const MODIFIERS: ReadonlySet<string> = new Set(['Alt', 'AltGraph', 'Control', 'Meta', 'Shift'])

/**
 * The custom shortcut's own key may still be down when Hermes comes forward, and its repeats must not type or send
 * anything there. Until it is let go, or for HELD_KEY_MS when that happened before Hermes could see it, no repeat
 * reaches the page; a new press does.
 */
export function ignoreHeldKey(contents: Pick<WebContents, 'on' | 'removeListener'>) {
  const onInput = (event: Pick<Event, 'preventDefault'>, input: Pick<Input, 'type' | 'key' | 'isAutoRepeat'>) => {
    if (input.type === 'keyDown' && input.isAutoRepeat) {
      event.preventDefault()
    } else if (input.type === 'keyUp' && !MODIFIERS.has(input.key)) {
      stop()
    }
  }

  const timer = setTimeout(() => stop(), HELD_KEY_MS)
  timer.unref?.()

  const stop = () => {
    clearTimeout(timer)
    contents.removeListener('before-input-event', onInput)
  }

  contents.on('before-input-event', onInput)
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function flash(win: RaiseWindow) {
  win.flashFrame(true)
  setTimeout(() => {
    if (!win.isDestroyed()) {
      win.flashFrame(false)
    }
  }, FLASH_MS).unref?.()
}

/** `front` when Hermes is focused, `background` when it flashed instead, false when the window is gone. */
export async function raiseForAppshot({
  win,
  after,
  chordAt,
  now,
  handle,
  pid,
  nativeRaise,
  sleep = wait,
  log
}: AppshotRaise): Promise<AppshotPresentation> {
  if (win.isDestroyed()) {
    return false
  }

  if (after === 'background') {
    flash(win)

    return 'background'
  }

  if (win.isMinimized()) {
    win.restore()
  }

  win.show()
  let native: NativeRaiseResult | undefined

  // Outside the window (a long sensitive-app prompt) Hermes holds the foreground right itself
  // when the person just clicked its prompt; anything else stays the background path.
  if (nativeRaise && mayRaiseForAppshot(after, chordAt, now)) {
    native = await nativeRaise(handle, pid)

    if (win.isDestroyed()) {
      return false
    }
  }

  win.focus()

  for (let waited = 0; ; waited += FOCUS_POLL_MS) {
    if (win.isDestroyed()) {
      return false
    }

    if (win.isFocused()) {
      return 'front'
    }

    if (waited >= FOCUS_CHECK_MS) {
      break
    }

    await sleep(FOCUS_POLL_MS)
  }

  flash(win)
  log(`appshot raise: ${native && native !== 'ok' ? native : 'not-foreground'}`)

  return 'background'
}
