import { dirname, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { ScreenshotWindow } from './command-screenshot-types'
import { NativeGestureMonitor, type NativeGestureOptions, type NativeGestureStatus } from './native-gesture-monitor'

export interface CommandScreenshotCapture extends ScreenshotWindow {
  type: 'capture'
}

export type CommandScreenshotStatus = NativeGestureStatus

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

  const { chord, pid, ownerPid, process, x, y } = message

  return {
    type: 'capture',
    windowId,
    width,
    height,
    ...(chord === 'alt' || chord === 'ctrl' ? { chord } : {}),
    ...(typeof pid === 'number' ? { pid } : {}),
    ...(typeof ownerPid === 'number' ? { ownerPid } : {}),
    ...(typeof process === 'string' ? { process: process.toLowerCase() } : {}),
    ...(typeof x === 'number' && typeof y === 'number' ? { bounds: { x, y, width, height } } : {})
  }
}

const PROCESS_NAME = /^[\w .-]{1,260}$/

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
  private readonly monitor: NativeGestureMonitor<CommandScreenshotCapture>

  constructor(private readonly options: MonitorOptions = {}) {
    this.monitor = new NativeGestureMonitor({
      ...options,
      path: resolveCommandScreenshotMonitorPath(options.appPath, options.platform),
      parseGesture: parseCapture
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

    this.monitor.start(onCapture, onStatus, requestPermission)
  }

  stop(): void {
    this.monitor.stop()
  }
}
