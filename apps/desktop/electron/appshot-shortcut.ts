/**
 * The appshot's custom shortcut (Windows): what one may be, who else in Hermes has it, and its registration. The
 * rules and the registration are Quick Entry's. Pressing it captures nothing here: main only tells the resident
 * helper (`CommandScreenshotMonitor.fire`), which does what it does for a chord.
 */
import type { AppshotShortcutIssue } from './command-screenshot-types'
import { DEFAULT_HUD_SNAP_SHORTCUT } from './hud-snap-shortcut'
import { createQuickEntryShortcut, type GlobalShortcutLike, parseQuickEntryShortcut } from './quick-entry'

/** Electron's `globalShortcut`, as far as an appshot needs it. */
export interface AppshotGlobalShortcut extends GlobalShortcutLike {
  setSuspended(suspended: boolean): void
}

interface RecorderWindow {
  once(event: 'blur' | 'closed', listener: () => void): unknown
  removeListener(event: 'blur' | 'closed', listener: () => void): unknown
}

// The same key under its other names on Windows. AltGr is Ctrl+Alt there; Electron would drop it and register the
// bare key.
const WINDOWS_MODIFIERS: Record<string, string> = {
  AltGr: 'Control+Alt',
  Command: 'Super',
  CommandOrControl: 'Control',
  Option: 'Alt'
}

/** One spelling per key combination on Windows, by Quick Entry's rules; null for what they refuse. */
export function windowsAccelerator(raw: unknown): string | null {
  const parsed = parseQuickEntryShortcut(raw)

  if (!parsed.ok) {
    return null
  }

  const named = parsed.accelerator.split('+').map(token => WINDOWS_MODIFIERS[token] ?? token)
  const again = parseQuickEntryShortcut(named.join('+'))

  return again.ok ? again.accelerator.replace(/\+Return$/, '+Enter') : null
}

/** Owns the one accelerator, and Hermes's shortcuts while a new one is being recorded. */
export function createAppshotShortcut({
  globalShortcut,
  quickEntryShortcut,
  onTrigger
}: {
  globalShortcut: AppshotGlobalShortcut
  /** Quick Entry's shortcut while it is turned on. */
  quickEntryShortcut: () => string | null
  onTrigger: () => void
}) {
  const keys = createQuickEntryShortcut(globalShortcut, onTrigger)
  let endRecording: (() => void) | undefined

  const stopRecording = () => {
    endRecording?.()
    endRecording = undefined
  }

  // Before `isRegistered`, which knows none of these: Chromium registers a shortcut with the Windows key without
  // it (Win+Alt+S would take Alt+S from every app), and the HUD holds its own only while it is open.
  const refusal = (shortcut: string): AppshotShortcutIssue['reason'] | null =>
    shortcut.split('+').includes('Super')
      ? 'windows-key'
      : shortcut === windowsAccelerator(quickEntryShortcut())
        ? 'quick-entry'
        : shortcut === windowsAccelerator(DEFAULT_HUD_SNAP_SHORTCUT)
          ? 'hud'
          : null

  return {
    /** Why `shortcut` may not even be tried, or null. */
    refusal,
    /** Holds `shortcut` alone from now on, or nothing for null. Why it does not, or null. */
    apply(shortcut: string | null): AppshotShortcutIssue['reason'] | null {
      // Electron registers nothing while suspended.
      stopRecording()
      const refused = shortcut === null ? null : refusal(shortcut)
      const { error } = keys.apply({ enabled: shortcut !== null && !refused, shortcut: shortcut ?? '' })

      return refused ?? error
    },
    registered: () => keys.current().registered,
    /** While `win` records a shortcut, the ones Hermes holds reach it as keys; without it, they work again. */
    record(win: RecorderWindow | null) {
      stopRecording()

      if (!win) {
        return
      }

      globalShortcut.setSuspended(true)
      win.once('blur', stopRecording)
      win.once('closed', stopRecording)

      endRecording = () => {
        win.removeListener('blur', stopRecording)
        win.removeListener('closed', stopRecording)
        globalShortcut.setSuspended(false)
      }
    },
    dispose() {
      stopRecording()
      keys.dispose()
    }
  }
}
