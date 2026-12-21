import { dirname, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { ConsentEvent, ScreenshotWindow } from './command-screenshot-types'
import { NativeGestureMonitor, type NativeGestureOptions, type NativeGestureStatus } from './native-gesture-monitor'

export interface CommandScreenshotCapture extends ScreenshotWindow {
  type: 'capture'
}

export type CommandScreenshotStatus = NativeGestureStatus

/** The helper's answer to a raise line (RaiseGate in command-screenshot-monitor-win.cs). */
type RaisedReason = 'ok' | 'stale' | 'window' | 'refused'

/** `timeout`: no answer in time; `unavailable`: nothing was sent (not Windows, or no ready helper). */
export type NativeRaiseResult = RaisedReason | 'timeout' | 'unavailable'

type HelperMessage =
  | CommandScreenshotCapture
  | { type: 'consent'; event: ConsentEvent }
  | { type: 'raised'; reason: RaisedReason }

const CONSENT_EVENTS: ReadonlySet<unknown> = new Set<ConsentEvent>(['key', 'outside', 'away'])
const RAISED_REASONS: ReadonlySet<unknown> = new Set<RaisedReason>(['ok', 'stale', 'window', 'refused'])

interface MonitorOptions extends NativeGestureOptions {
  appPath?: string
  platform?: NodeJS.Platform
}

export function resolveCommandScreenshotMonitorPath(
  appPath = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  platform: NodeJS.Platform = process.platform
): string {
  const file = `dist/native/command-screenshot-monitor${platform === 'win32' ? '.exe' : ''}`

  // Executables cannot run inside ASAR. dist/** is already explicitly unpacked.
  return (platform === 'win32' ? win32.resolve : resolve)(appPath, file).replace(/\.asar(?=[/\\])/g, '.asar.unpacked')
}

function parseMessage(message: Record<string, unknown>): HelperMessage | null {
  if (message.type === 'consent') {
    return CONSENT_EVENTS.has(message.event) ? { type: 'consent', event: message.event as ConsentEvent } : null
  }

  if (message.type === 'raised') {
    const { ok, reason } = message

    return typeof ok === 'boolean' && RAISED_REASONS.has(reason) && ok === (reason === 'ok')
      ? { type: 'raised', reason: reason as RaisedReason }
      : null
  }

  return parseCapture(message)
}

function parseCapture(message: Record<string, unknown>): CommandScreenshotCapture | null {
  if (message.type !== 'capture') {
    return null
  }

  const { windowId, width, height } = message

  if (
    typeof windowId !== 'number' ||
    !Number.isInteger(windowId) ||
    windowId <= 0 ||
    windowId > 0xffffffff ||
    typeof width !== 'number' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== 'number' ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    return null
  }

  if (!windowsFieldsValid(message)) {
    return null
  }

  const { app, chord, pid, ownerPid, process, x, y } = message

  return {
    type: 'capture',
    windowId,
    width,
    height,
    ...(chord === 'alt' || chord === 'ctrl' ? { chord } : {}),
    ...(typeof pid === 'number' ? { pid } : {}),
    ...(typeof ownerPid === 'number' ? { ownerPid } : {}),
    ...(typeof process === 'string' ? { process: process.toLowerCase() } : {}),
    ...(isAppName(app) ? { app } : {}),
    ...(typeof x === 'number' && typeof y === 'number' ? { bounds: { x, y, width, height } } : {})
  }
}

const PROCESS_NAME = /^[\w .-]{1,260}$/
const APP_NAME_MAX = 128
const CONTROL_CHAR = /\p{Cc}/u

// Only a label: a bad one is dropped on its own and never rejects the capture.
const isAppName = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= APP_NAME_MAX && /\S/.test(value) && !CONTROL_CHAR.test(value)

const isWindowHandle = (value: number) => Number.isInteger(value) && value > 0 && value <= 0xffffffff

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

// The Windows helper's optional fields. A malformed one rejects the whole
// capture: main's sensitive-app check must never see a dropped process.
function windowsFieldsValid({ chord, pid, ownerPid, process, x, y, width, height }: Record<string, unknown>): boolean {
  const rectSent = x !== undefined || y !== undefined

  return (
    (chord === undefined || chord === 'alt' || chord === 'ctrl') &&
    (pid === undefined || (isInteger(pid) && pid > 0 && pid <= 0xffffffff)) &&
    (ownerPid === undefined || (isInteger(ownerPid) && ownerPid > 0 && ownerPid <= 0xffffffff)) &&
    (process === undefined || (typeof process === 'string' && PROCESS_NAME.test(process))) &&
    (!rectSent || (isInteger(x) && isInteger(y) && isInteger(width) && isInteger(height)))
  )
}

/** Own one passive native monitor. Call stop() before app quit or disabling the gesture. */
export class CommandScreenshotMonitor {
  private readonly monitor: NativeGestureMonitor<HelperMessage>
  private consent: { onEvent: (event: ConsentEvent) => void } | undefined
  private raising: { settle: (result: NativeRaiseResult) => void } | undefined

  constructor(private readonly options: MonitorOptions = {}) {
    this.monitor = new NativeGestureMonitor({
      ...options,
      path: resolveCommandScreenshotMonitorPath(options.appPath, options.platform),
      parseGesture: parseMessage
    })
  }

  /** Only explicit user intent may pass requestPermission=true (opens the macOS prompt; Windows ignores it). */
  start(
    onCapture: (capture: CommandScreenshotCapture) => void,
    onStatus: (status: CommandScreenshotStatus) => void,
    requestPermission = false
  ): void {
    this.stop()

    const platform = this.options.platform ?? process.platform

    if (platform !== 'darwin' && platform !== 'win32') {
      onStatus({ type: 'error', code: 'unavailable' })

      return
    }

    this.monitor.start(
      message => {
        if (message.type === 'consent') {
          this.consent?.onEvent(message.event)
        } else if (message.type === 'raised') {
          this.raising?.settle(message.reason)
        } else {
          onCapture(message)
        }
      },
      onStatus,
      requestPermission
    )
  }

  stop(): void {
    this.monitor.stop()
  }

  /**
   * Windows: while the sensitive-app prompt (`prompt`, its HWND) is up over `target`, the
   * helper reports content-free events for an unfocused prompt (see ConsentWatch in
   * command-screenshot-monitor-win.cs). One watch at a time; a new one replaces the last.
   * Returns the stop. Nothing is sent to the macOS helper, or when no helper is ready.
   */
  watchConsent(prompt: number, target: number, onEvent: (event: ConsentEvent) => void): () => void {
    const platform = this.options.platform ?? process.platform

    if (platform !== 'win32' || !isWindowHandle(prompt) || !isWindowHandle(target) || prompt === target) {
      return () => undefined
    }

    if (!this.monitor.send(`watch ${prompt} ${target}`)) {
      return () => undefined
    }

    const watch = { onEvent }
    this.consent = watch

    return () => {
      if (this.consent !== watch) {
        return
      }

      this.consent = undefined
      this.monitor.send('unwatch')
    }
  }

  /**
   * Windows: asks the resident helper to bring `hwnd` (Hermes's own window, owned by `pid`) to
   * the foreground. The helper honours it only shortly after the person's own chord, once per
   * chord (RaiseGate in command-screenshot-monitor-win.cs). One raise at a time: a newer one
   * settles the last as `timeout`. Nothing is sent to the macOS helper.
   */
  raise(hwnd: number, pid: number, timeoutMs = 250): Promise<NativeRaiseResult> {
    const platform = this.options.platform ?? process.platform

    if (platform !== 'win32' || !isWindowHandle(hwnd) || !isWindowHandle(pid)) {
      return Promise.resolve('unavailable')
    }

    this.raising?.settle('timeout')

    if (!this.monitor.send(`raise ${hwnd} ${pid}`)) {
      return Promise.resolve('unavailable')
    }

    return new Promise(resolve => {
      const raising = {
        settle: (result: NativeRaiseResult) => {
          clearTimeout(timer)

          if (this.raising === raising) {
            this.raising = undefined
          }

          resolve(result)
        }
      }

      const timer = setTimeout(() => raising.settle('timeout'), timeoutMs)
      this.raising = raising
    })
  }
}
