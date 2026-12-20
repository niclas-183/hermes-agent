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

/** `disabled` also covers an unknown, expired or already-read request. */
export type ScreenshotTextResult =
  | { ok: true; text: string; app: string; truncated: boolean }
  | { ok: false; reason: 'denied'; app: string }
  | { ok: false; reason: 'disabled' | 'empty' | 'unavailable' }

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
