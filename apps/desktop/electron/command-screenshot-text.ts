import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import { dirname, resolve, win32 } from 'node:path'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

import {
  SCREENSHOT_TEXT_MAX_CHARS,
  type ScreenshotTextResult,
  type ScreenshotWindowContext
} from './command-screenshot-types'
import { redactSecrets, redactUrl } from './redact-secrets'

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
  'enpass.exe',
  'keeperpasswordmanager.exe',
  'lastpass.exe',
  'credentialuibroker.exe',
  'logonui.exe',
  'consent.exe'
]

export function isWindowTextDenied(process: string): boolean {
  return WINDOW_TEXT_DENIED_PROCESSES.includes(process.toLowerCase())
}

export type WindowTextUnavailableReason = 'no-window' | 'elevated' | 'frame-host' | 'timeout' | 'helper-error'

/**
 * `ok` once the helper identified the window, even with no text (a slow,
 * hung or text-less app, `partial` at its deadline). `unavailable` with a
 * context: the window is known but its text could not be read at all.
 */
export type WindowTextResult =
  | {
      status: 'ok'
      context: ScreenshotWindowContext
      text: string
      truncated: boolean
      partial: boolean
      source: 'text-pattern' | 'tree' | 'mixed' | 'none'
    }
  | { status: 'denied'; process: string; app: string }
  | { status: 'unavailable'; reason: WindowTextUnavailableReason; context?: ScreenshotWindowContext }

const HELPER_REASONS: readonly WindowTextUnavailableReason[] = ['no-window', 'elevated', 'frame-host']
const SOURCES = ['text-pattern', 'tree', 'mixed', 'none'] as const
const NAME_MAX = 260
const TITLE_MAX = 512
const URL_MAX = 2048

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

// Bidi marks, embeddings, overrides and isolates: a title or app name could reorder how a label reads.
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

// One header line each in the attachment: control and line-break chars become spaces.
const oneLine = (value: string) =>
  value
    .replace(BIDI_CONTROLS, '')
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()

// At most `max` UTF-16 units, never ending on half a surrogate pair.
const clamp = (value: string, max: number) =>
  value.length <= max ? value : value.slice(0, /[\ud800-\udbff]/.test(value[max - 1]!) ? max - 1 : max)

// The helper reports a lowercase file name; an app name falls back to its stem.
const appFor = (process: string, app: unknown) =>
  (shortString(app) && oneLine(app)) || process.replace(/\.exe$/i, '')

// A typed search (whitespace) or an over-long value is no URL, nor is one with a control or bidi character.
const urlFor = (url: unknown) =>
  typeof url === 'string' &&
  url.length <= URL_MAX &&
  // eslint-disable-next-line no-control-regex -- a control character means no URL
  /^[^\s\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]+$/.test(url)
    ? url
    : undefined

function contextFor(message: Record<string, unknown>, process: string): ScreenshotWindowContext {
  const url = urlFor(message.url)

  return {
    app: appFor(process, message.app),
    process,
    title: typeof message.title === 'string' ? clamp(oneLine(message.title), TITLE_MAX).trim() : '',
    ...(url ? { url } : {})
  }
}

function parseKnown(message: Record<string, unknown>): WindowTextResult | null {
  const { status, reason } = message
  const process = shortString(message.process) ? oneLine(message.process).toLowerCase() : null

  if (status === 'unavailable') {
    return HELPER_REASONS.includes(reason as WindowTextUnavailableReason)
      ? {
          status,
          reason: reason as WindowTextUnavailableReason,
          ...(process ? { context: contextFor(message, process) } : {})
        }
      : null
  }

  if (!process) {
    return null
  }

  if (status === 'denied') {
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

  return {
    status,
    context: contextFor(message, process),
    // Whitespace-only text is no text.
    text: text.trim() ? text : '',
    truncated,
    partial,
    source: source as (typeof SOURCES)[number]
  }
}

/** One JSON line from the helper; anything else is unavailable. A denied process always wins, with no context. */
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

  if (result.status !== 'denied' && result.context && isWindowTextDenied(result.context.process)) {
    return { status: 'denied', process: result.context.process, app: result.context.app }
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
 * resolves unavailable. The helper subtracts its own startup from its budget,
 * so it reports (partial) before this kill.
 */
export function extractWindowText({
  windowId,
  helperPath,
  spawn = nodeSpawn,
  timeoutMs = 2000,
  maxChars = SCREENSHOT_TEXT_MAX_CHARS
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
    child.once('close', () => finish(parseWindowTextResult(Buffer.concat(chunks).toString('utf8'))))

    if (!child.stdout) {
      finish(unavailable('helper-error'), true)
    }
  })
}

/**
 * A known window's read as the renderer gets it: title, URL and text redacted here, the one
 * choke point, so no credential the window showed crosses IPC. The URL also loses its fragment.
 */
function redactedRead(context: ScreenshotWindowContext, text: string, truncated: boolean): ScreenshotTextResult {
  const title = redactSecrets(context.title)
  const url = context.url === undefined ? undefined : redactUrl(context.url)
  const body = redactSecrets(text)

  return {
    ok: true,
    context: { app: context.app, process: context.process, title: title.text, ...(url?.text ? { url: url.text } : {}) },
    text: body.text,
    truncated,
    redactions: title.count + (url?.count ?? 0) + body.count
  }
}

/** What the renderer may learn: the window's context and text, or why there is none. Never the process path. */
export function toScreenshotTextResult(result: WindowTextResult): ScreenshotTextResult {
  switch (result.status) {
    case 'ok':
      return redactedRead(result.context, result.text, result.truncated)
    case 'denied':
      return { ok: false, reason: 'denied', app: result.app }
    case 'unavailable':
      // A known window still goes out with an empty body; only an unknown one is unavailable.
      return result.context ? redactedRead(result.context, '', false) : { ok: false, reason: 'unavailable' }
  }
}

/** A desktop.log line for every read without text; the text, title and URL are never logged. */
export function windowTextSkipLog(result: WindowTextResult): string | null {
  switch (result.status) {
    case 'ok':
      return result.text ? null : `[screenshot] window text empty for ${result.context.process}${result.partial ? ' (partial)' : ''}`
    case 'denied':
      return `[screenshot] window text skipped: ${result.process} is on the privacy list`
    case 'unavailable':
      return `[screenshot] window text unavailable (${result.reason})${result.context ? ` for ${result.context.process}` : ''}`
  }
}
