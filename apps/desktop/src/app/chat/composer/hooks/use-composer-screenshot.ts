import { useLayoutEffect, useRef } from 'react'

import { usePaneVisible } from '@/components/pane-shell/pane-visibility'
import { type Translations, useI18n } from '@/i18n'
import { appshotImageFileName, newAppshotId } from '@/lib/appshot'
import { appshotAppName } from '@/lib/appshot-apps'
import { formatAppshotText } from '@/lib/appshot-context'
import { $activeGatewayRoute } from '@/store/gateway'
import { notify } from '@/store/notifications'

import type {
  ScreenshotApi,
  ScreenshotFailure,
  ScreenshotResult,
  ScreenshotTextResult
} from '../../../../../electron/command-screenshot-types'
import { appshotCopy } from '../../../settings/appshot-copy'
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
  ((copy: ScreenshotCopy, locale: string, app: string) => string) | null
> = {
  cancelled: null,
  // Main could not identify the window, or it was no longer the one the gesture named.
  unavailable: (_copy, locale) => appshotCopy(locale).lost,
  // Allowed in the sensitive-app prompt, but the app was not back in front: say what to do.
  'not-in-front': (_copy, locale, app) => appshotCopy(locale).notInFront(appshotAppName(app)),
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

  useLayoutEffect(() => {
    const api = window.hermesDesktop?.screenshot

    if (!api || !surfaceId || !visible) {
      return
    }

    let generation = 0
    let mounted = true
    let busy = false

    const offRoute = $activeGatewayRoute.listen(() => {
      generation += 1
    })

    const offStatus = api.onStatus(status => {
      if (!status.enabled) {
        generation += 1
      }
    })

    const offRequest = api.onRequest((requestId, route) => {
      if (busy || getActiveComposer('screenshot') !== scope.target || getVisibleComposerSurfaceId(scope.target) !== surfaceId) {
        return
      }

      const attach = latest.current.onAttachImageBlob

      if (!attach) {
        return
      }

      const capturedGeneration = generation
      const plan = route && planAppshot(route, scope, origin)
      let destination: AppshotDraft | undefined
      const isCurrent = () => mounted && capturedGeneration === generation && (!plan || plan.current()) && (!destination || destination.current())
      const report = (message: string) => notify({ kind: 'error', title: latest.current.copy.enabledTitle, message })
      // One id per gesture tags both halves from the start; the chip is found by it (`data-appshot-id`).
      const appshotId = newAppshotId()

      // The text joins its screenshot only while that is still in this draft: removing the
      // screenshot removed the appshot, so text arriving after it is dropped (and its file deleted).
      const imageInDraft = () =>
        (destination?.attachments() ?? scope.attachments).$attachments
          .get()
          .some(attachment => attachment?.appshot?.id === appshotId && attachment.appshot.part === 'image')

      busy = true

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

          let told = false

          const saved = await attachPastedText?.(formatAppshotText(read), {
            destination,
            silent: Boolean(route),
            appshot: { id: appshotId, read },
            name: result.context.app,
            label: withApp(copy.textAttachmentLabel, result.context.app),
            isCurrent: () => isCurrent() && imageInDraft(),
            onMessagingChat: () => {
              told = true
              notify({ kind: 'info', title: copy.enabledTitle, message: copy.textMessagingChat })
            }
          })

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
          if (plan) {destination = await plan.resolve()}
          if (isCurrent()) {
            // Before the image attaches, so the chip's first render already knows how it shows: held for
            // the overlay's copy when one may land on it (Windows, Bring Hermes forward, motion), else fading in.
            if (route?.after === 'forward' && motion) {holdAppshot(appshotId)} else {enterAppshot(appshotId)}
            if (text) {setAppshotReading(appshotId, true)}
            attached = (await attachAppshotImage(attach, png, { app, id: appshotId }, isCurrent, destination, Boolean(route))) && isCurrent()
          }

          if (!isCurrent()) {
            report(latest.current.copy.contextChanged)
          }
        } catch {
          report(latest.current.copy.captureFailed)
        } finally {
          busy = false
        }

        if (!attached) {
          forgetAppshot(appshotId)

          return
        }

        plan?.remember(destination)
        void attachText().catch(() => report(latest.current.copy.textUnavailable))
        let landed = false

        try {
          if (!route || !isCurrent() || !imageInDraft()) {return}
          const presented = await api.present(requestId, motion)
          if (!presented || !isCurrent()) {return}
          const reveal = destination?.reveal ?? (() => { if (isCurrent()) {requestComposerFocus(scope.target)} })
          // Background either by choice or because Windows kept Hermes from coming forward.
          if (presented === 'background') {
            const copy = appshotCopy(locale)
            notify({ title: latest.current.copy.enabledTitle, kind: 'info', message: copy.attached, action: { label: copy.open, onClick: reveal } })
          } else {
            reveal()
            landed = await landAppshot(api, requestId, appshotId, motion, isCurrent)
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
            const app = result.reason === 'not-in-front' ? result.app : ''
            const notice = CAPTURE_NOTICES[result.reason]?.(latest.current.copy, locale, app)

            if (notice) {
              report(notice)
            }
          } else {
            captured = result
          }
        } catch {
          report(latest.current.copy.captureFailed)
        }

        if (captured) {
          await attachAppshot(captured).catch(() => report(latest.current.copy.textUnavailable))
        } else {
          busy = false
        }
      })()
    })

    return () => {
      mounted = false
      offRoute()
      offStatus()
      offRequest()
    }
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
 * puts the appshot id into the saved file's name.
 */
async function attachAppshotImage(
  attach: NonNullable<ChatBarProps['onAttachImageBlob']>,
  png: Uint8Array,
  appshot: { app?: string; id: string },
  isCurrent: () => boolean,
  destination: AppshotDraft | undefined,
  silent: boolean
): Promise<boolean> {
  const file = new File([new Uint8Array(png)], appshotImageFileName(appshot.id), { type: 'image/png' })
  const options = { appshotId: appshot.id, ...(appshot.app ? { appshotApp: appshot.app } : {}), ...(silent ? { destination, silent } : {}) }

  return (await attach(file, isCurrent, options)) !== false
}
