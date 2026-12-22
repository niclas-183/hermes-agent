import { useLayoutEffect, useRef } from 'react'

import { usePaneVisible } from '@/components/pane-shell/pane-visibility'
import { type Translations, useI18n } from '@/i18n'
import { appshotImageFileName, appshotIncludedParts, appshotStamp, hasAppshotParts, newAppshotId } from '@/lib/appshot'
import { appshotAppName } from '@/lib/appshot-apps'
import { formatAppshotText } from '@/lib/appshot-context'
import { playShutterSound } from '@/lib/shutter-sound'
import { $activeGatewayRoute } from '@/store/gateway'
import { notify } from '@/store/notifications'

import type {
  ProtectionHint,
  ScreenshotApi,
  ScreenshotFailure,
  ScreenshotResult,
  ScreenshotTextResult
} from '../../../../../electron/command-screenshot-types'
import { appshotCopy } from '../../../settings/appshot-copy'
import type { ImageBlobOptions } from '../../hooks/use-composer-actions'
import { type AppshotDraft, planAppshot, trackAppshotChat } from '../appshot-destination'
import {
  appshotMotion,
  enterAppshot,
  fadeInAppshot,
  findAppshotThumb,
  forgetAppshot,
  holdAppshot,
  settleAppshot
} from '../appshot-motion'
import { setAppshotReading } from '../appshot-presence'
import { getActiveComposer, getVisibleComposerSurfaceId, requestComposerFocus } from '../focus'
import { useComposerScope, useComposerSurfaceId } from '../scope'
import type { ChatBarProps } from '../types'

interface ScreenshotComposerOptions {
  sessionKey: string | null
  focusKey?: string | null
  onAttachImageBlob: ChatBarProps['onAttachImageBlob']
  onAttachPastedText: ChatBarProps['onAttachPastedText']
}

type ScreenshotCopy = Translations['settings']['screenshot']
type CapturedAppshot = Extract<ScreenshotResult, { ok: true }>

// A function replacement: `$` in an app name (any exe author picks it) is not a pattern.
const withApp = (template: string, app: string) => template.replace('{app}', () => app)

/** The longest a gesture keeps watching the settings; a continuation after it is stale. */
export const APPSHOT_GESTURE_MS = 30_000

/** Why an appshot's window text was not attached, for desktop.log: a reason only, never the text or the app. */
type TextDrop = 'draft-closed' | 'image-removed' | 'stale'

/**
 * The gesture's own watch on the settings, independent of the composer it began in (a new draft's
 * reveal hides that one): another gateway route, or appshots turned off, cancels it. Released once
 * the gesture settles, at the latest after APPSHOT_GESTURE_MS, when the gesture counts as stale.
 */
function watchGesture(api: Pick<ScreenshotApi, 'onStatus'>) {
  let changed = false
  let stale = false

  const offRoute = $activeGatewayRoute.listen(() => {
    changed = true
  })

  const offStatus = api.onStatus(status => {
    if (!status.enabled) {
      changed = true
    }
  })

  const release = () => {
    clearTimeout(timer)
    offRoute()
    offStatus()
  }

  const timer = setTimeout(() => {
    stale = true
    release()
  }, APPSHOT_GESTURE_MS)

  return { changed: () => changed, stale: () => stale, release }
}

// Why no window text was attached; `disabled` stays silent.
const TEXT_NOTICES: Partial<
  Record<Exclude<ScreenshotTextResult, { ok: true }>['reason'], (copy: ScreenshotCopy, app: string) => string>
> = {
  denied: (copy, app) => withApp(copy.textDenied, app),
  'denied-name': copy => copy.textDeniedName,
  unavailable: copy => copy.textUnavailable
}

// Why nothing was attached. A Cancel in the sensitive-app prompt is the person's own answer: silent.
const CAPTURE_NOTICES: Record<
  ScreenshotFailure['reason'],
  ((copy: ScreenshotCopy, locale: string, app: string, hint?: ProtectionHint) => string) | null
> = {
  cancelled: null,
  // Main could not identify the window, or it was no longer the one the gesture named.
  unavailable: (_copy, locale) => appshotCopy(locale).lost,
  // Allowed in the sensitive-app prompt, but the app was not back in front: say what to do.
  'not-in-front': (_copy, locale, app) => appshotCopy(locale).notInFront(appshotAppName(app)),
  // A Windows sign-in, UAC or security prompt: nobody can allow it.
  blocked: (_copy, locale) => appshotCopy(locale).blockedWindow,
  // The app keeps its window out of screenshots: only its own setting can allow it, which Hermes may know.
  protected: (_copy, locale, app, hint) => {
    const { protectedWindow, protectedHints } = appshotCopy(locale)
    const notice = protectedWindow(appshotAppName(app))

    return hint ? protectedHints[hint](notice) : notice
  },
  expired: copy => copy.captureFailed,
  'screen-permission': copy => copy.captureFailed
}

/** Capture into the exact draft that owned the gesture, even when the OS focus is elsewhere. */
export function useComposerScreenshot({
  sessionKey,
  focusKey,
  onAttachImageBlob,
  onAttachPastedText
}: ScreenshotComposerOptions) {
  const scope = useComposerScope()
  const surfaceId = useComposerSurfaceId()
  const visible = usePaneVisible()
  const { locale, t } = useI18n()
  const origin = JSON.stringify([scope.target, sessionKey, focusKey])
  useLayoutEffect(() => {
    if (surfaceId && window.hermesDesktop?.screenshot) {return trackAppshotChat(scope, surfaceId, origin, visible)}
  }, [scope, surfaceId, origin, visible])
  const latest = useRef({ onAttachImageBlob, onAttachPastedText, copy: t.settings.screenshot })
  latest.current = { onAttachImageBlob, onAttachPastedText, copy: t.settings.screenshot }
  // A gesture outlives the effect below (its visibility changes); one at a time per composer still.
  const busy = useRef(false)
  // The draft this composer shows, as one identity: hiding it keeps it, a draft switch (even a round
  // trip) or an unmount ends it. A gesture whose destination is this composer lasts only as long.
  const shownDraft = useRef<object | null>(null)

  useLayoutEffect(() => {
    const draft = {}
    shownDraft.current = draft

    return () => {
      if (shownDraft.current === draft) {shownDraft.current = null}
    }
  }, [scope, surfaceId, origin])

  useLayoutEffect(() => {
    const api = window.hermesDesktop?.screenshot

    if (!api || !surfaceId || !visible) {
      return
    }

    const offRequest = api.onRequest((requestId, route) => {
      if (busy.current || getActiveComposer('screenshot') !== scope.target || getVisibleComposerSurfaceId(scope.target) !== surfaceId) {
        return
      }

      const attach = latest.current.onAttachImageBlob

      if (!attach) {
        return
      }

      const watch = watchGesture(api)
      const draft = shownDraft.current
      const originLive = () => draft !== null && shownDraft.current === draft
      const plan = route && planAppshot(route, scope, origin)
      // Until the destination is resolved the gesture belongs to this composer and its plan (which
      // guards creating a draft); then to a new draft alone, wherever this composer went.
      let planned = () => !plan || plan.current()
      let destination: AppshotDraft | undefined
      const draftLive = () => (destination ? destination.current() : originLive() && planned())
      const isCurrent = () => !watch.changed() && !watch.stale() && draftLive()
      const report = (message: string) => notify({ kind: 'error', title: latest.current.copy.enabledTitle, message })
      // One id per gesture tags both halves from the start; the chip is found by it (`data-appshot-id`).
      const appshotId = newAppshotId()
      // The capture's time, once: both files, and any rewrite of the text, are named after it.
      const stamp = appshotStamp(new Date())

      // The text joins its screenshot only while that is still in this draft: removing the
      // screenshot removed the appshot, so text arriving after it is dropped (and its file deleted).
      const imageInDraft = () =>
        (destination?.attachments() ?? scope.attachments).$attachments
          .get()
          .some(attachment => attachment?.appshot?.id === appshotId && attachment.appshot.part === 'image')

      // Text is never dropped silently: a draft that still holds the screenshot hears that the context
      // changed; otherwise only desktop.log learns why. False while the text may still join its screenshot.
      const dropReason = (): TextDrop | 'settings-changed' | null => {
        if (watch.stale()) {return 'stale'}
        if (!draftLive()) {return 'draft-closed'}
        if (!imageInDraft()) {return 'image-removed'}

        return watch.changed() ? 'settings-changed' : null
      }

      const dropText = () => {
        const reason = dropReason()

        if (reason === 'settings-changed') {
          report(latest.current.copy.contextChanged)
        } else if (reason) {
          window.hermesDesktop?.logLine?.(`[screenshot] appshot text dropped: ${reason}`)
        }

        return reason !== null
      }

      busy.current = true

      // Window text (main reads it in parallel) is attached after the image, outside busy and
      // without holding the landing: a slow read never holds the image, the chip or the next gesture.
      const readText = async () => {
        let result: ScreenshotTextResult

        try {
          result = await api.captureText(requestId)
        } catch {
          result = { ok: false, reason: 'unavailable' }
        }

        if (!isCurrent()) {
          if (result.ok) {dropText()}

          return
        }

        const { copy, onAttachPastedText: attachPastedText } = latest.current

        if (result.ok) {
          // Attached even with an empty body: the header still names the window (and its URL).
          // Main already redacted it; the tag keeps the count for the detail and for rewrites.
          const read = {
            context: result.context,
            links: result.links,
            infoOnly: result.infoOnly,
            text: result.text,
            truncated: result.truncated,
            redactions: result.redactions
          }

          // The app's name alone (all the person allowed, or a password manager): nobody tried to read text, so no notice may say it is missing.
          const nameOnly = Boolean(read.infoOnly) && !hasAppshotParts(appshotIncludedParts(read))
          let told = nameOnly

          const saved = await attachPastedText?.(formatAppshotText(read), {
            destination,
            silent: Boolean(route),
            appshot: { id: appshotId, stamp, read },
            name: result.context.app,
            label: withApp(copy.textAttachmentLabel, result.context.app),
            isCurrent: () => isCurrent() && imageInDraft(),
            onMessagingChat: () => {
              if (told) {return}
              told = true
              notify({ kind: 'info', title: copy.enabledTitle, message: copy.textMessagingChat })
            }
          })

          if (!saved && dropText()) {
            return
          }

          // One notice per appshot: a messaging chat already said why no text came along.
          if (!told && isCurrent() && imageInDraft() && (!saved || result.notice)) {
            const message = result.notice === 'elevated' ? appshotCopy(locale).elevated(result.context.app) : copy.textUnavailable
            notify({ kind: 'info', title: copy.enabledTitle, message })
          }

          return
        }

        const message = TEXT_NOTICES[result.reason]?.(copy, result.reason === 'denied' ? result.app : '')

        if (message) {
          notify({ kind: 'info', title: copy.enabledTitle, message })
        }
      }

      // Whatever the read comes to, the chip stops saying the text is being read.
      const attachText = () => readText().finally(() => setAppshotReading(appshotId, false))

      // Asked once, before the capture: main plays the overlay as soon as the image is ready.
      const motion = appshotMotion()

      // Create a draft only after approval and successful image capture. Main starts the flash and
      // the raise as soon as the image is ready; the chip waits for that landing, not for the text.
      const attachAppshot = async ({ png, app, text }: CapturedAppshot) => {
        let attached = false

        try {
          if (plan) {
            destination = await plan.resolve()
            planned = () => true
          }
          if (isCurrent()) {
            // Before the image attaches, so the chip's first render already knows how it shows: held for
            // the overlay's copy when one may land on it (Windows, Bring Hermes forward, motion), else fading in.
            if (route?.after === 'forward' && motion) {holdAppshot(appshotId)} else {enterAppshot(appshotId)}
            if (text) {setAppshotReading(appshotId, true)}
            attached = (await attachAppshotImage(attach, png, { id: appshotId, stamp, ...(app ? { app } : {}) }, isCurrent, destination, Boolean(route))) && isCurrent()
          }

          if (!isCurrent()) {
            report(latest.current.copy.contextChanged)
          }
        } catch {
          report(latest.current.copy.captureFailed)
        } finally {
          busy.current = false
        }

        if (!attached) {
          forgetAppshot(appshotId)

          return
        }

        plan?.remember(destination)
        // Read in parallel with the landing: the flash never waits for the text.
        const textAttached = attachText().catch(() => report(latest.current.copy.textUnavailable))

        try {
          await presentAppshot()
        } finally {
          await textAttached
        }
      }

      // Revealing a new draft hides the composer the gesture began in; the landing goes on in the draft.
      const presentAppshot = async () => {
        const inDraft = () => isCurrent() && imageInDraft()
        let landed = false

        try {
          if (!route || !inDraft()) {return}
          const presented = await api.present(requestId, motion)
          if (!presented || !isCurrent()) {return}
          const reveal = destination?.reveal ?? (() => { if (isCurrent()) {requestComposerFocus(scope.target)} })
          // Background either by choice or because Windows kept Hermes from coming forward.
          if (presented === 'background') {
            const copy = appshotCopy(locale)
            notify({ title: latest.current.copy.enabledTitle, kind: 'info', message: copy.attached, action: { label: copy.open, onClick: reveal } })
          } else {
            reveal()
            landed = await landAppshot(api, requestId, appshotId, motion, inDraft)
          }
        } finally {
          // A held chip never waits for a landing that is not coming.
          if (!landed) {fadeInAppshot(appshotId)}
        }
      }

      void (async () => {
        let captured: CapturedAppshot | undefined

        try {
          const result = await api.capture(requestId, motion)

          if (!isCurrent()) {
            report(latest.current.copy.contextChanged)
          } else if (!result.ok) {
            const app = 'app' in result ? result.app : ''
            const hint = result.reason === 'protected' ? result.hint : undefined
            const notice = CAPTURE_NOTICES[result.reason]?.(latest.current.copy, locale, app, hint)

            if (notice) {
              report(notice)
            }
          } else {
            // The picture is taken (on Windows main starts the flash now): click with it, not after the attach.
            playShutterSound()
            captured = result
          }
        } catch {
          report(latest.current.copy.captureFailed)
        }

        if (captured) {
          await attachAppshot(captured).catch(() => report(latest.current.copy.textUnavailable))
        } else {
          busy.current = false
        }
      })().finally(watch.release)
    })

    return offRequest
  }, [origin, locale, visible, scope, surfaceId])
}

/**
 * Hermes came to the front: with motion, main's overlay flies the picture onto the held chip's thumbnail
 * (its rect, sent once) and the chip settles as it lands. False when it cannot land: the caller fades it in.
 */
async function landAppshot(
  api: Pick<ScreenshotApi, 'land'>,
  requestId: string,
  appshotId: string,
  motion: boolean,
  isCurrent: () => boolean
): Promise<boolean> {
  const rect = motion ? await findAppshotThumb(appshotId) : null
  const landing =
    rect && isCurrent()
      ? await api.land(requestId, { x: rect.x, y: rect.y, width: rect.width, height: rect.height }).catch(() => null)
      : null

  if (!landing) {
    return false
  }

  settleAppshot(appshotId, landing.landsInMs)

  return true
}

/**
 * An appshot's screenshot, through the paste/image ingestion: its final guard runs AFTER
 * saving the bytes, before adding a chip, so a session swap cannot leak it. The file name
 * puts the appshot's capture time and id into the saved file's name.
 */
async function attachAppshotImage(
  attach: NonNullable<ChatBarProps['onAttachImageBlob']>,
  png: Uint8Array,
  { stamp, ...appshot }: NonNullable<ImageBlobOptions['appshot']> & { stamp: string },
  isCurrent: () => boolean,
  destination: AppshotDraft | undefined,
  silent: boolean
): Promise<boolean> {
  const file = new File([new Uint8Array(png)], appshotImageFileName({ id: appshot.id, stamp }), { type: 'image/png' })
  const options = { appshot, ...(silent ? { destination, silent } : {}) }

  return (await attach(file, isCurrent, options)) !== false
}
