import { dirname, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

import { GRAB_FAILURES, type GrabMessage } from './appshot-grab'
import type { GrabPolicy } from './appshot-policy'
import { WINDOW_GUARD_ARGS } from './command-screenshot-text'
import type { ConsentEvent, ScreenshotTrigger, ScreenshotWindow, WindowGuard } from './command-screenshot-types'
import { NativeGestureMonitor, type NativeGestureOptions, type NativeGestureStatus } from './native-gesture-monitor'

export interface CommandScreenshotCapture extends ScreenshotWindow {
  type: 'capture'
  /**
   * Windows: the early-grab gate's answer (GrabGate in command-screenshot-monitor-win.cs). `allowed`:
   * the helper is grabbing the window now and names it on grab line `seq`; `consent`: main's own path
   * decides; `protected`: the same, for a window whose app blocks screenshots, which main refuses; `skip`: not
   * the chord the person set, or Hermes's own window, which main ignores. `gen` is the policy the gate used
   * (0: none). All three or none.
   */
  gate?: 'allowed' | 'consent' | 'protected' | 'skip'
  gen?: number
  seq?: number
  /** Windows: the chord key's time and this line's, in nanoseconds of `process.hrtime.bigint()`'s clock. */
  inputNs?: number
  lineNs?: number
}

export type CommandScreenshotStatus = NativeGestureStatus

/** The helper's answer to a raise line (RaiseGate in command-screenshot-monitor-win.cs). */
type RaisedReason = 'ok' | 'stale' | 'window' | 'refused'

/** `timeout`: no answer in time; `unavailable`: nothing was sent (not Windows, or no ready helper). */
export type NativeRaiseResult = RaisedReason | 'timeout' | 'unavailable'

/** The helper's answer to a still line (StillWindow in command-screenshot-monitor-win.cs): `ok`, `window`, or the failing HRESULT. */
export type StillCode = 'ok' | 'window' | `0x${string}`

type HelperMessage =
  | CommandScreenshotCapture
  | GrabMessage
  | { type: 'consent'; event: ConsentEvent }
  | { type: 'raised'; reason: RaisedReason }
  | { type: 'still'; code: StillCode }

const CONSENT_EVENTS: ReadonlySet<unknown> = new Set<ConsentEvent>(['key', 'outside', 'away'])
const RAISED_REASONS: ReadonlySet<unknown> = new Set<RaisedReason>(['ok', 'stale', 'window', 'refused'])
const STILL_CODE = /^(?:ok|window|0x[0-9A-F]{8})$/
const GRAB_FAILURE_CODES: ReadonlySet<unknown> = new Set(GRAB_FAILURES)
const TRIGGERS: ReadonlySet<unknown> = new Set<ScreenshotTrigger>(['alt', 'ctrl', 'custom'])
const GATES: ReadonlySet<unknown> = new Set(['allowed', 'consent', 'protected', 'skip'])
// "<32 hex>.png"; the exact form is checked where the name is joined (appshot-grab.ts).
const GRAB_NAME_MAX = 64

interface MonitorOptions extends NativeGestureOptions {
  appPath?: string
  platform?: NodeJS.Platform
  /** Windows: main's private directory the helper writes early grabs into (`--grab-dir`); none, no early grab. */
  grabDir?: string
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

  if (message.type === 'still') {
    const { ok, code } = message

    return typeof ok === 'boolean' && typeof code === 'string' && STILL_CODE.test(code) && ok === (code === 'ok')
      ? { type: 'still', code: code as StillCode }
      : null
  }

  if (message.type === 'grab') {
    return parseGrab(message)
  }

  return parseCapture(message)
}

const isNs = (value: unknown): value is number => isInteger(value) && value >= 0

// A file name or a failure code, never both, never anything else.
function parseGrab({ seq, file, failed, grabNs }: Record<string, unknown>): GrabMessage | null {
  if (!isInteger(seq) || seq <= 0) {
    return null
  }

  if (typeof file === 'string' && file.length <= GRAB_NAME_MAX && failed === undefined) {
    return { type: 'grab', seq, file, ...(isNs(grabNs) ? { grabNs } : {}) }
  }

  return file === undefined && GRAB_FAILURE_CODES.has(failed) ? { type: 'grab', seq, failed: failed as GrabMessage['failed'] } : null
}

// The gate's answer as a whole or not at all (then main's own path runs); each time on its own.
function chordFields({ gate, gen, seq, inputNs, lineNs }: Record<string, unknown>): Partial<CommandScreenshotCapture> {
  const gated = GATES.has(gate) && isInteger(gen) && gen >= 0 && isInteger(seq) && seq > 0

  return {
    ...(gated ? { gate: gate as CommandScreenshotCapture['gate'], gen, seq } : {}),
    ...(isNs(inputNs) ? { inputNs } : {}),
    ...(isNs(lineNs) ? { lineNs } : {})
  }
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

  const { app, chord, guard, pid, ownerPid, process, x, y } = message

  return {
    type: 'capture',
    windowId,
    width,
    height,
    ...(isTrigger(chord) ? { chord } : {}),
    ...(typeof pid === 'number' ? { pid } : {}),
    ...(typeof ownerPid === 'number' ? { ownerPid } : {}),
    ...(typeof process === 'string' ? { process: process.toLowerCase() } : {}),
    ...(isAppName(app) ? { app } : {}),
    ...(isGuard(guard) ? { guard } : {}),
    // Only the helper's `true`: anything else is unknown, and the checks before the capture ask Windows again.
    ...(message.protected === true ? { protected: true as const } : {}),
    ...(typeof x === 'number' && typeof y === 'number' ? { bounds: { x, y, width, height } } : {}),
    ...chordFields(message)
  }
}

const PROCESS_NAME = /^[\w .-]{1,260}$/
const APP_NAME_MAX = 128
const CONTROL_CHAR = /\p{Cc}/u

// Only a label: a bad one is dropped on its own and never rejects the capture.
const isAppName = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= APP_NAME_MAX && /\S/.test(value) && !CONTROL_CHAR.test(value)

const isTrigger = (value: unknown): value is ScreenshotTrigger => TRIGGERS.has(value)

const isGuard = (value: unknown): value is WindowGuard => value === 'password' || value === 'system'

const isWindowHandle = (value: number) => Number.isInteger(value) && value > 0 && value <= 0xffffffff

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

// The Windows helper's optional fields. A malformed one rejects the whole
// capture: main's sensitive-app check must never see a dropped process or guard.
function windowsFieldsValid(message: Record<string, unknown>): boolean {
  const { chord, guard, pid, ownerPid, process, x, y, width, height } = message
  const rectSent = x !== undefined || y !== undefined

  return (
    (chord === undefined || isTrigger(chord)) &&
    (guard === undefined || isGuard(guard)) &&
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
  private grabbed: ((grab: GrabMessage) => void) | undefined
  private stilled: ((code: StillCode) => void) | undefined

  constructor(private readonly options: MonitorOptions = {}) {
    const windows = (options.platform ?? process.platform) === 'win32'
    this.monitor = new NativeGestureMonitor({
      ...options,
      path: resolveCommandScreenshotMonitorPath(options.appPath, options.platform),
      args: windows ? [...WINDOW_GUARD_ARGS, ...(options.grabDir ? ['--grab-dir', options.grabDir] : [])] : [],
      parseGesture: parseMessage
    })
  }

  /** Windows: where grab lines go (one listener; a newer one replaces it). Returns the unsubscribe. */
  onGrab(listener: (grab: GrabMessage) => void): () => void {
    this.grabbed = listener

    return () => {
      if (this.grabbed === listener) {
        this.grabbed = undefined
      }
    }
  }

  /**
   * Windows: the early-grab gate's policy, `policy <gen>\t<chord>\t<hermesPid>\t<pending>\t<browsers>`
   * (GrabGate in command-screenshot-monitor-win.cs): the chord the person set (`custom`: neither,
   * main's own shortcut takes it, see `fire`) and Hermes's own pid, which the gate skips. Sent after every start and on every chord or options change; until the
   * helper has one, it never grabs early. False when nothing was sent.
   */
  policy(gen: number, { chord, hermesPid, pending, browsers }: GrabPolicy & { chord: ScreenshotTrigger; hermesPid: number }): boolean {
    const platform = this.options.platform ?? process.platform

    if (platform !== 'win32' || !Number.isSafeInteger(gen) || gen <= 0 || !isTrigger(chord) || !isWindowHandle(hermesPid)) {
      return false
    }

    return this.monitor.send(`policy ${gen}\t${chord}\t${hermesPid}\t${pending.join('|')}\t${browsers.join('|')}`)
  }

  /**
   * Windows: the custom shortcut was pressed. The helper takes it from there exactly as it does a chord it detected
   * itself (`Capture` in command-screenshot-monitor-win.cs), and its capture line says `custom`. False when nothing
   * was sent: no ready helper, or not Windows.
   */
  fire(): boolean {
    return (this.options.platform ?? process.platform) === 'win32' && this.monitor.send('fire')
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
        } else if (message.type === 'still') {
          this.stilled?.(message.code)
        } else if (message.type === 'grab') {
          this.grabbed?.(message)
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

  /** Windows: where the answers to `still` go (one listener; a newer one replaces it). Only the log needs them. */
  onStill(listener: (code: StillCode) => void): void {
    this.stilled = listener
  }

  /**
   * Windows: asks the resident helper to turn off Windows' open transition on `hwnd` (Hermes's own
   * window, owned by `pid`; StillWindow in command-screenshot-monitor-win.cs). Never waited for: the
   * answer goes to `onStill`. False when nothing was sent, as always to the macOS helper.
   */
  still(hwnd: number, pid: number): boolean {
    const platform = this.options.platform ?? process.platform

    return platform === 'win32' && isWindowHandle(hwnd) && isWindowHandle(pid) && this.monitor.send(`still ${hwnd} ${pid}`)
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
