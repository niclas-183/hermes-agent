import { describe, expect, it } from 'vitest'

import { de } from '@/i18n/de'
import { en } from '@/i18n/en'

import type { ScreenshotFailure } from '../../../../electron/command-screenshot-types'

import { appshotCodeNotice, appshotFailureNotice } from './appshot-notices'

const catalog = { en: en.settings.screenshot, de: de.settings.screenshot }

const notices = (failure: ScreenshotFailure) =>
  (['en', 'de'] as const).map(locale => appshotFailureNotice(failure, catalog[locale], locale))

const NO_PICTURE = [
  'Hermes got no picture of this window, so nothing was attached. Try again.',
  'Hermes hat kein Bild von diesem Fenster erhalten, daher wurde nichts angehängt. Versuchen Sie es erneut.'
]

const TOO_LONG = [
  'The appshot took too long, so nothing was attached. Try again.',
  'Der Appshot hat zu lange gedauert, daher wurde nichts angehängt. Versuchen Sie es erneut.'
]

const GENERIC = [
  'Could not capture the frontmost window. Nothing was attached or sent. Try again.',
  'Das vorderste Fenster konnte nicht aufgenommen werden. Es wurde nichts angehängt oder gesendet. Versuchen Sie es erneut.'
]

const NOT_ATTACHED = [
  'Hermes took the picture but couldn’t attach it to a draft. Try again.',
  'Hermes hat das Bild aufgenommen, konnte es aber an keinen Entwurf anhängen. Versuchen Sie es erneut.'
]

describe('why an appshot attached nothing', () => {
  it.each([
    [
      'unidentified',
      [
        'Hermes couldn’t identify the window, so nothing was attached. Try again.',
        'Hermes konnte das Fenster nicht erkennen, daher wurde nichts angehängt. Versuchen Sie es erneut.'
      ]
    ],
    ['no-source', NO_PICTURE],
    ['no-frame', NO_PICTURE],
    ['timeout', TOO_LONG],
    [
      'helper-unavailable',
      [
        'Hermes’s appshot helper isn’t running, so nothing was attached. Check its status in the Appshots settings and try again.',
        'Das Appshot-Hilfsprogramm von Hermes läuft nicht, daher wurde nichts angehängt. Prüfen Sie den Status in den Appshot-Einstellungen und versuchen Sie es erneut.'
      ]
    ],
    ['error', GENERIC],
    ['verify-failed', GENERIC],
    ['prompt-failed', GENERIC]
  ] as const)('says what %s means, with the code from desktop.log in its details', (code, [english, german]) => {
    expect(notices({ ok: false, reason: 'unavailable', code })).toEqual([
      { message: english, detail: `Code: ${code}` },
      { message: german, detail: `Code: ${code}` }
    ])
  })

  it('shows the code of a request that expired, without claiming why it did', () => {
    expect(notices({ ok: false, reason: 'expired' })).toEqual([
      { message: 'This appshot request was no longer valid, so nothing was attached. Try again.', detail: 'Code: expired' },
      {
        message: 'Diese Appshot-Anforderung war nicht mehr gültig, daher wurde nichts angehängt. Versuchen Sie es erneut.',
        detail: 'Code: expired'
      }
    ])
  })

  it.each([
    ['stale', TOO_LONG],
    ['ipc-failed', GENERIC],
    ['no-draft', NOT_ATTACHED],
    ['attach-failed', NOT_ATTACHED]
  ] as const)('covers what fails in the composer: %s', (code, [english, german]) => {
    expect(appshotCodeNotice(code, catalog.en, 'en')).toEqual({ message: english, detail: `Code: ${code}` })
    expect(appshotCodeNotice(code, catalog.de, 'de')).toEqual({ message: german, detail: `Code: ${code}` })
  })

  it('falls back to the generic notice for a missing or unknown code, and for an unknown reason', () => {
    expect(notices({ ok: false, reason: 'unavailable' })).toEqual(GENERIC.map(message => ({ message })))
    expect(appshotCodeNotice('from-a-newer-main', catalog.en, 'en')).toEqual({
      message: GENERIC[0],
      detail: 'Code: from-a-newer-main'
    })
    expect(notices({ ok: false, reason: 'from-a-newer-main' } as unknown as ScreenshotFailure)).toEqual(
      GENERIC.map(message => ({ message }))
    )
  })

  it.each([
    [
      { ok: false, reason: 'unavailable', code: 'not-in-front' },
      'The window changed or was no longer in front when Hermes went to capture it, so nothing was attached. Click into it and try again.',
      'Das Fenster hatte sich geändert oder war nicht mehr im Vordergrund, als Hermes es aufnehmen wollte, daher wurde nichts angehängt. Klicken Sie in das Fenster und versuchen Sie es erneut.'
    ],
    [
      { ok: false, reason: 'unavailable', code: 'unanswered' },
      'The question about this window wasn’t answered in time, so nothing was attached. Try again.',
      'Die Frage zu diesem Fenster wurde nicht rechtzeitig beantwortet, daher wurde nichts angehängt. Versuchen Sie es erneut.'
    ],
    [
      { ok: false, reason: 'not-in-front', app: 'signal.exe' },
      'Signal wasn’t in front anymore after you allowed it, so nothing was captured. Click into Signal and try the shortcut again.',
      'Signal war nach Ihrer Freigabe nicht mehr im Vordergrund, daher wurde nichts aufgenommen. Klicken Sie in Signal und versuchen Sie die Tastenkombination erneut.'
    ],
    [
      { ok: false, reason: 'blocked' },
      'Hermes never captures sign-in, admin (UAC) and security prompts. Nothing was attached.',
      'Hermes nimmt Anmelde-, Administrator- (UAC) und Sicherheitsabfragen nie auf. Es wurde nichts angehängt.'
    ],
    [
      { ok: false, reason: 'protected', app: 'KeePassXC' },
      'KeePassXC blocks screenshots of its own window, so nothing was attached.',
      'KeePassXC blockiert Screenshots des eigenen Fensters, daher wurde nichts angehängt.'
    ],
    // The settings page's own words for the permission: what it is for and where to allow it.
    [{ ok: false, reason: 'screen-permission' }, catalog.en.screenPermission, catalog.de.screenPermission]
  ] as const)('shows no code where the notice explains the cause: %o', (failure, english, german) => {
    expect(notices(failure)).toEqual([{ message: english }, { message: german }])
  })

  it('says nothing about a cancelled appshot, as a reason or as a code', () => {
    expect(notices({ ok: false, reason: 'cancelled' })).toEqual([null, null])
    expect(notices({ ok: false, reason: 'unavailable', code: 'cancelled' })).toEqual([null, null])
  })
})
