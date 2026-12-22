import type { Translations } from '@/i18n'
import { appshotAppName } from '@/lib/appshot-apps'
import type { NotificationAction } from '@/store/notifications'

import type { CaptureFailure, ScreenshotFailure } from '../../../../electron/command-screenshot-types'
import { appshotCopy } from '../../settings/appshot-copy'

/*
 * What the person is told when an appshot attached nothing. Main logs a fixed code for every capture that
 * failed (`CaptureFailure`), and the composer one for what fails on its side. A notice that leaves the cause
 * open shows that same code in its details, so it can be quoted and found in desktop.log.
 */

type ScreenshotCopy = Translations['settings']['screenshot']
type AppshotCopy = ReturnType<typeof appshotCopy>

/**
 * What fails in the composer: `stale`: the gesture outlived its time limit; `ipc-failed`: main gave no answer;
 * `no-draft`: there was no draft for the picture; `attach-failed`: it could not be saved or attached.
 */
export type ComposerFailure = 'stale' | 'ipc-failed' | 'no-draft' | 'attach-failed'

export interface AppshotNotice {
  message: string
  detail?: string
  action?: NotificationAction
}

// Only an errno right where Node and Electron's IPC put it: the rest of the message quotes a path, which names the app.
const ERRNO_RE = /^(?:Error invoking remote method '[^']*': )?(?:Error: )?(E[A-Z0-9]{2,14}): /

/** A code with the bare errno of what went wrong with its file, if there is one: `attach-failed ENOSPC`. */
export function withErrno(code: string, error: unknown): string {
  const errno = error instanceof Error ? ERRNO_RE.exec(error.message)?.[1] : undefined

  return errno ? `${code} ${errno}` : code
}

// Every other code (`error`, `verify-failed`, `prompt-failed`, one this build does not know) says nothing a person could
// use, so it gets the generic notice.
const CODE_NOTICES: ReadonlyMap<string, (c: AppshotCopy) => string> = new Map<
  CaptureFailure | ComposerFailure | 'expired',
  (c: AppshotCopy) => string
>([
  ['unidentified', c => c.unidentified],
  ['no-source', c => c.noPicture],
  ['no-frame', c => c.noPicture],
  ['timeout', c => c.tooLong],
  ['stale', c => c.tooLong],
  // Too late, replaced, or dropped by a settings change: main does not say which.
  ['expired', c => c.expired],
  ['no-draft', c => c.notAttached],
  ['attach-failed', c => c.notAttached],
  ['helper-unavailable', c => c.helperUnavailable]
])

/** The notice for a code; null for a cancelled capture, which is the person's own answer. */
export function appshotCodeNotice(code: string | undefined, copy: ScreenshotCopy, locale: string): AppshotNotice | null {
  const c = appshotCopy(locale)

  if (code === 'cancelled') {
    return null
  }

  // These two notices say all there is to say. (Nobody was asked about a window that is `not-in-front` here: that
  // has its own reason.)
  if (code === 'not-in-front' || code === 'unanswered') {
    return { message: code === 'unanswered' ? c.unanswered : c.windowMoved }
  }

  const message = (code && CODE_NOTICES.get(code)?.(c)) || copy.captureFailed

  return code ? { message, detail: c.failureCode(code) } : { message }
}

/** Why main attached nothing; null when the person cancelled. */
export function appshotFailureNotice(failure: ScreenshotFailure, copy: ScreenshotCopy, locale: string): AppshotNotice | null {
  const c = appshotCopy(locale)

  switch (failure.reason) {
    case 'cancelled':
    case 'expired':
      return appshotCodeNotice(failure.reason, copy, locale)

    // Allowed in the sensitive-app prompt, but the app was not back in front: say what to do.
    case 'not-in-front':
      return { message: c.notInFront(appshotAppName(failure.app)) }

    // A Windows sign-in, UAC or security prompt: nobody can allow it.
    case 'blocked':
      return { message: c.blockedWindow }

    // The app keeps its window out of screenshots: only its own setting can allow it, which Hermes may know.
    case 'protected': {
      const notice = c.protectedWindow(appshotAppName(failure.app))

      return { message: failure.hint ? c.protectedHints[failure.hint](notice) : notice }
    }

    case 'screen-permission':
      return { message: copy.screenPermission }

    // `unavailable`, and a reason this build does not know.
    default:
      return appshotCodeNotice(failure.code, copy, locale)
  }
}
