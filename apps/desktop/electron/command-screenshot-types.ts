export type ScreenshotChord = 'alt' | 'ctrl'

export interface ScreenshotStatus {
  enabled: boolean
  state: 'disabled' | 'starting' | 'ready' | 'input-permission' | 'screen-permission' | 'unavailable'
  /** Windows only: which pair of modifier keys forms the gesture. */
  chord?: ScreenshotChord
  /** Windows only: also read the window's text (UI Automation) and attach it as a removable file. */
  includeText?: boolean
}

export interface ScreenshotWindow {
  windowId: number
  width: number
  height: number
  /** Windows helper only: the chord that fired, checked against the setting in main. */
  chord?: ScreenshotChord
  /** The window owner's process id, so main can skip Hermes's own windows. */
  pid?: number
}

export type ScreenshotResult =
  { ok: true; png: Uint8Array } | { ok: false; reason: 'expired' | 'screen-permission' | 'unavailable' }

/** The most window text one read returns; beyond it the read is `truncated`. */
export const SCREENSHOT_TEXT_MAX_CHARS = 200_000

/** The captured window, as far as the read could tell. Never sent for a denied app. */
export interface ScreenshotWindowContext {
  /** Display name (the exe's FileDescription, else its stem). */
  app: string
  /** Lower-case exe name, e.g. 'helium.exe'. */
  process: string
  /** Window title, single-line, at most 512 chars; may be ''. */
  title: string
  /** Browsers only: the address bar's value as shown (it may lack a scheme). */
  url?: string
}

/**
 * `ok` whenever the window was identified and is not denied, even with no
 * readable text (`text: ''`): an elevated, UWP, text-less or slow app.
 * `disabled` also covers an unknown, expired or already-read request.
 */
export type ScreenshotTextResult =
  | {
      ok: true
      /** Title, URL and text with every credential-like value replaced by `«redacted:<label>»`; the URL has no fragment. */
      context: ScreenshotWindowContext
      text: string
      truncated: boolean
      /** How many values main redacted in the title, URL and text together. */
      redactions: number
    }
  | { ok: false; reason: 'denied'; app: string }
  | { ok: false; reason: 'disabled' | 'unavailable' }

export interface ScreenshotApi {
  getSettings(): Promise<ScreenshotStatus>
  setEnabled(enabled: boolean): Promise<ScreenshotStatus>
  setChord(chord: ScreenshotChord): Promise<ScreenshotStatus>
  setIncludeText(includeText: boolean): Promise<ScreenshotStatus>
  openPermissionSettings(kind: 'input' | 'screen'): Promise<void>
  onStatus(callback: (status: ScreenshotStatus) => void): () => void
  onRequest(callback: (requestId: string) => void): () => void
  capture(requestId: string): Promise<ScreenshotResult>
  /** The gesture window's text, read in parallel with the image; single use. */
  captureText(requestId: string): Promise<ScreenshotTextResult>
}
