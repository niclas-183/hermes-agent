export type ScreenshotChord = 'alt' | 'ctrl'
/** What takes an appshot: one of the two chords, or on Windows the person's own shortcut. */
export type ScreenshotTrigger = ScreenshotChord | 'custom'
/**
 * Why a custom shortcut could not be registered: `taken`: another app or Windows has it; `quick-entry` and `hud`:
 * Hermes's own global shortcuts; `windows-key`: Electron cannot register that key. `shortcut`: the one refused, absent when it was not one at all.
 */
export interface AppshotShortcutIssue {
  reason: 'invalid' | 'taken' | 'quick-entry' | 'hud' | 'windows-key'
  shortcut?: string
}

export type AppshotDecision = 'once' | 'always' | 'cancel'
export interface AppshotOptions {
  level: 'image' | 'info' | 'full'
  destination: 'auto' | 'current' | 'new'
  after: 'forward' | 'background'
  sensitive: string[]
  allowed: string[]
  /** The entries of `allowed` that give at most the `minimal` scope. */
  minimal: string[]
  /** Those that give at most the `info` scope; the ones on neither list give what the level says. */
  info: string[]
  /** Password managers that no longer ask, by exe. Apart from `allowed`: they never give more than the `minimal` scope. */
  allowedPasswordManagers: string[]
}
/**
 * The most an approved capture, or an always allowed entry, may carry, whatever the level: the picture and the
 * app name (`minimal`), the title and address too (`info`), or the window's text as well (`full`). The level
 * still limits it.
 */
export type AppshotScope = 'minimal' | 'info' | 'full'
/** What the person picked in the consent window: the picture and the app name, or everything at the question's level. */
export type AppshotPick = 'minimal' | 'level'
/** What the consent window resolves. `scope` counts for an Allow only; `minimal` unless the card offered the choice and the person picked everything. */
export interface AppshotAnswer {
  /** Beside the person's own: `unanswered`: it was shown, but they did not answer in time; `prompt-failed`: they never got to. */
  decision: AppshotDecision | 'unanswered' | 'prompt-failed'
  scope: AppshotPick
}
export type AppshotChange = Partial<Pick<AppshotOptions, 'level' | 'destination' | 'after'>> | { reset: true } |
  { add: string } | { remove: string } | { allow: string } | { ask: string } |
  /** `entry`: one that is always allowed. */
  { scope: { entry: string; scope: AppshotScope } }
/**
 * What main asks before anything is captured, picture included; `app` is what the card names, if anything.
 * `level`: what everything means here, so the card promises no more than it gives: the level in Settings, or
 * `info` when a stored `info` entry applies too.
 * `choice`: whether the card offers the scopes. Not at level `image`, where there is one, nor where a stored
 * `minimal` entry already decides, so that picking everything would change nothing.
 */
export type AppshotPrompt =
  /** `app`: the sensitive-list entry (an exe name or a site), which Always allow stores. */
  | { kind: 'sensitive'; app: string; level: AppshotOptions['level']; choice: boolean }
  /** A known browser whose address could not be read. `app`: its display name. There is nothing to always allow. */
  | { kind: 'unknown-site'; app: string; level: AppshotOptions['level']; choice: boolean }
  /**
   * A password manager. `app`: its exe, which Always allow stores; absent when only a name rule matched, because
   * the exe may then be a browser's, so there is no app to remember.
   */
  | { kind: 'password'; app?: string; level: AppshotOptions['level'] }
/** The most an always allowed `entry` gives. */
export const entryScope = ({ minimal, info }: AppshotOptions, entry: string): AppshotScope =>
  minimal.includes(entry) ? 'minimal' : info.includes(entry) ? 'info' : 'full'
/** Whether the question offers Always allow: only when there is an entry to remember. Main enforces what the card shows. */
export const offersAlways = (prompt: AppshotPrompt): boolean =>
  prompt.kind === 'sensitive' || (prompt.kind === 'password' && prompt.app !== undefined)
/** Whether the question offers the scopes: never for a password manager, which is always `minimal`. Main enforces it too. */
export const offersChoice = (prompt: AppshotPrompt): boolean => prompt.kind !== 'password' && prompt.choice
export type AppshotRoute = Pick<AppshotOptions, 'destination' | 'after'>
/** After an appshot: Hermes came to the `front`, or stays in the `background` (chosen, or the raise fell back); false when nothing was presented. */
export type AppshotPresentation = 'front' | 'background' | false
/** The composer's attachment slot for an appshot's landing, in CSS px (its `getBoundingClientRect()`). */
export interface AppshotSlotRect {
  x: number
  y: number
  width: number
  height: number
}
/** The capture overlay accepted the landing: its copy reaches the slot in `landsInMs`. */
export interface AppshotLanding {
  landsInMs: number
}
/** What the Windows helper saw while the sensitive-app prompt was up but not focused: a key, a click outside it, or another window in front. */
export type ConsentEvent = 'key' | 'outside' | 'away'
/** The consent card's measured size (CSS px, shadow room included), so the window fits it. */
export interface AppshotPromptSize {
  width: number
  height: number
}

export interface ScreenshotStatus {
  enabled: boolean
  state: 'disabled' | 'starting' | 'ready' | 'input-permission' | 'screen-permission' | 'unavailable'
  /** Windows only: which pair of modifier keys forms the gesture, unless `trigger` is `custom`. */
  chord?: ScreenshotChord
  /** Windows only: what takes an appshot now. While appshots are off, what would. */
  trigger?: 'chord' | 'custom'
  /** Windows only: the custom shortcut, an Electron accelerator. Kept while a chord is the trigger. */
  shortcut?: string
  /** Windows only: the custom shortcut last asked for is not in use; `trigger` says what is. */
  shortcutIssue?: AppshotShortcutIssue
  /** Presence is the Windows helper capability. */
  appshots?: AppshotOptions
  blocked?: readonly string[]
}

/**
 * A window whose text Hermes never reads: a `password` manager asks before its picture is taken, a
 * Windows sign-in, UAC or security prompt (`system`) is never captured.
 */
export type WindowGuard = 'password' | 'system'

export interface ScreenshotWindow {
  windowId: number
  width: number
  height: number
  /** Windows helper only: the chord that fired, or `custom` for main's own shortcut; checked against the setting in main. */
  chord?: ScreenshotTrigger
  /** The window owner's process id, so main can skip Hermes's own windows. */
  pid?: number
  /** Resolved app PID (different from the top-level PID for UWP). */
  ownerPid?: number
  /** Windows helper only: lower-case exe of the resolved owner (a UWP frame's hosted app); absent when unidentified. */
  process?: string
  /** Windows helper only: the resolved owner's display name (FileDescription, else the exe stem), 1..128 chars, no control chars. */
  app?: string
  /** Windows helper only: its verdict at the chord, over the title too, which it never sends; absent for an ordinary window. */
  guard?: WindowGuard
  /**
   * Windows helper only: the app keeps this window out of screenshots (its display affinity), so it is neither
   * captured nor read by any method. Absent when it does not, or when Windows could not say.
   */
  protected?: true
  /** Windows helper only: the window rect in physical screen pixels. */
  bounds?: ScreenshotBounds
}

export interface ScreenshotBounds {
  x: number
  y: number
  width: number
  height: number
}

/** What the helper's check of the target (`verifyForeground`) found; `verify-failed`: it gave no answer. */
export type VerifyResult = 'ok' | 'not-in-front' | 'protected' | 'verify-failed'

/**
 * Why a selected window's capture came to nothing, for desktop.log: `unidentified`: nobody could say whose window
 * it is, so nothing was tried; `no-source`: Windows did not list the window; `no-frame`: it was listed but gave no
 * picture; the check's own answers; the question's own ends (`AppshotAnswer`); `helper-unavailable`: the custom
 * shortcut was pressed while the Windows helper was not running; `error`: anything else that threw.
 */
export type CaptureFailure =
  | 'unidentified'
  | 'no-source'
  | 'no-frame'
  | 'timeout'
  | 'cancelled'
  | 'helper-unavailable'
  | 'error'
  | Exclude<VerifyResult, 'ok'>
  | Exclude<AppshotAnswer['decision'], AppshotDecision>

/** An app whose own setting for screenshots Hermes can name; its text is `protectedHints` in appshot-copy.ts. */
export type ProtectionHint = 'signal'

export type ScreenshotResult =
  | {
      ok: true
      png: Uint8Array
      /**
       * Windows only: the window's app, for the chip's label alone (never model-facing). Redacted as the text
       * path redacts it; absent when unidentified, or when it is a denied name nobody was asked about.
       */
      app?: string
      /** Beside `text`: the read is for app info alone, so no window text can be missing. */
      infoOnly?: true
      /**
       * Windows only: main started reading this window's text, which `captureText` hands over once done. Absent
       * for a `minimal` capture: `captureText` still names its app, but nothing is being read.
       */
      text?: true
    }
  /**
   * `expired`: the request is no longer the pending one, came too late, or was dropped by a settings change or
   * because its chat takes no appshots any more. `cancelled`: the person's own answer.
   */
  | { ok: false; reason: 'expired' | 'screen-permission' | 'cancelled' }
  /** `code`: the one desktop.log names for it, so what the person is told can be found there. */
  | { ok: false; reason: 'unavailable'; code?: CaptureFailure }
  /** The person allowed it (`app`: the list entry asked about, or the browser's name), but it was not back in front in time. */
  | { ok: false; reason: 'not-in-front'; app: string }
  /** A Windows sign-in, UAC or security prompt: never captured, not even as a picture. */
  | { ok: false; reason: 'blocked' }
  /** The app (its display name) blocks screenshots of its own window: neither captured nor read, whatever was allowed. */
  | { ok: false; reason: 'protected'; app: string; hint?: ProtectionHint }
export type ScreenshotFailure = Extract<ScreenshotResult, { ok: false }>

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
  /**
   * Browsers only: the address bar's value as shown (it may lack a scheme). In a `ScreenshotTextResult`, where the
   * bar showed only the host, the page's own address instead, cut down like a link target.
   */
  url?: string
}

export interface AppshotLink { name: string; url: string }

/**
 * `ok` whenever the window was identified and is not denied, even with no
 * readable text (`text: ''`): an elevated, UWP, text-less or slow app.
 * `disabled` also covers an unknown, expired or already-read request.
 */
export type ScreenshotTextResult =
  | {
      ok: true
      /**
       * Title, URL and text with every credential-like value replaced by `«redacted:<label>»`. The URL has no
       * fragment, nor any query the address bar did not show, except a YouTube video's id.
       */
      context: ScreenshotWindowContext
      links?: AppshotLink[]
      /** The model hears of no missing text: none was to come, or, with a `notice` for the person, it was withheld. */
      infoOnly?: true
      notice?: 'elevated' | 'unavailable'
      text: string
      truncated: boolean
      /** The read lost some of the window's text or was cut short, so `text` may lack parts of it; never for links alone. */
      partial?: true
      /** How many values main redacted in the title, URL and text together. */
      redactions: number
    }
  /** The app is on the privacy list: no title, URL or text. */
  | { ok: false; reason: 'denied'; app: string }
  /** The title, app name or URL host names a password manager or sign-in window: no title, URL or text. */
  | { ok: false; reason: 'denied-name' }
  /** `settings-changed`: an appshot setting changed first, so the read was dropped. */
  | { ok: false; reason: 'disabled' | 'settings-changed' | 'unavailable' }

export interface ScreenshotApi {
  getSettings(): Promise<ScreenshotStatus>
  setEnabled(enabled: boolean): Promise<ScreenshotStatus>
  setChord(chord: ScreenshotChord): Promise<ScreenshotStatus>
  /**
   * Windows: makes `shortcut` (an Electron accelerator) what takes an appshot, if it can be registered. Otherwise
   * nothing changes, and the status says why (`shortcutIssue`).
   */
  setShortcut(shortcut: string): Promise<ScreenshotStatus>
  /** Windows: while true, Hermes's global shortcuts let their keys through to the recorder; the window's blur ends it. */
  recordShortcut(recording: boolean): Promise<void>
  changeOptions(change: AppshotChange): Promise<ScreenshotStatus>
  prompt(): Promise<AppshotPrompt | null>
  /** `scope`: what an Allow covers; main takes a missing one as `minimal`. */
  decide(choice: AppshotDecision, scope?: AppshotPick): void
  /** The consent window only: its card's size, sent once before main shows it. */
  fit(size: AppshotPromptSize): void
  /**
   * Windows: the outcome of the presentation main started as soon as the image was ready (the flash and
   * the raise); single use, for the gesture's own window. `motion` is kept for older callers: `capture`'s counts.
   */
  present(requestId: string, motion?: boolean): Promise<AppshotPresentation>
  /** After a `front` presentation with motion: the chip thumbnail's rect, so the overlay's copy lands on it. */
  land(requestId: string, rect: AppshotSlotRect): Promise<AppshotLanding | null>
  openPermissionSettings(kind: 'input' | 'screen'): Promise<void>
  onStatus(callback: (status: ScreenshotStatus) => void): () => void
  onRequest(callback: (requestId: string, route?: AppshotRoute) => void): () => void
  /**
   * `motion`: the renderer allows motion (no `prefers-reduced-motion`); with Windows' animation effects on,
   * main then plays the capture overlay when the image is ready, without waiting for `present`.
   */
  capture(requestId: string, motion?: boolean): Promise<ScreenshotResult>
  /** The gesture window's text, read in parallel with the image; single use. */
  captureText(requestId: string): Promise<ScreenshotTextResult>
}
