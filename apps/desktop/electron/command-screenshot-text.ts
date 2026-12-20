import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import { dirname, resolve, win32 } from 'node:path'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

import type { ScreenshotTextResult } from './command-screenshot-types'

/**
 * Apps whose window text is never read: password managers and the Windows
 * credential, sign-in and UAC prompts. This list is the single authority: it
 * is passed to the helper as `--deny`, and a result naming one of these
 * processes is treated as denied even if it carried text (a stale helper).
 */
export const WINDOW_TEXT_DENIED_PROCESSES: readonly string[] = [
  '1password.exe',
  'bitwarden.exe',
  'keepass.exe',
  'keepassxc.exe',
  'dashlane.exe',
  'lastpass.exe',
  'credentialuibroker.exe',
  'logonui.exe',
  'consent.exe'
]

export function isWindowTextDenied(process: string): boolean {
  return WINDOW_TEXT_DENIED_PROCESSES.includes(process.toLowerCase())
}

export type WindowTextUnavailableReason =
  | 'no-window'
  | 'elevated'
  | 'frame-host'
  | 'uia-error'
  | 'timeout'
  | 'helper-error'

export type WindowTextResult =
  | {
      status: 'ok'
      process: string
      app: string
      text: string
      truncated: boolean
      partial: boolean
      source: 'text-pattern' | 'tree' | 'mixed'
    }
  | { status: 'denied'; process: string; app: string }
  | { status: 'empty'; process: string; app: string }
  | { status: 'unavailable'; reason: WindowTextUnavailableReason; process?: string }

const HELPER_REASONS: readonly WindowTextUnavailableReason[] = [
  'no-window',
  'elevated',
  'frame-host',
  'uia-error',
  'timeout'
]
const SOURCES = ['text-pattern', 'tree', 'mixed'] as const
const NAME_MAX = 260

export function resolveCommandScreenshotTextPath(
  appPath = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  platform: NodeJS.Platform = process.platform
): string {
  // Executables cannot run inside ASAR. dist/** is already explicitly unpacked.
  return (platform === 'win32' ? win32.resolve : resolve)(appPath, 'dist/native/command-screenshot-text.exe').replace(
    /\.asar(?=[/\\])/g,
    '.asar.unpacked'
  )
}

const unavailable = (reason: WindowTextUnavailableReason): WindowTextResult => ({ status: 'unavailable', reason })

const shortString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= NAME_MAX

// The helper reports a lowercase file name; an app name falls back to its stem.
const appFor = (process: string, app: unknown) => (shortString(app) ? app : process.replace(/\.exe$/i, ''))

function parseKnown(message: Record<string, unknown>): WindowTextResult | null {
  const { status, reason } = message
  const process = shortString(message.process) ? message.process.toLowerCase() : null

  if (status === 'unavailable') {
    return HELPER_REASONS.includes(reason as WindowTextUnavailableReason)
      ? { status, reason: reason as WindowTextUnavailableReason, ...(process ? { process } : {}) }
      : null
  }

  if (!process) {
    return null
  }

  if (status === 'denied' || status === 'empty') {
    return { status, process, app: appFor(process, message.app) }
  }

  const { text, truncated, partial, source } = message

  if (
    status !== 'ok' ||
    typeof text !== 'string' ||
    typeof truncated !== 'boolean' ||
    typeof partial !== 'boolean' ||
    !SOURCES.includes(source as (typeof SOURCES)[number])
  ) {
    return null
  }

  return text.trim()
    ? {
        status,
        process,
        app: appFor(process, message.app),
        text,
        truncated,
        partial,
        source: source as (typeof SOURCES)[number]
      }
    : { status: 'empty', process, app: appFor(process, message.app) }
}

/** One JSON line from the helper; anything else is unavailable. A denied process always wins. */
export function parseWindowTextResult(stdout: string): WindowTextResult {
  let value: unknown

  try {
    value = JSON.parse(stdout.trim())
  } catch {
    return unavailable('helper-error')
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return unavailable('helper-error')
  }

  const result = parseKnown(value as Record<string, unknown>)

  if (!result) {
    return unavailable('helper-error')
  }

  if (result.status !== 'denied' && result.process && isWindowTextDenied(result.process)) {
    return { status: 'denied', process: result.process, app: appFor(result.process, 'app' in result ? result.app : '') }
  }

  return result
}

interface TextHelperChild extends EventEmitter {
  stdout: Readable | null
  kill(signal?: NodeJS.Signals): boolean
}

export interface ExtractWindowTextOptions {
  windowId: number
  helperPath: string
  spawn?: (command: string, args: string[], options: SpawnOptions) => TextHelperChild
  timeoutMs?: number
  maxChars?: number
}

// The helper gets the whole budget but this margin, so it can report a partial read before the kill.
const HELPER_MARGIN_MS = 500

/**
 * Run the per-gesture helper once. Never rejects: a spawn failure, oversized
 * or malformed output, or a helper still running at `timeoutMs` (killed)
 * resolves unavailable. Truncated text ends with a visible marker line.
 */
export function extractWindowText({
  windowId,
  helperPath,
  spawn = nodeSpawn,
  timeoutMs = 2000,
  maxChars = 200_000
}: ExtractWindowTextOptions): Promise<WindowTextResult> {
  return new Promise(resolveResult => {
    // Every char may be a six-byte \uXXXX escape.
    const limit = maxChars * 6 + 64 * 1024
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    let child: TextHelperChild | undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (result: WindowTextResult, kill = false) => {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(timer)

      if (kill) {
        child?.kill()
      }

      resolveResult(result)
    }

    const args = [
      '--dump-text',
      String(windowId),
      '--max-chars',
      String(maxChars),
      '--timeout-ms',
      String(Math.max(100, timeoutMs - HELPER_MARGIN_MS)),
      '--deny',
      WINDOW_TEXT_DENIED_PROCESSES.join(',')
    ]

    try {
      child = spawn(helperPath, args, { stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true })
    } catch {
      finish(unavailable('helper-error'))

      return
    }

    timer = setTimeout(() => finish(unavailable('timeout'), true), timeoutMs)
    timer.unref?.()
    child.on('error', () => finish(unavailable('helper-error'), true))
    child.stdout?.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buffer.length

      if (size > limit) {
        finish(unavailable('helper-error'), true)

        return
      }

      chunks.push(buffer)
    })
    child.once('close', () => {
      const result = parseWindowTextResult(Buffer.concat(chunks).toString('utf8'))

      finish(
        result.status === 'ok' && result.truncated
          ? {
              ...result,
              text: `${result.text}\n\n[Truncated by Hermes: the window had more than ${maxChars.toLocaleString('en-US')} characters of text.]`
            }
          : result
      )
    })

    if (!child.stdout) {
      finish(unavailable('helper-error'), true)
    }
  })
}

/** What the renderer may learn: the text, or why there is none. Never the process path. */
export function toScreenshotTextResult(result: WindowTextResult): ScreenshotTextResult {
  switch (result.status) {
    case 'ok':
      return { ok: true, text: result.text, app: result.app, truncated: result.truncated }
    case 'denied':
      return { ok: false, reason: 'denied', app: result.app }
    case 'empty':
      return { ok: false, reason: 'empty' }
    case 'unavailable':
      return { ok: false, reason: 'unavailable' }
  }
}

/** A desktop.log line for every skipped read; the text itself is never logged. */
export function windowTextSkipLog(result: WindowTextResult): string | null {
  switch (result.status) {
    case 'ok':
      return null
    case 'denied':
      return `[screenshot] window text skipped: ${result.process} is on the privacy list`
    case 'empty':
      return `[screenshot] window text empty for ${result.process}`
    case 'unavailable':
      return `[screenshot] window text unavailable (${result.reason})${result.process ? ` for ${result.process}` : ''}`
  }
}
