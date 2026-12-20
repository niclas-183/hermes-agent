import { useLayoutEffect, useRef } from 'react'

import { usePaneVisible } from '@/components/pane-shell/pane-visibility'
import { type Translations, useI18n } from '@/i18n'
import { appshotImageFileName, newAppshotId } from '@/lib/appshot'
import { formatAppshotText } from '@/lib/appshot-context'
import { $activeGatewayRoute } from '@/store/gateway'
import { notify } from '@/store/notifications'

import type { ScreenshotTextResult } from '../../../../../electron/command-screenshot-types'
import { getActiveComposer, getVisibleComposerSurfaceId } from '../focus'
import { useComposerScope, useComposerSurfaceId } from '../scope'
import type { ChatBarProps } from '../types'

interface ScreenshotComposerOptions {
  sessionKey: string | null
  focusKey?: string | null
  onAttachImageBlob: ChatBarProps['onAttachImageBlob']
  onAttachPastedText: ChatBarProps['onAttachPastedText']
}

type ScreenshotCopy = Translations['settings']['screenshot']

// A function replacement: `$` in an app name (any exe author picks it) is not a pattern.
const withApp = (template: string, app: string) => template.replace('{app}', () => app)

// Why no window text was attached; `disabled` stays silent.
const TEXT_NOTICES: Partial<
  Record<Exclude<ScreenshotTextResult, { ok: true }>['reason'], (copy: ScreenshotCopy, app: string) => string>
> = {
  denied: (copy, app) => withApp(copy.textDenied, app),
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
  const { t } = useI18n()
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

    const offRequest = api.onRequest(requestId => {
      if (busy || getActiveComposer('screenshot') !== scope.target || getVisibleComposerSurfaceId(scope.target) !== surfaceId) {
        return
      }

      const attach = latest.current.onAttachImageBlob

      if (!attach) {
        return
      }

      const capturedGeneration = generation
      const isCurrent = () => mounted && capturedGeneration === generation
      const report = (message: string) => notify({ kind: 'error', title: latest.current.copy.enabledTitle, message })
      // One id per gesture tags both halves from the start; the chip is found by it (`data-appshot-id`).
      const appshotId = newAppshotId()

      // The text joins its screenshot only while that is still in this draft: removing the
      // screenshot removed the appshot, so text arriving after it is dropped (and its file deleted).
      const imageInDraft = () =>
        scope.attachments.$attachments
          .get()
          .some(attachment => attachment?.appshot?.id === appshotId && attachment.appshot.part === 'image')

      busy = true

      // Window text (main reads it in parallel) is attached after the image, outside busy:
      // a slow read never holds the image or the next gesture.
      const attachText = async () => {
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
            text: result.text,
            truncated: result.truncated,
            redactions: result.redactions
          }

          await attachPastedText?.(formatAppshotText(read), {
            appshot: { id: appshotId, read },
            name: result.context.app,
            label: withApp(copy.textAttachmentLabel, result.context.app),
            isCurrent: () => isCurrent() && imageInDraft(),
            onMessagingChat: () => notify({ kind: 'info', title: copy.enabledTitle, message: copy.textMessagingChat })
          })

          return
        }

        const message = TEXT_NOTICES[result.reason]?.(copy, result.reason === 'denied' ? result.app : '')

        if (message) {
          notify({ kind: 'info', title: copy.enabledTitle, message })
        }
      }

      // The one place an appshot reaches the draft: its screenshot, then its window text
      // (outside busy, so a slow read never holds the image or the next gesture). A later
      // destination setting routes here.
      const attachAppshot = async (png: Uint8Array) => {
        let attached = false

        try {
          attached = (await attachAppshotImage(attach, png, appshotId, isCurrent)) && isCurrent()

          if (!isCurrent()) {
            report(latest.current.copy.contextChanged)
          }
        } catch {
          report(latest.current.copy.captureFailed)
        } finally {
          busy = false
        }

        if (attached) {
          await attachText()
        }
      }

      void (async () => {
        let png: Uint8Array | undefined

        try {
          const result = await api.capture(requestId)

          if (!isCurrent()) {
            report(latest.current.copy.contextChanged)
          } else if (!result.ok) {
            report(latest.current.copy.captureFailed)
          } else {
            png = result.png
          }
        } catch {
          report(latest.current.copy.captureFailed)
        }

        if (png) {
          await attachAppshot(png)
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
  }, [sessionKey, focusKey, visible, scope.target, scope.attachments, surfaceId])
}

/**
 * An appshot's screenshot, through the paste/image ingestion: its final guard runs AFTER
 * saving the bytes, before adding a chip, so a session swap cannot leak it. The file name
 * puts the appshot id into the saved file's name.
 */
async function attachAppshotImage(
  attach: NonNullable<ChatBarProps['onAttachImageBlob']>,
  png: Uint8Array,
  appshotId: string,
  isCurrent: () => boolean
): Promise<boolean> {
  const file = new File([new Uint8Array(png)], appshotImageFileName(appshotId), { type: 'image/png' })

  return (await attach(file, isCurrent, { appshotId })) !== false
}
