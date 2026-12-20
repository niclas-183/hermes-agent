/**
 * The model-facing text of a screenshot's window read (an "appshot"): a plain
 * header naming the window, then its text. English, stable and parseable on
 * purpose (never translated): `parseAppshotText` reads back exactly what
 * `formatAppshotText` wrote.
 *
 *   [Appshot]
 *   App: Helium (helium.exe)
 *   Window: YouTube - Helium
 *   URL: youtube.com/watch?v=abc
 *   Note: ...            (only when the body is nearly empty)
 *   ---
 *   <body text>
 */
import {
  SCREENSHOT_TEXT_MAX_CHARS,
  type ScreenshotWindowContext
} from '../../electron/command-screenshot-types'

export interface AppshotText {
  context: ScreenshotWindowContext
  text: string
  truncated: boolean
}

const HEADER = '[Appshot]'
const SEPARATOR = '---'
// Below this many characters of body the screenshot is the real content.
const NOTE_BELOW_CHARS = 200

const PAGE_NOTE =
  'Full page text was not available from this app; the screenshot shows the visible part. If the URL is public, it can be fetched, or a matching connector or tool can be used.'

const WINDOW_NOTE = 'Full window text was not available from this app; the screenshot shows the visible part.'

const TRUNCATED_SUFFIX = `\n\n[Truncated by Hermes: the window had more than ${SCREENSHOT_TEXT_MAX_CHARS.toLocaleString('en-US')} characters of text.]`

const APP_LINE = /^(.*) \((.*)\)$/

// Each header field is one line, with no bidi control that could reorder how it reads.
const oneLine = (value: string) =>
  value
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ')
    .trim()

export interface FormatAppshotOptions {
  /** The person removed the window text themselves: the empty body is their choice, so no note explains it. */
  textRemoved?: boolean
}

export function formatAppshotText(
  { context, text, truncated }: AppshotText,
  { textRemoved = false }: FormatAppshotOptions = {}
): string {
  const title = oneLine(context.title)
  const url = oneLine(context.url ?? '')
  const lines = [HEADER, `App: ${oneLine(context.app)} (${oneLine(context.process)})`]

  if (title) {
    lines.push(`Window: ${title}`)
  }

  if (url) {
    lines.push(`URL: ${url}`)
  }

  if (!textRemoved && text.trim().length < NOTE_BELOW_CHARS) {
    lines.push(`Note: ${url ? PAGE_NOTE : WINDOW_NOTE}`)
  }

  lines.push(SEPARATOR, truncated ? `${text}${TRUNCATED_SUFFIX}` : text)

  return lines.join('\n')
}

type HeaderField = (value: string, context: Partial<ScreenshotWindowContext>) => boolean

const HEADER_FIELDS: Record<string, HeaderField> = {
  'App: ': (value, context) => {
    const match = APP_LINE.exec(value)

    if (!match) {
      return false
    }

    context.app = match[1]
    context.process = match[2]

    return true
  },
  'Window: ': (value, context) => {
    context.title = value

    return true
  },
  'URL: ': (value, context) => {
    context.url = value

    return true
  },
  // Derived from the body on every format; nothing to read back.
  'Note: ': () => true
}

function readHeaderLine(line: string, context: Partial<ScreenshotWindowContext>): boolean {
  const prefix = Object.keys(HEADER_FIELDS).find(key => line.startsWith(key))

  return prefix !== undefined && HEADER_FIELDS[prefix]!(line.slice(prefix.length), context)
}

/** The inverse of `formatAppshotText`; null for any other content. */
export function parseAppshotText(content: string): AppshotText | null {
  const end = content.indexOf(`\n${SEPARATOR}\n`)

  if (!content.startsWith(`${HEADER}\n`) || end < 0) {
    return null
  }

  const context: Partial<ScreenshotWindowContext> = {}

  for (const line of content.slice(HEADER.length + 1, end).split('\n')) {
    if (!readHeaderLine(line, context)) {
      return null
    }
  }

  if (context.app === undefined || context.process === undefined) {
    return null
  }

  const body = content.slice(end + SEPARATOR.length + 2)
  const truncated = body.endsWith(TRUNCATED_SUFFIX)

  return {
    context: {
      app: context.app,
      process: context.process,
      title: context.title ?? '',
      ...(context.url ? { url: context.url } : {})
    },
    text: truncated ? body.slice(0, -TRUNCATED_SUFFIX.length) : body,
    truncated
  }
}
