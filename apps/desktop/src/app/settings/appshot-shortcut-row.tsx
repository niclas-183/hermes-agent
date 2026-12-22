import { useEffect, useRef, useState } from 'react'

import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { Tip } from '@/components/ui/tooltip'
import { type Translations, useI18n } from '@/i18n'
import {
  acceleratorFromEvent,
  comboFromAccelerator,
  typesWithAltGr,
  typesWithShift
} from '@/lib/keybinds/accelerator'
import { KEYBIND_READONLY, keybindAction } from '@/lib/keybinds/actions'
import { canonicalizeCombo, comboFromEvent } from '@/lib/keybinds/combo'
import { $comboIndex, beginCapture, endCapture } from '@/store/keybinds'

import type { AppshotShortcutIssue, ScreenshotApi, ScreenshotStatus } from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'
import { appshotCaps } from './appshot-settings'
import { ListRow } from './primitives'

/** Names the recorder to the window's shortcut handler, which leaves the keys alone while it is set. No action has it. */
const CAPTURE_ID = 'appshot.shortcut'

/** Why a recorded shortcut is not in use: main's reason, or one only this page can know. */
type Issue =
  | AppshotShortcutIssue
  | { reason: 'key'; shortcut?: undefined }
  /** `use`: the Hermes key binding that has it. */
  | { reason: 'binding'; shortcut: string; use: string }

/**
 * The Hermes binding a global shortcut would take from Hermes's own window. Main does not know them. `heard`: what
 * Hermes makes of the recorded key press, whose key can have another name on this layout (German Shift+- is shift+/).
 */
function bindingFor(shortcut: string, heard: string | null, labels: Translations['keybinds']['actions']): string | null {
  const combo = comboFromAccelerator(shortcut)
  const keys = combo.split('+')
  const combos = heard ? [combo, [...keys.slice(0, -1), heard.split('+').at(-1)].join('+')] : [combo]

  const id =
    combos.map(name => $comboIndex.get().get(name)?.[0]).find(Boolean) ??
    KEYBIND_READONLY.find(({ keys: fixed }) => fixed.some(key => combos.includes(canonicalizeCombo(key))))?.id

  return id === undefined ? null : (labels[id] ?? keybindAction(id)?.label ?? id)
}

type Write = (change: () => Promise<ScreenshotStatus>) => Promise<boolean>

/** Asks main for a shortcut, just recorded or saved before, unless this page already knows why not. */
export function useAppshotShortcut(api: Pick<ScreenshotApi, 'setShortcut'>, status: ScreenshotStatus | null, write: Write) {
  const { t } = useI18n()
  const [refused, setRefused] = useState<Issue | null>(null)

  /** `shortcut`: null for a key none can name. `heard`: `bindingFor`'s, for one just recorded. */
  const choose = (shortcut: string | null, heard: string | null = null) => {
    const use = shortcut?.includes('+') ? bindingFor(shortcut, heard, t.keybinds.actions) : null

    if (shortcut === null) {
      setRefused({ reason: 'key' })
    } else if (use !== null) {
      setRefused({ reason: 'binding', shortcut, use })
    } else {
      setRefused(null)
      void write(() => api.setShortcut(shortcut))
    }
  }

  return { choose, forget: () => setRefused(null), issue: refused ?? status?.shortcutIssue }
}

interface AppshotShortcutRowProps {
  api: Pick<ScreenshotApi, 'recordShortcut'>
  disabled: boolean
  shortcut: ReturnType<typeof useAppshotShortcut>
  status: ScreenshotStatus
}

/**
 * The custom appshot shortcut, recorded as on the Keyboard Shortcuts page: select the keys, press the new ones, Esc
 * keeps the old. What main then registers, and how it says that it could not, is Quick Entry's.
 */
export function AppshotShortcutRow({ api, disabled, shortcut: { choose, forget, issue }, status }: AppshotShortcutRowProps) {
  const { locale, t } = useI18n()
  const c = appshotCopy(locale)
  const k = t.keybinds
  const q = t.settings.quickEntry
  const [recording, setRecording] = useState(false)
  const active = status.trigger === 'custom' ? status.shortcut : undefined

  const caps = (shortcut: string) => appshotCaps(locale, shortcut)
  const latest = useRef(choose)
  latest.current = choose

  useEffect(() => {
    if (!recording) {
      return
    }

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopImmediatePropagation()

      if (event.key === 'Escape') {
        setRecording(false)

        return
      }

      const shortcut = acceleratorFromEvent(event)

      if (shortcut === undefined) {
        // The window's handler ends its capture on keys this one waits out, such as a held Enter's repeat.
        beginCapture(CAPTURE_ID)

        return
      }

      setRecording(false)
      latest.current(shortcut, comboFromEvent(event))
    }

    beginCapture(CAPTURE_ID)
    // Hermes's own global shortcuts, the current one included, would never arrive here as keys.
    void api.recordShortcut(true).catch(() => undefined)
    window.addEventListener('keydown', onKeyDown, true)

    return () => {
      endCapture()
      void api.recordShortcut(false).catch(() => undefined)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [api, recording])

  const reasons: Record<Issue['reason'], string> = {
    invalid: q.invalidShortcut,
    taken: q.takenBy,
    'windows-key': c.windowsKey,
    'quick-entry': c.takenByHermes(q.enabledTitle),
    hud: c.takenByHermes(k.actions['hud.snapToPointer']),
    key: c.keyUnsupported,
    binding: c.takenByHermes(issue?.reason === 'binding' ? issue.use : '')
  }

  const inUse = active
    ? caps(active).join('+')
    : t.settings.screenshot[status.chord === 'ctrl' ? 'chordCtrl' : 'chordAlt']

  const value = status.shortcut ? <KbdGroup keys={caps(status.shortcut)} /> : <Kbd variant="ghost">{k.set}</Kbd>

  return (
    <ListRow
      action={
        <Tip label={k.rebind}>
          {/* Named by what it shows, so a new shortcut is read out as well as seen. */}
          <button
            aria-disabled={disabled || undefined}
            className="flex shrink-0 items-center gap-1 rounded-lg aria-disabled:opacity-50"
            onBlur={() => setRecording(false)}
            onClick={() => {
              if (!disabled) {
                forget()
                setRecording(!recording)
              }
            }}
            type="button"
          >
            <span className="sr-only">{c.customShortcut}: </span>
            {recording ? <Kbd variant="capturing">{k.pressKey}</Kbd> : value}
          </button>
        </Tip>
      }
      below={
        <div aria-live="polite" className="mt-1 grid gap-1 text-[length:var(--conversation-caption-font-size)]">
          {recording && <span className="sr-only">{k.pressKey}</span>}
          {!recording && issue && (
            <div className="flex flex-wrap items-center gap-1.5 text-ds-warning/90">
              {issue.shortcut && <KbdGroup keys={caps(issue.shortcut)} size="sm" />}
              {reasons[issue.reason]}
            </div>
          )}
          {/* Off, nothing takes an appshot. */}
          {!recording && status.enabled && (issue || !active) && (
            <div className="text-(--ui-text-tertiary)">{c.stillActive(inUse)}</div>
          )}
          {!recording && !issue && status.enabled && active && <div className="text-(--ui-text-tertiary)">{q.active}</div>}
          {!recording && active && typesWithAltGr(active) && <div className="text-ds-warning/90">{c.altGrWarning}</div>}
          {!recording && active && typesWithShift(active) && <div className="text-ds-warning/90">{c.shiftWarning}</div>}
        </div>
      }
      description={c.customShortcutDesc}
      title={c.customShortcut}
    />
  )
}
