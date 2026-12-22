import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { app, BrowserWindow, desktopCapturer, ipcMain, nativeImage, screen, shell, systemPreferences } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'

import { type AppshotConfirm, createAppshotConsent } from './appshot-consent'
import { type AppshotGrabsDeps, createAppshotGrabs, type GrabResult } from './appshot-grab'
import { APPSHOT_OVERLAY_CAP_MS, type AppshotOverlayDeps, createAppshotOverlay } from './appshot-overlay'
import {
  alwaysAllow,
  approveAppshot,
  BROWSERS,
  changeOptions,
  grabPolicy,
  protectedFailure,
  readOptions,
  savedOptions,
  targetName,
  verifyForeground,
  windowGuard
} from './appshot-policy'
import { ignoreHeldKey, raiseForAppshot } from './appshot-raise'
import { type AppshotGlobalShortcut, createAppshotShortcut, windowsAccelerator } from './appshot-shortcut'
import { createAppshotTiming } from './appshot-timing'
import { createScreenshotCapture } from './command-screenshot-capture'
import {
  type CommandScreenshotCapture,
  CommandScreenshotMonitor,
  resolveCommandScreenshotMonitorPath
} from './command-screenshot-monitor'
import {
  extractWindowText,
  isWindowNameDenied,
  minimalRead,
  readSiteUrl,
  resolveCommandScreenshotTextPath,
  toScreenshotTextResult,
  WINDOW_TEXT_DENIED_NAMES,
  type WindowTextResult,
  windowTextSkipLog
} from './command-screenshot-text'
import {
  type AppshotOptions,
  type AppshotPresentation,
  type AppshotScope,
  type AppshotShortcutIssue,
  type CaptureFailure,
  entryScope,
  type ScreenshotChord,
  type ScreenshotFailure,
  type ScreenshotStatus,
  type ScreenshotTextResult,
  type ScreenshotTrigger,
  type ScreenshotWindow
} from './command-screenshot-types'
import { sendToEveryWindow } from './presence'
// Shared with the Quick Entry window picker.
import { captureSelectedWindow } from './quick-entry-capture-win32'
import { redactSecrets } from './redact-secrets'

// A text read is offered for one renderer read shortly after its gesture, then dropped.
const TEXT_JOB_TTL_MS = 10_000
const TEXT_JOBS_MAX = 4
/**
 * How long the raise of Hermes waits for the flash's first painted frame. Raised sooner, Hermes covers
 * the source window before the veil does. Bounded, because the flash is cosmetic: a slow page may cost
 * the raise three frames at 60 Hz, never more.
 */
const RAISE_AFTER_FLASH_MAX_MS = 50
/**
 * Chromium registers a global shortcut without MOD_NOREPEAT, so a held one fires again on every repeat. Windows'
 * keyboard settings leave about 1 s at most before the first repeat, and less between the others: only a longer gap
 * since the last firing is a new press. The cost: a second press that comes sooner is ignored.
 */
const SHORTCUT_HELD_MS = 1_100

/** Failures of the frame itself, after its target passed the last check: that it is behind another window by now did not cause them. */
const FRAME_FAILURES: ReadonlySet<CaptureFailure> = new Set(['no-frame', 'timeout', 'error'])

const DISPLAY_EVENTS = ['display-added', 'display-removed', 'display-metrics-changed'] as const

/**
 * The app name the chip shows from the image alone, under the text path's rules for an app name:
 * redacted, and none at all when it is a denied name, unless the person allowed just that (`minimalApp`).
 */
const chipAppName = ({ app, minimalApp }: Pick<ChordSeen, 'app' | 'minimalApp'>) => {
  const name = minimalApp ?? (app && !isWindowNameDenied(app) ? app : undefined)

  return name && redactSecrets(name).text
}

/** The capture overlay's Electron side; tests inject their own. */
function electronOverlayDeps(log: (line: string) => void): AppshotOverlayDeps {
  return {
    createWindow: options => new BrowserWindow(options),
    screen: {
      getAllDisplays: () => screen.getAllDisplays(),
      screenToDipRect: rect => screen.screenToDipRect(null, rect),
      onChange: listener => {
        DISPLAY_EVENTS.forEach(event => screen.on(event as 'display-added', listener))

        return () => DISPLAY_EVENTS.forEach(event => screen.removeListener(event as 'display-added', listener))
      }
    },
    animationsEnabled: () => systemPreferences.getAnimationSettings().shouldRenderRichAnimation,
    encodeImage: (png, maxWidth) => {
      const image = nativeImage.createFromBuffer(Buffer.from(png))

      if (image.isEmpty()) {
        return null
      }

      const scaled = image.getSize().width > maxWidth ? image.resize({ width: maxWidth, quality: 'good' }) : image

      return `data:image/jpeg;base64,${scaled.toJPEG(85).toString('base64')}`
    },
    now: Date.now,
    log: line => log(`[screenshot] ${line}`)
  }
}

/** An early grab's pixel size through Electron's decoder; null when it does not decode. */
function decodePng(png: Uint8Array) {
  const image = nativeImage.createFromBuffer(Buffer.from(png))

  return image.isEmpty() ? null : image.getSize()
}

/** The chord as main saw it: when (a raise is honoured only right after it), its window rect and app. */
interface ChordSeen {
  id: string
  at: number
  trigger?: ScreenshotTrigger
  /** The subscribed Hermes window the request went to: the only one `capture` accepts this id from. */
  recipient: BrowserWindow
  bounds: unknown
  browser: boolean
  app?: string
  /** The app's name, once its capture was approved for the picture and that name alone. */
  minimalApp?: string
  /** What the answered consent question was about: the list entry, else the app's name. Absent when nothing was asked. */
  asked?: string
  /** The overlay is already pre-warmed for it: at the chord (the early grab's path) or before the grab. */
  warm?: boolean
}

/** A presentation main started when the image was ready; the renderer's `present` collects it once. */
interface Presentation {
  id: string
  owner: number
  outcome: Promise<AppshotPresentation>
  collected: boolean
}

/** Device-local, opt-in native gesture. No renderer can request an arbitrary screenshot. */
export function installCommandScreenshot({
  rendererUrl,
  preload = '',
  confirm,
  verify = verifyForeground,
  log,
  globalShortcut,
  quickEntryShortcut,
  platform = process.platform,
  overlay: overlayDeps,
  decodeImage = decodePng
}: {
  rendererUrl: string
  preload?: string
  /** Defaults to the consent window, watched on Windows by the resident helper. */
  confirm?: AppshotConfirm
  verify?: typeof verifyForeground
  /** desktop.log: window-text skips, never the text. */
  log: (line: string) => void
  /** Electron's, for the custom shortcut (Windows). */
  globalShortcut: AppshotGlobalShortcut
  /** Quick Entry's shortcut while it is turned on: never an appshot's too. */
  quickEntryShortcut: () => string | null
  /** The OS whose gesture and capture path to install; tests pass one instead of faking `process.platform`. */
  platform?: NodeJS.Platform
  /** The Windows capture overlay's window, screen and image seams; defaults to Electron's. */
  overlay?: AppshotOverlayDeps
  /** Windows: an early grab's pixel size, null when it does not decode; defaults to Electron's nativeImage. */
  decodeImage?: AppshotGrabsDeps['decode']
}): () => void {
  const mac = platform === 'darwin'
  const windows = platform === 'win32'

  if (!mac && !windows) {
    return () => undefined
  }

  const configPath = path.join(app.getPath('userData'), 'screenshot.json')
  const expectedUrl = new URL(rendererUrl)
  // Windows: the resident helper grabs a window its gate allows at once, into this process's own directory.
  // Under temp, not userData: that is in the roaming profile, where screen pixels must not land.
  const grabs = windows
    ? createAppshotGrabs({ root: path.join(app.getPath('temp'), 'hermes-appshot'), decode: decodeImage })
    : undefined
  const monitor = new CommandScreenshotMonitor({ appPath: app.getAppPath(), ...(grabs ? { grabDir: grabs.dir } : {}) })
  monitor.onGrab(grab => void grabs?.arrive(grab))
  // Whether an overlay window's refused still was logged for this appshot: one line, however many displays.
  let stillLogged = false
  monitor.onStill(code => {
    if (code !== 'ok' && !stillLogged) {
      stillLogged = true
      log(`[screenshot] appshot overlay: still ${code}`)
    }
  })
  // Windows watches an unfocused prompt through the resident helper; the macOS helper never gets a line.
  const ask =
    confirm ??
    createAppshotConsent(
      windows ? { watch: (prompt, target, onEvent) => monitor.watchConsent(prompt, target, onEvent) } : {}
    )
  const textHelperPath = resolveCommandScreenshotTextPath(app.getAppPath())
  // Windows has no screen-capture consent gate for desktopCapturer.
  const hasScreenPermission = () => !mac || systemPreferences.getMediaAccessStatus('screen') === 'granted'

  // Windows: one window, not a full-size thumbnail of every window (a multi-second main-process stall).
  const capture = createScreenshotCapture(
    windows
      ? {
          captureWindow: async (...args: Parameters<typeof captureSelectedWindow>) => {
            const grab = captureSelectedWindow(...args)
            // Consent and every check are through, and the grab is asked for first: it takes long enough
            // for the page to load and for the helper's `still` answer.
            if (chordSeen && !chordSeen.warm) {prewarmOverlay(chordSeen)}
            return grab
          },
          explain: explainFailure,
          failed: logFailure,
          hasScreenPermission,
          prepare,
          verify: checkTarget
        }
      : { failed: logFailure, getSources: options => desktopCapturer.getSources(options), hasScreenPermission }
  )

  const recipients = new Map<number, () => void>()
  let lastRecipient: BrowserWindow | null = null
  let enabled = false
  let chord: ScreenshotChord = 'alt'
  // The person's choice; `activeTrigger` is what takes an appshot, a chord when the shortcut cannot be registered.
  let custom = false
  let shortcut: string | null = null
  let shortcutIssue: AppshotShortcutIssue | undefined
  let lastShortcutAt = -Infinity
  // The latest press with no helper to capture for it: its request only fetches why nothing was attached.
  let unserved: string | undefined
  let options = readOptions()
  let lifetime = new AbortController()
  // Windows only: the flash and the raise main started for the latest image.
  let presentation: Presentation | undefined
  // The latest gesture's chord as main saw it.
  let chordSeen: ChordSeen | undefined
  const overlay = windows
    ? createAppshotOverlay({
        // HWNDs carry 32 significant bits.
        stillWindow: win => void monitor.still(win.getNativeWindowHandle().readUInt32LE(0), process.pid),
        ...(overlayDeps ?? electronOverlayDeps(log))
      })
    : undefined
  // Windows: one numbers-only desktop.log line per appshot with its phase times.
  const timing = windows ? createAppshotTiming({ log, ttlMs: TEXT_JOB_TTL_MS }) : undefined
  let monitorState: ScreenshotStatus['state'] = 'disabled'
  let disposed = false
  let generation = 0
  // The early-grab policy the helper was last sent; a capture line from another one is stale.
  let policyGeneration = 1
  // A request on the early grab's path, by requestId: its grab, which `prepare` takes instead of asking.
  const earlyGrabs = new Map<string, Promise<GrabResult>>()
  // Window text runs beside the image capture, keyed by its requestId; nothing on the image path awaits it.
  // Without a promise, a settings change dropped the read before anyone came for it.
  const textJobs = new Map<string, { owner: number; scope: AppshotScope; promise: Promise<WindowTextResult> | null }>()
  let textGeneration = 0

  try {
    const saved = JSON.parse(readFileSync(configPath, 'utf8'))
    enabled = saved.enabled === true
    chord = saved.chord === 'ctrl' ? 'ctrl' : 'alt'
    shortcut = windowsAccelerator(saved.shortcut)
    custom = saved.trigger === 'custom' && shortcut !== null
    options = readOptions(saved)
  } catch {
    // Missing or malformed device preference must never opt the user in.
  }

  // The text goes at once; the job stays for its TTL, so whoever comes for it learns why it is gone.
  const clearTextJobs = () => {
    textGeneration += 1
    textJobs.forEach(job => {
      job.promise = null
    })
  }

  const clearCaptures = () => {
    lifetime.abort()
    lifetime = new AbortController()
    presentation = undefined
    chordSeen = undefined
    overlay?.cancel()
    capture.clear()
    clearTextJobs()
    earlyGrabs.clear()
    grabs?.clear()
    timing?.clear()
  }

  // The helper's early-grab gate learns every chord and options change; until a policy arrives it never grabs early.
  // A known race: when a change makes an app or site ask again, a chord in the few milliseconds before the
  // helper has read the new line is still judged by the old one, and that window's pixels can reach the private
  // grab directory; so can a chord pressed just before the change whose worker is still running (its
  // address-bar read takes up to the gate's ReadMs, then the render). `beginAppshot` sees the old generation,
  // and the file is deleted unread. Closing it would
  // take an answer from the helper before any change counts as made (a check before its write only narrows it),
  // and a change would then wait on, or fail with, a helper that is starting, hung or gone.
  const sendPolicy = () => {
    if (windows) {
      monitor.policy(policyGeneration, { ...grabPolicy(options), chord: activeTrigger(), hermesPid: process.pid })
    }
  }

  const changePolicy = () => {
    policyGeneration += 1
    sendPolicy()
  }

  const shortcutKeys = createAppshotShortcut({ globalShortcut, quickEntryShortcut, onTrigger: onShortcut })

  /** Exactly one at any time: a chord only counts while the shortcut is not registered, and the other way round. */
  function activeTrigger(): ScreenshotTrigger {
    return shortcutKeys.registered() ? 'custom' : chord
  }

  /** Holds the shortcut only while it is the choice and appshots are on. When it cannot, the chord takes over, unsaved. */
  function applyTrigger() {
    const held = windows && enabled && custom ? shortcut : null
    const reason = shortcutKeys.apply(held)
    shortcutIssue = held && reason ? { reason, shortcut: held } : undefined
  }

  /** The custom shortcut captures nothing itself: the helper takes it from here as it does a chord. */
  function onShortcut() {
    const since = Date.now() - lastShortcutAt
    lastShortcutAt = Date.now()

    if (disposed || !enabled || since < SHORTCUT_HELD_MS || monitor.fire()) {
      return
    }

    logFailure('helper-unavailable')
    const recipient = chatWindow()

    if (recipient) {
      unserved = randomUUID()
      sendRequest(recipient, unserved)
    }
  }

  function checkTarget(target: ScreenshotWindow) {
    return verify(resolveCommandScreenshotMonitorPath(app.getAppPath(), 'win32'), target)
  }

  // One line per failed capture: a fixed code, never the app, title or address. `told`: what the person hears
  // about instead, when that is not what failed.
  function logFailure(code: CaptureFailure | 'expired', told?: ScreenshotFailure['reason']) {
    log(`[screenshot] appshot capture failed: ${code}${told ? ` -> ${told}` : ''}`)
  }

  /**
   * What to tell the person about a failed capture. A code that says nothing about the window is checked against
   * it once; the capture itself is not tried again, nor any other way in. `not-in-front` says "after you allowed
   * it", so only an answered question gets it, and never a frame that failed later.
   */
  async function explainFailure(target: ScreenshotWindow, code: CaptureFailure): Promise<ScreenshotFailure> {
    const asked = chordSeen?.asked
    const found = code === 'protected' || code === 'not-in-front' ? code : await checkTarget(target)
    if (found === 'protected') {return protectedFailure(target)}
    return found === 'not-in-front' && asked && !FRAME_FAILURES.has(code) ? { ok: false, reason: found, app: asked } : { ok: false, reason: 'unavailable', code }
  }

  // The URL goes straight to the site matcher in approveAppshot and no further.
  function probeSite(target: ScreenshotWindow) {
    return readSiteUrl({ target, helperPath: textHelperPath })
  }

  // Hidden until the image is ready: creating a window never covers the one being read or captured.
  const prewarmOverlay = (seen: ChordSeen) => {
    seen.warm = true
    overlay?.prewarm(seen.id, seen.recipient.webContents.id, seen.bounds, seen.recipient)
    // Whatever becomes of the request, its hidden windows do not outlive it.
    setTimeout(() => overlay?.cancel(seen.id), TEXT_JOB_TTL_MS).unref?.()
  }

  /**
   * The chord's capture line reached main with a request for it (Windows). When the helper's gate
   * allowed it under the current policy, the helper is grabbing the window already: the text read
   * starts now (or is held to the app's name), the overlay warms up hidden, and `prepare` takes the
   * grab instead of asking.
   */
  const beginAppshot = (requestId: string, window: CommandScreenshotCapture, recipient: BrowserWindow) => {
    timing?.begin(requestId, window)
    earlyGrabs.clear()

    if (window.gate !== 'allowed' || window.seq === undefined || !grabs) {
      return
    }

    const refused = window.gen !== policyGeneration ? 'stale' : window.protected ? 'protected' : windowGuard(window) ? 'guarded' : null

    if (refused) {
      // Its grab line only deletes its file; main's own path decides, under the current policy and
      // about a protected or guarded window, which the gate never allows (a stale helper might). A stale
      // grab may be of a window that asks now: its pixels are on disk until that line comes (the race at
      // `sendPolicy`), but nothing opens the file, and a failed delete is swept when the monitor next starts.
      // A protected window is refused on that path, which logs it.
      if (refused !== 'protected') {log(`[screenshot] appshot grab: ${refused}`)}

      return
    }

    const owner = recipient.webContents.id
    timing?.mark(requestId, 'policy')
    earlyGrabs.set(requestId, grabs.expect(window.seq))

    // The gate grabs an allowed app whatever its scope, which limits the read here. By the options as they are
    // now, not by what the gate knew. (A site with a stored scope never gets here: `grabPolicy`.)
    beginText(requestId, owner, window, window.process ? entryScope(options, window.process) : 'full')

    if (chordSeen?.id === requestId) {
      prewarmOverlay(chordSeen)
    }

    setTimeout(() => earlyGrabs.delete(requestId), TEXT_JOB_TTL_MS).unref?.()
  }

  /** The settings changed or its chat takes no appshots any more: what the request had already started goes with it. */
  function dropped(request: string) {
    logFailure('expired')
    textJobs.delete(request)
    overlay?.cancel(request)
    timing?.flightDone(request)
    return { ok: false, reason: 'expired' } as const
  }

  // The early grab: its PNG, or the fallback capture with today's target check (allowed already, so no prompt).
  // None for a window whose app started to block screenshots since the gate: its text read is dropped too.
  async function takeEarly(early: Promise<GrabResult>, owner: number, target: ScreenshotWindow, request: string) {
    const { signal } = lifetime
    const grab = await early
    if (signal.aborted || !recipients.has(owner) || 'cancelled' in grab) {return dropped(request)}
    if ('png' in grab) {return grab.png}
    if (grab.code === 'protected') {
      logFailure(grab.code)
      return protectedFailure(target)
    }
    log(`[screenshot] appshot grab: ${grab.code}`)
    return 'ready' as const
  }

  async function prepare(target: ScreenshotWindow, owner: number, request: string) {
    const early = earlyGrabs.get(request)
    if (early) {
      earlyGrabs.delete(request)
      return takeEarly(early, owner, target, request)
    }
    const { signal } = lifetime
    // Consent comes before the picture, so a browser's site probe runs at every level, "image" too.
    const approval = await approveAppshot(target, options, question => ask(rendererUrl, preload,
      target, question, signal), checkTarget, probeSite)
    const { entry } = approval
    const about = entry ?? targetName(target)
    timing?.mark(request, 'policy')
    if (signal.aborted || !recipients.has(owner)) {return dropped(request)}
    if ('code' in approval) {
      logFailure(approval.code)
      if (approval.decision === 'protected') {return protectedFailure(target)}
      return approval.decision === 'not-in-front'
        ? { ok: false, reason: approval.decision, app: about } as const
        : { ok: false, reason: approval.decision, code: approval.code } as const
    }
    if (!('scope' in approval)) {return { ok: false, reason: approval.decision } as const}
    if (approval.decision === 'always' && entry) {
      const next = alwaysAllow(options, entry, approval.scope)
      save(next)
      options = next
      changePolicy()
      publish()
    }
    if (approval.asked && chordSeen?.id === request) {chordSeen.asked = about}
    beginText(request, owner, target, approval.scope)
    return 'ready' as const
  }

  /** The window's text, or what stands in for it: never more than `scope`, nor than the level. */
  const beginText = (requestId: string, owner: number, target: ScreenshotWindow, scope: AppshotScope) => {
    if (scope === 'minimal') {holdMinimal(requestId, owner, target)}
    else if (options.level !== 'image') {startTextJob(requestId, owner, target, options.level === 'info' ? 'info' : scope)}
  }

  /**
   * The person agreed to the picture and the app's name: main has both, so the text helper is not started.
   * For a password manager it would be no guard either: it judges the window by its title only when it runs,
   * up to a prompt's 30 s later, and by then the title may no longer name the vault. "Screenshot only" sends
   * no app name, so there is no read.
   */
  const holdMinimal = (requestId: string, owner: number, target: ScreenshotWindow) => {
    if (chordSeen?.id === requestId) {chordSeen.minimalApp = targetName(target)}
    if (options.level !== 'image') {holdText(requestId, owner, 'minimal', Promise.resolve(minimalRead(target)))}
  }

  const holdText = (requestId: string, owner: number, scope: AppshotScope, promise: Promise<WindowTextResult>) => {
    // Oldest first: Map keeps insertion order.
    for (const id of textJobs.keys()) {
      if (textJobs.size < TEXT_JOBS_MAX) {
        break
      }

      textJobs.delete(id)
    }

    textJobs.set(requestId, { owner, scope, promise })
    // Text nobody fetches leaves main's memory on its own; requestIds are never reused.
    setTimeout(() => textJobs.delete(requestId), TEXT_JOB_TTL_MS).unref?.()
  }

  const startTextJob = (requestId: string, owner: number, target: ScreenshotWindow, level: 'info' | 'full') => {
    const promise = extractWindowText({ windowId: target.windowId, helperPath: textHelperPath, target, level })
    holdText(requestId, owner, level, promise)
    timing?.text(requestId, promise)
    void promise.then(result => {
      const line = windowTextSkipLog(result)

      if (line && level === 'full') {
        log(line)
      }
    })
  }

  /** Everything as it is now but `next`. The person's own trigger, also while a chord stands in for the shortcut. */
  const save = (next: Partial<AppshotOptions> & { enabled?: boolean; chord?: ScreenshotChord; custom?: boolean; shortcut?: string }) => {
    const { custom: own, shortcut: keys, ...rest } = { enabled, chord, custom, shortcut, ...options, ...next }
    const trigger = { ...(own ? { trigger: 'custom' } : {}), ...(keys ? { shortcut: keys } : {}) }
    mkdirSync(path.dirname(configPath), { recursive: true })
    writeFileSync(`${configPath}.tmp`, JSON.stringify({ ...savedOptions(rest), ...trigger }), { mode: 0o600 })
    renameSync(`${configPath}.tmp`, configPath)
  }

  const status = (): ScreenshotStatus => ({
    enabled,
    state: !enabled
      ? 'disabled'
      : monitorState === 'ready' && !hasScreenPermission()
        ? 'screen-permission'
        : monitorState,
    ...(windows
      ? {
          chord,
          trigger: (enabled ? shortcutKeys.registered() : custom) ? ('custom' as const) : ('chord' as const),
          ...(shortcut ? { shortcut } : {}),
          ...(shortcutIssue ? { shortcutIssue } : {}),
          appshots: options,
          blocked: WINDOW_TEXT_DENIED_NAMES
        }
      : {})
  })

  const trustedWindow = (event: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | null => {
    const win = BrowserWindow.fromWebContents(event.sender)

    if (!win || win.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
      return null
    }

    try {
      const url = new URL(event.senderFrame.url)

      return url.protocol === expectedUrl.protocol &&
        url.host === expectedUrl.host &&
        url.pathname === expectedUrl.pathname
        ? win
        : null
    } catch {
      return null
    }
  }

  const publish = () => {
    sendToEveryWindow(BrowserWindow.getAllWindows(), 'hermes:screenshot:status', status())
  }

  // Retain the last Hermes chat window when another application takes focus.
  // Closing it cancels this destination; never silently pick another chat.
  const chatWindow = () => {
    const focused = BrowserWindow.getFocusedWindow()
    const recipient = focused && recipients.has(focused.webContents.id) ? focused : lastRecipient

    return recipient && !recipient.isDestroyed() && recipients.has(recipient.webContents.id) ? recipient : null
  }

  const sendRequest = (recipient: BrowserWindow, requestId: string) => {
    const { destination, after } = options
    recipient.webContents.send('hermes:screenshot:request', requestId, ...(windows ? [{ destination, after }] : []))
  }

  const start = (requestPermission = false) => {
    const current = ++generation
    // Before the helper may write into it: the grab directory exists and holds nothing old.
    grabs?.start()
    monitor.start(
      window => {
        if (disposed || !enabled || current !== generation) {
          return
        }

        // Hermes's own window is never a capture target; on Windows the helper
        // reports both chords (and the custom shortcut main tells it about) and the
        // setting picks one without a restart. A
        // Windows capture without a pid cannot prove it is not Hermes's own.
        if (window.pid === process.pid || window.ownerPid === process.pid || (windows && (window.pid === undefined || window.chord !== activeTrigger()))) {
          return
        }

        // The helper's gate says the same under its policy (not the set chord, or Hermes's own window): never asked about.
        if (windows && window.gate === 'skip') {
          return
        }

        const recipient = chatWindow()

        if (!recipient) {
          return
        }

        const requestId = capture.request(recipient.webContents.id, window)

        if (requestId) {
          presentation = undefined
          stillLogged = false
          overlay?.cancel()
          chordSeen = { id: requestId, at: Date.now(), trigger: window.chord, recipient, bounds: window.bounds, browser: BROWSERS.has(window.process ?? ''), app: window.app }

          if (windows) {
            beginAppshot(requestId, window, recipient)
          }

          sendRequest(recipient, requestId)
        }
      },
      result => {
        if (disposed || current !== generation) {
          return
        }

        monitorState =
          result.type === 'error'
            ? result.code === 'permission-required'
              ? 'input-permission'
              : 'unavailable'
            : result.type === 'stopped'
              ? 'disabled'
              : result.type

        // Every start, restarts included: a new helper has no policy.
        if (result.type === 'ready') {
          sendPolicy()
        }

        publish()
      },
      requestPermission
    )
  }

  const onFocus = (_event: unknown, win: BrowserWindow) => {
    if (recipients.has(win.webContents.id)) {
      lastRecipient = win
    }
  }

  const onSubscribe = (event: IpcMainEvent, subscribed: unknown) => {
    const win = trustedWindow(event)

    if (!win) {
      return
    }

    if (subscribed === true) {
      if (!recipients.has(event.sender.id)) {
        const id = event.sender.id

        const onDestroyed = () => {
          recipients.delete(id)

          if (lastRecipient === win) {
            lastRecipient = null
          }
        }

        event.sender.once('destroyed', onDestroyed)
        recipients.set(id, () => event.sender.removeListener('destroyed', onDestroyed))
      }

      if (!lastRecipient || BrowserWindow.getFocusedWindow() === win) {
        lastRecipient = win
      }
    } else if (subscribed === false) {
      recipients.get(event.sender.id)?.()
      recipients.delete(event.sender.id)

      if (lastRecipient === win) {
        lastRecipient = null
      }
    }
  }

  const channels: string[] = []

  const handle = (name: string, callback: (event: IpcMainInvokeEvent, value: unknown, extra: unknown) => unknown) => {
    const channel = `hermes:screenshot:${name}`
    channels.push(channel)
    ipcMain.handle(channel, async (event, value, extra) => {
      if (!trustedWindow(event)) {
        throw new Error('Screenshot request from an untrusted frame')
      }

      return callback(event, value, extra)
    })
  }

  handle('settings:get', () => status())
  handle('settings:set', async (_event, value) => {
    if (typeof value !== 'boolean') {
      throw new Error('Screenshot setting must be a boolean')
    }

    // Persist first: a failed authoritative write must not leave a live monitor.
    save({ enabled: value })
    enabled = value
    generation += 1
    clearCaptures()
    monitor.stop()
    applyTrigger()

    if (enabled) {
      start(true)

      if (mac && !hasScreenPermission()) {
        // Zero-size thumbnails skip content capture and may never request TCC
        // consent. Request the smallest thumbnail only on explicit opt-in;
        // discard it rather than retaining or attaching permission-probe pixels.
        await desktopCapturer
          .getSources({ types: ['window'], thumbnailSize: { width: 1, height: 1 }, fetchWindowIcons: false })
          .catch(() => undefined)
      }
    } else {
      monitorState = 'disabled'
    }

    publish()

    return status()
  })
  handle('settings:chord', (_event, value) => {
    if (value !== 'alt' && value !== 'ctrl') {
      throw new Error('Screenshot chord must be alt or ctrl')
    }

    // The helper reports both chords; main filters, so no restart is needed. Its gate learns the chord.
    save({ chord: value, custom: false })
    clearCaptures()
    chord = value
    custom = false
    applyTrigger()
    changePolicy()
    publish()

    return status()
  })
  // Hermes's own key bindings live in the page, which refuses those before it asks (screenshot-settings.tsx).
  handle('settings:shortcut', (_event, value) => {
    if (!windows || typeof value !== 'string') {
      throw new Error('Screenshot shortcut must be an accelerator, on Windows')
    }

    shortcutKeys.record(null)
    const before = activeTrigger()
    const next = windowsAccelerator(value)
    let refused = next ? shortcutKeys.refusal(next) : ('invalid' as const)

    // Turned off, nothing may be held: whether another app has it shows when appshots are turned on.
    if (next && !refused && enabled) {
      refused = shortcutKeys.apply(next)
      // What worked before goes on, and stays what is saved.
      if (refused) {applyTrigger()}
    }

    if (!next || refused) {
      shortcutIssue = { reason: refused ?? 'invalid', ...(next ? { shortcut: next } : {}) }
      if (activeTrigger() !== before) {changePolicy()}
      publish()

      return status()
    }

    try {
      save({ custom: true, shortcut: next })
    } catch (error) {
      applyTrigger()
      if (activeTrigger() !== before) {changePolicy()}
      throw error
    }

    clearCaptures()
    custom = true
    shortcut = next
    shortcutIssue = undefined
    changePolicy()
    publish()

    return status()
  })
  handle('settings:record', (event, value) => {
    if (!windows || typeof value !== 'boolean') {
      throw new Error('Screenshot shortcut recording must be a boolean, on Windows')
    }

    shortcutKeys.record(value ? trustedWindow(event) : null)
  })
  handle('settings:options', (_event, value) => {
    if (!windows) {
      throw new Error('Screenshot window text is Windows-only')
    }

    const next = changeOptions(options, value)
    save(next)
    clearCaptures()
    options = next
    changePolicy()

    publish()

    return status()
  })

  /**
   * The image is ready and allowed, whichever path made it: main starts the flash now, without
   * waiting for the renderer's `present` or for the text read, and raises Hermes under the flash's
   * first painted frame: Recording 2 shows the target raised in that frame, and the rest of the ramp
   * is the time the raise needs to report whether Hermes came forward and the composer needs to lay out.
   */
  const startPresentation = (
    id: string,
    owner: number,
    win: BrowserWindow,
    png: Uint8Array,
    motion: boolean,
    seen: ChordSeen | undefined
  ) => {
    // `prewarmOverlay` readied the overlay at the chord or before the grab; `play` shows it.
    const entry: Presentation = { id, owner, outcome: Promise.resolve(false), collected: false }
    presentation = entry

    // A newer gesture and every abort (clearCaptures) replace or drop the presentation.
    const dropped = () => {
      if (presentation === entry && recipients.has(owner) && !win.isDestroyed()) {return false}
      overlay?.cancel(id)
      timing?.flightDone(id)
      return true
    }

    const run = async (): Promise<AppshotPresentation> => {
      if (dropped()) {return false}
      const firstFrame = motion ? overlay?.play(id, owner, png) : null
      if (firstFrame) {
        timing?.mark(id, 'overlay')
        timing?.flightBy(id, APPSHOT_OVERLAY_CAP_MS)
        void firstFrame.then(painted => {
          if (painted) {timing?.mark(id, 'painted')}
        })
        // In the background nothing is raised, so nothing waits.
        if (options.after === 'forward') {
          await Promise.race([firstFrame, new Promise(resolve => setTimeout(resolve, RAISE_AFTER_FLASH_MAX_MS))])
          if (dropped()) {return false}
        }
      } else {
        overlay?.cancel(id)
        timing?.flightDone(id)
      }
      // A chord's modifiers type nothing; the shortcut's own key may still be down (Ctrl+Alt+Enter would send the draft).
      if (seen?.trigger === 'custom') {ignoreHeldKey(win.webContents)}
      // Only Windows ever has a presentation. HWNDs carry 32 significant bits.
      const presented = await raiseForAppshot({
        win,
        after: options.after,
        chordAt: seen?.at,
        now: Date.now(),
        handle: win.getNativeWindowHandle().readUInt32LE(0),
        pid: process.pid,
        nativeRaise: (hwnd, pid) => monitor.raise(hwnd, pid),
        log: line => log(`[screenshot] ${line}`)
      })
      overlay?.outcome(id, presented)
      if (presented !== 'front') {
        // No flight; the line still waits for a first frame that is on its way (it settles by the cap).
        void Promise.resolve(firstFrame).then(() => timing?.flightDone(id))
      }
      return presented
    }

    // Nobody may ever collect it: a failure is no presentation, never an unhandled rejection.
    entry.outcome = run().catch(() => {
      overlay?.cancel(id)
      return false as const
    })
    setTimeout(() => {
      if (presentation === entry) {presentation = undefined}
      overlay?.cancel(id)
    }, TEXT_JOB_TTL_MS).unref?.()
  }

  handle('capture', async (event, requestId, motion) => {
    const owner = event.sender.id

    // The person pressed the shortcut, but no helper was there to look at any window. Already logged.
    if (unserved !== undefined && requestId === unserved) {
      unserved = undefined
      return { ok: false, reason: 'unavailable', code: 'helper-unavailable' } as const
    }

    let result = await capture.take(owner, requestId, lifetime.signal)
    if (windows && typeof requestId === 'string') {
      const job = textJobs.get(requestId)
      const win = trustedWindow(event)
      if (result.ok && win) {
        const seen = chordSeen?.id === requestId ? chordSeen : undefined
        const app = seen && chipAppName(seen)
        // The chip names the app and says the text is coming from its first frame, before the read is done.
        // A minimal read is only the app's name, so no text is coming.
        result = {
          ...result,
          ...(app ? { app } : {}),
          ...(job?.scope === 'info' ? { infoOnly: true as const } : {}),
          ...(job && job.scope !== 'minimal' ? { text: true as const } : {}),
          ...(seen?.browser ? { browser: true as const } : {})
        }
        timing?.mark(requestId, 'image')
        startPresentation(requestId, owner, win, result.png, motion === true, seen)
      }
      // No image, or no trusted window left to present it in.
      else if (result.ok || result.reason !== 'expired') {
        if (job?.owner === owner) {textJobs.delete(requestId)}
        // Pre-warmed for an image that never came. (`expired` may be another window asking: not its overlay.)
        overlay?.cancel(requestId)
        // No image, so no flight: the line waits only for a read already running.
        timing?.flightDone(requestId)
      }
    }

    if (result.ok === false && result.reason === 'screen-permission') {
      publish()
    }

    return result
  })
  // Collects the presentation main started: once, by the gesture's own window.
  handle('present', (event, id) => {
    const pending = presentation
    if (!pending || pending.id !== id || pending.owner !== event.sender.id || pending.collected) {return false}
    pending.collected = true
    return pending.outcome
  })
  // Only after a `front` presentation, from its own window, once: the overlay maps and checks the rect.
  handle('land', (event, id, rect) => {
    if (typeof id !== 'string') {return null}
    if (presentation?.id === id && presentation.owner === event.sender.id) {timing?.mark(id, 'slot')}
    const landing = overlay?.land(id, event.sender.id, rect) ?? null
    if (landing) {timing?.landed(id, landing.landsInMs)}
    return landing
  })
  handle('text', async (event, requestId): Promise<ScreenshotTextResult> => {
    const job = typeof requestId === 'string' ? textJobs.get(requestId) : undefined

    // Another window cannot read, or burn, this gesture's text.
    if (!job || job.owner !== event.sender.id) {
      return { ok: false, reason: 'disabled' }
    }

    textJobs.delete(requestId as string)
    const current = textGeneration
    // Already bounded: extractWindowText kills the helper at its deadline and never rejects.
    const result = await job.promise

    if (!result || current !== textGeneration) {
      return { ok: false, reason: 'settings-changed' }
    }

    // A level change drops every job, so a job's scope is never above the level.
    return toScreenshotTextResult(result, job.scope === 'info' ? 'info' : options.level)
  })
  handle('permission', async (_event, kind) => {
    if (!mac) {
      throw new Error('Screenshot permissions are macOS-only')
    }

    const pane = kind === 'input' ? 'Privacy_ListenEvent' : kind === 'screen' ? 'Privacy_ScreenCapture' : null

    if (!pane) {
      throw new Error('Unknown screenshot permission')
    }

    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
  })
  ipcMain.on('hermes:screenshot:subscribe', onSubscribe)
  app.on('browser-window-focus', onFocus)

  const dispose = () => {
    disposed = true
    clearCaptures()
    shortcutKeys.dispose()
    monitor.stop()
    grabs?.dispose()
    recipients.forEach(unsubscribe => unsubscribe())
    recipients.clear()
    lastRecipient = null
    channels.forEach(channel => ipcMain.removeHandler(channel))
    ipcMain.removeListener('hermes:screenshot:subscribe', onSubscribe)
    app.removeListener('browser-window-focus', onFocus)
    app.removeListener('will-quit', dispose)
  }

  app.once('will-quit', dispose)

  if (enabled) {
    applyTrigger()
    start()
  }

  return dispose
}
