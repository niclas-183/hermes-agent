import { useLayoutEffect, useRef } from 'react'

import { usePaneVisible } from '@/components/pane-shell/pane-visibility'
import { type Translations, useI18n } from '@/i18n'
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
          await attachPastedText?.(formatAppshotText(result), {
            name: result.context.app,
            label: withApp(copy.textAttachmentLabel, result.context.app),
            isCurrent,
            onMessagingChat: () => notify({ kind: 'info', title: copy.enabledTitle, message: copy.textMessagingChat })
          })

          return
        }

        const message = TEXT_NOTICES[result.reason]?.(copy, result.reason === 'denied' ? result.app : '')

        if (message) {
          notify({ kind: 'info', title: copy.enabledTitle, message })
        }
      }

      void (async () => {
        let attached = false

        try {
          const result = await api.capture(requestId)

          if (!isCurrent()) {
            report(latest.current.copy.contextChanged)

            return
          }

          if (!result.ok) {
            report(latest.current.copy.captureFailed)

            return
          }

          // Reuse paste/image ingestion. Its final guard runs AFTER saving the
          // native bytes, before adding a chip, so a session swap cannot leak it.
          const blob = new Blob([new Uint8Array(result.png)], { type: 'image/png' })
          attached = (await attach(blob, isCurrent)) !== false && isCurrent()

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
      })()
    })

    return () => {
      mounted = false
      offRoute()
      offStatus()
      offRequest()
    }
  }, [sessionKey, focusKey, visible, scope.target, surfaceId])
}
