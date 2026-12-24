import { useLayoutEffect, useRef } from 'react'

import { usePaneVisible } from '@/components/pane-shell/pane-visibility'
import { type Translations, useI18n } from '@/i18n'
import {
  appshotImageFileName,
  appshotIncludedParts,
  appshotStamp,
  type ComposerAppshot,
  hasAppshotParts,
  newAppshotId
} from '@/lib/appshot'
import { BARE_APPSHOT, formatAppshotText } from '@/lib/appshot-context'
import { playShutterSound } from '@/lib/shutter-sound'
import { $activeGatewayRoute } from '@/store/gateway'
import { diskFullNotice, type NotificationAction, notify } from '@/store/notifications'

import type {
  ScreenshotApi,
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
import { appshotCodeNotice, appshotFailureNotice, type AppshotNotice, type ComposerFailure, withErrno } from '../appshot-notices'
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
  let rerouted = false
  let turnedOff = false
  let stale = false

  const offRoute = $activeGatewayRoute.listen(() => {
    rerouted = true
  })

  const offStatus = api.onStatus(status => {
    if (!status.enabled) {
      turnedOff = true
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

  return { changed: () => rerouted || turnedOff, turnedOff: () => turnedOff, stale: () => stale, release }
}

// Why no window text was attached. `disabled` is no failure, unless main had begun to read.
const TEXT_NOTICES: Partial<
  Record<Exclude<ScreenshotTextResult, { ok: true }>['reason'], (copy: ScreenshotCopy, app: string) => string>
> = {
  denied: (copy, app) => withApp(copy.textDenied, app),
  'denied-name': copy => copy.textDeniedName,
  unavailable: copy => copy.textUnavailable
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

      const report = (notice: AppshotNotice | null) => {
        if (notice) {notify({ kind: 'error', title: latest.current.copy.enabledTitle, ...notice })}
      }

      // What fails on this side of main: under its own code in desktop.log, as main logs its own.
      const fail = (code: ComposerFailure, error?: unknown) => {
        const named = withErrno(code, error)
        window.hermesDesktop?.logLine?.(`[screenshot] appshot capture failed: ${named}`)
        const notice = diskFullNotice(error) ?? appshotCodeNotice(code, latest.current.copy, locale)
        report(notice && { ...notice, detail: appshotCopy(locale).failureCode(named) })
      }

      // The gesture ended before its picture reached a draft.
      const reportDropped = () => {
        const { copy } = latest.current

        if (watch.stale()) {
          fail('stale')
        } else {
          report({ message: watch.turnedOff() ? copy.disabled : copy.contextChanged })
        }
      }

      // The picture is attached; this is about what did not come with it.
      const tell = (message: string) => notify({ kind: 'info', title: latest.current.copy.enabledTitle, message })
      // One id per gesture tags both halves from the start; the chip is found by it (`data-appshot-id`).
      const appshotId = newAppshotId()
      // The capture's time, once: both files, and any rewrite of the text, are named after it.
      const stamp = appshotStamp(new Date())

      const draftAttachments = () => destination?.attachments() ?? scope.attachments

      const draftPart = (part: ComposerAppshot['part']) =>
        draftAttachments()
          .$attachments.get()
          .find(attachment => attachment?.appshot?.id === appshotId && attachment.appshot.part === part)

      // The text joins its screenshot only while that is still in this draft: removing the
      // screenshot removed the appshot, so text arriving after it is dropped (and its file deleted).
      const imageInDraft = () => draftPart('image') !== undefined

      // Kept on the picture's chip, for a person who comes back after the notice is gone.
      const noteOnChip = (note: Pick<Extract<ComposerAppshot, { part: 'image' }>, 'textMissing'>) => {
        const image = draftPart('image')

        if (image?.appshot?.part === 'image') {
          draftAttachments().updateIfCurrent(image, { appshot: { ...image.appshot, ...note } })
        }
      }

      // Why the picture has no window text.
      const tellTextMissing = (message: string, action?: NotificationAction) => {
        notify({ kind: 'info', title: latest.current.copy.enabledTitle, message, action })
        noteOnChip({ textMissing: message })
      }

      // Text is never dropped silently: a draft that still holds the screenshot hears why; otherwise
      // only desktop.log does. False while the text may still join its screenshot.
      const dropReason = (): TextDrop | 'settings-changed' | null => {
        if (!draftLive()) {return 'draft-closed'}
        if (!imageInDraft()) {return 'image-removed'}
        if (watch.stale()) {return 'stale'}

        return watch.changed() ? 'settings-changed' : null
      }

      // `infoOnly`: it was never to carry the window's text, so no notice may miss it.
      const dropText = (infoOnly = false) => {
        const reason = dropReason()
        const c = appshotCopy(locale)

        if (reason && reason !== 'settings-changed') {
          window.hermesDesktop?.logLine?.(`[screenshot] appshot text dropped: ${reason}`)
        }

        if (!infoOnly && (reason === 'settings-changed' || reason === 'stale')) {
          tellTextMissing(reason === 'stale' ? c.textTooLate : c.textContextChanged)
        }

        return reason !== null
      }

      // The text was read but could not be attached: `save-failed`: its file could not be saved; `error`: anything else.
      const failText = (code: 'error' | 'save-failed', error: unknown, quiet: boolean) => {
        window.hermesDesktop?.logLine?.(`[screenshot] appshot text dropped: ${withErrno(code, error)}`)

        if (!quiet) {
          const full = diskFullNotice(error)
          tellTextMissing([appshotCopy(locale).textNotAttached, full?.message].filter(Boolean).join(' '), full?.action)
        }
      }

      busy.current = true

      // Window text (main reads it in parallel) is attached after the image, outside busy and
      // without holding the landing: a slow read never holds the image, the chip or the next gesture.
      // `expected`: main said with the picture that it was reading the text; `infoOnly`: just app info.
      // Answers whether the window's information was attached, or can never be (a messaging chat).
      const readText = async (expected: boolean, infoOnly: boolean): Promise<boolean> => {
        let result: ScreenshotTextResult

        try {
          result = await api.captureText(requestId)
        } catch {
          result = { ok: false, reason: 'unavailable' }
        }

        const { copy, onAttachPastedText: attachPastedText } = latest.current

        // No window text was to come: what else there is to say is that the privacy list kept even the app info.
        if (!result.ok && infoOnly && result.reason !== 'denied' && result.reason !== 'denied-name') {
          dropText(true)

          return false
        }

        if (!result.ok && result.reason === 'settings-changed') {
          if (expected && !dropText()) {tellTextMissing(appshotCopy(locale).textContextChanged)}

          return false
        }

        if (!result.ok) {
          const notice = TEXT_NOTICES[result.reason]?.(copy, result.reason === 'denied' ? result.app : '')

          if (notice) {
            if (draftLive() && imageInDraft()) {tellTextMissing(notice)}
          } else if (expected && !dropText()) {
            // Begun, then no longer there to fetch.
            tellTextMissing(copy.textUnavailable)
          }

          return false
        }

        // Attached even with an empty body: the header still names the window (and its URL).
        // Main already redacted it; the tag keeps the count for the detail and for rewrites.
        const read = {
          context: result.context,
          links: result.links,
          infoOnly: result.infoOnly,
          text: result.text,
          truncated: result.truncated,
          partial: result.partial,
          redactions: result.redactions
        }

        // No text was to come. Not so when main sent a notice: it withheld text the person expects (a sensitive site).
        const noText = Boolean(read.infoOnly) && !result.notice
        // The app's name alone (all the person allowed, or a password manager): nobody tried to read text, so no notice may say it is missing.
        const nameOnly = noText && !hasAppshotParts(appshotIncludedParts(read))
        let told = nameOnly

        if (!isCurrent()) {
          dropText(noText)

          return false
        }

        let saveError: unknown

        const onSaveError = (error: unknown) => {
          saveError = error

          return false
        }

        const saved = await Promise.resolve(attachPastedText?.(formatAppshotText(read), {
          destination,
          silent: Boolean(route),
          onSaveError,
          appshot: { id: appshotId, stamp, read },
          name: result.context.app,
          label: withApp(copy.textAttachmentLabel, result.context.app),
          isCurrent: () => isCurrent() && imageInDraft(),
          onMessagingChat: () => {
            if (told) {return}
            told = true
            tellTextMissing(copy.textMessagingChat)
          }
        })).catch(onSaveError)

        if (!saved) {
          if (!dropText(noText)) {failText('save-failed', saveError, nameOnly)}

          return false
        }

        // One notice per appshot: a messaging chat already said why no text came along.
        if (!told && isCurrent() && imageInDraft() && result.notice) {
          tellTextMissing(result.notice === 'elevated' ? appshotCopy(locale).elevated(result.context.app) : copy.textUnavailable)
        }

        return true
      }

      // A picture without any window information still tells the agent what it is. That holds whatever the
      // settings became meanwhile, so only the draft and its picture count, and the person hears nothing of it.
      const attachBareText = async () => {
        const attachPastedText = latest.current.onAttachPastedText
        const wanted = () => draftLive() && imageInDraft() && !draftPart('text')

        if (!attachPastedText || !wanted()) {return}

        let saveError: unknown

        const onSaveError = (error: unknown) => {
          saveError = error

          return false
        }

        const saved = await Promise.resolve(attachPastedText(formatAppshotText(BARE_APPSHOT), {
          destination,
          silent: true,
          onSaveError,
          appshot: { id: appshotId, stamp, read: BARE_APPSHOT },
          label: appshotCopy(locale).image,
          isCurrent: wanted,
          // It takes no files, and nothing the person asked for is missing.
          onMessagingChat: () => undefined
        })).catch(onSaveError)

        if (!saved && wanted()) {
          window.hermesDesktop?.logLine?.(`[screenshot] appshot explanation dropped: ${withErrno('save-failed', saveError)}`)
        }
      }

      // Whatever the read comes to, the chip stops saying the text is being read, and what it did not
      // foresee is about the text, never about the picture's presentation beside it.
      const attachText = async (expected: boolean, infoOnly: boolean) => {
        const informed = await readText(expected, infoOnly)
          .catch(error => {
            if (!dropText(infoOnly)) {failText('error', error, infoOnly)}

            return false
          })
          .finally(() => setAppshotReading(appshotId, false))

        if (!informed) {await attachBareText()}
      }

      // Asked once, before the capture: main plays the overlay as soon as the image is ready.
      const motion = appshotMotion()

      // Create a draft only after approval and successful image capture. Main starts the flash and
      // the raise as soon as the image is ready; the chip waits for that landing, not for the text.
      const attachAppshot = async ({ png, app, infoOnly, text }: CapturedAppshot) => {
        let attached = false
        let saveError: unknown
        let step: ComposerFailure = 'no-draft'

        try {
          if (plan) {
            destination = await plan.resolve()
            planned = () => true
          }
          step = 'attach-failed'
          if (isCurrent()) {
            // Before the image attaches, so the chip's first render already knows how it shows: held for
            // the overlay's copy when one may land on it (Windows, Bring Hermes forward, motion), else fading in.
            if (route?.after === 'forward' && motion) {holdAppshot(appshotId)} else {enterAppshot(appshotId)}
            if (text) {setAppshotReading(appshotId, true)}
            attached = await attachAppshotImage(attach, png, { id: appshotId, stamp, ...(app ? { app } : {}) }, isCurrent, destination, Boolean(route), error => {
              saveError = error
            })
          }

          if (!isCurrent()) {
            attached = false
            reportDropped()
          } else if (!attached) {
            // Its file could not be saved.
            fail(step, saveError)
          }
        } catch (error) {
          if (isCurrent()) {fail(step, error)} else {reportDropped()}
        } finally {
          busy.current = false
        }

        if (!attached) {
          forgetAppshot(appshotId)

          return
        }

        plan?.remember(destination)
        // Read in parallel with the landing: the flash never waits for the text.
        const textAttached = attachText(text === true, infoOnly === true)

        try {
          await presentAppshot()
        } finally {
          await textAttached
        }
      }

      const reveal = () => {
        if (destination) {
          destination.reveal()
        } else if (isCurrent()) {
          requestComposerFocus(scope.target)
        }
      }

      const tellAttached = () => {
        const copy = appshotCopy(locale)
        notify({ title: latest.current.copy.enabledTitle, kind: 'info', message: copy.attached, action: { label: copy.open, onClick: reveal } })
      }

      // Revealing a new draft hides the composer the gesture began in; the landing goes on in the draft.
      const presentAppshot = async () => {
        const inDraft = () => isCurrent() && imageInDraft()
        let landed = false

        try {
          if (!route || !inDraft()) {return}
          const presented = await api.present(requestId, motion)
          if (!presented || !isCurrent()) {return}
          // Background either by choice or because Windows kept Hermes from coming forward.
          if (presented === 'background') {
            tellAttached()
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

          // Main's own reason first: whatever changed here since, it is why there is no picture. But when it only
          // knows that the gesture ended, what changed here says more.
          if (!result.ok && result.reason === 'expired' && !isCurrent() && !watch.stale()) {
            reportDropped()
          } else if (!result.ok) {
            report(appshotFailureNotice(result, latest.current.copy, locale))
          } else if (!isCurrent()) {
            reportDropped()
          } else {
            // The picture is taken (on Windows main starts the flash now): click with it, not after the attach.
            playShutterSound()
            captured = result
          }
        } catch {
          fail('ipc-failed')
        }

        if (captured) {
          await attachAppshot(captured).catch(() => {
            // Only its presentation can fail here: the picture is attached, but Hermes may still be behind.
            window.hermesDesktop?.logLine?.('[screenshot] appshot presentation failed')
            if (isCurrent() && imageInDraft()) {tellAttached()}
          })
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
  silent: boolean,
  onSaveError: (error: unknown) => void
): Promise<boolean> {
  const file = new File([new Uint8Array(png)], appshotImageFileName({ id: appshot.id, stamp }), { type: 'image/png' })
  const options = { appshot, onSaveError, ...(silent ? { destination, silent } : {}) }

  return (await attach(file, isCurrent, options)) !== false
}
