import { useCallback, useEffect, useRef, useState } from 'react'

import { SETTINGS_ROUTE } from '@/app/routes'
import { Button } from '@/components/ui/button'
import { ErrorIcon } from '@/components/ui/error-state'
import { KbdGroup } from '@/components/ui/kbd'
import { Loader } from '@/components/ui/loader'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useI18n } from '@/i18n'
import { AppWindow, ImageIcon, Keyboard } from '@/lib/icons'
import { isWindowsPlatform } from '@/lib/platform'
import { requestRoute } from '@/store/recovery-requests'

import type { ScreenshotStatus, ScreenshotTrigger } from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'
import {
  AppshotExplainer,
  AppshotGroup,
  appshotKeys,
  AppshotLimits,
  AppshotSettings,
  AppshotsUnavailable,
  ShutterSoundRow,
  WRAPPING_SEGMENTS
} from './appshot-settings'
import { AppshotShortcutRow, useAppshotShortcut } from './appshot-shortcut-row'
import { ListRow, SettingsContent, ToggleRow } from './primitives'
import { SettingsLinkRow, SettingsOverview } from './settings-card'
import { SETTING_IDS, settingElementId } from './settings-manifest'
import { useSettingDeepLink } from './use-setting-deep-link'

type SettingsError = 'loadFailed' | 'saveFailed' | 'permissionFailed'

type ScreenshotApi = NonNullable<NonNullable<typeof window.hermesDesktop>['screenshot']>

/** Main's status, with generation guards so a stale IPC reply never overwrites a newer native event. */
function useScreenshotStatus(api: ScreenshotApi | undefined) {
  const [status, setStatus] = useState<ScreenshotStatus | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<SettingsError | null>(null)
  const requestId = useRef(0)
  const statusVersion = useRef(0)

  const refresh = useCallback(
    async (enabled?: boolean) => {
      if (!api) {
        return
      }

      const id = ++requestId.current
      const version = statusVersion.current
      setBusy(true)
      setError(null)

      try {
        const next = await (enabled === undefined ? api.getSettings() : api.setEnabled(enabled))

        // Native events must not be overwritten by an older IPC snapshot.
        if (id === requestId.current && version === statusVersion.current) {
          setStatus(next)
        }
      } catch {
        if (id === requestId.current && (enabled !== undefined || version === statusVersion.current)) {
          setError(enabled === undefined ? 'loadFailed' : 'saveFailed')
        }
      } finally {
        if (id === requestId.current) {
          setBusy(false)
        }
      }
    },
    [api]
  )

  // eslint-disable-next-line hermes-desktop/no-atom-mirrored-ref -- IPC request/status generations, not atom mirrors.
  useEffect(() => {
    if (!api) {
      return
    }

    const unsubscribe = api.onStatus(next => {
      statusVersion.current += 1
      setStatus(next)
      setError(null)
    })

    void refresh()

    return () => {
      requestId.current += 1
      unsubscribe()
    }
  }, [api, refresh])

  // An unconfirmed write keeps the last confirmed status and says so.
  const write = async (change: () => Promise<ScreenshotStatus | void>, failure: SettingsError = 'saveFailed') => {
    const id = ++requestId.current
    const version = statusVersion.current
    setBusy(true)
    setError(null)

    try {
      const next = await change()

      if (next && id === requestId.current && version === statusVersion.current) {
        setStatus(next)
      }

      return true
    } catch {
      if (id === requestId.current) {
        setError(failure)
      }

      return false
    } finally {
      if (id === requestId.current) {
        setBusy(false)
      }
    }
  }

  return { busy, error, refresh, status, write }
}

type StatusState = ReturnType<typeof useScreenshotStatus>

/** On/off, what takes an appshot on Windows (a chord or the person's own shortcut) and the live listener status. */
function ShortcutRows({ api, state }: { api: ScreenshotApi; state: StatusState }) {
  const { locale, t } = useI18n()
  const s = t.settings.screenshot
  const { busy, error, refresh, status, write } = state

  const permission =
    status?.state === 'input-permission' ? 'input' : status?.state === 'screen-permission' ? 'screen' : null

  const descriptions: Record<ScreenshotStatus['state'], string> = {
    disabled: s.disabled,
    starting: s.starting,
    ready: status?.enabled ? s.ready : s.disabled,
    'input-permission': s.inputPermission,
    'screen-permission': s.screenPermission,
    unavailable: s.unavailable
  }

  const description = busy ? s.checking : error ? s[error] : descriptions[status?.state ?? 'disabled']
  const canRetry = error || (status?.state !== 'ready' && status?.state !== 'disabled')
  // Failed reads/writes need reconciliation; permission recovery needs a restart.
  const retryEnabled = status?.enabled && error !== 'loadFailed' && error !== 'saveFailed' ? true : undefined

  // Chosen here, but not in use before a shortcut is recorded and main could register it.
  const [recorder, setRecorder] = useState(false)
  const custom = useAppshotShortcut(api, status, write)
  const customShown = recorder || status?.trigger === 'custom' || status?.shortcutIssue !== undefined

  const chooseTrigger = (trigger: ScreenshotTrigger) => {
    if (trigger === 'custom') {
      setRecorder(true)

      if (status?.shortcut && status.trigger !== 'custom') {
        custom.choose(status.shortcut)
      }
    } else {
      setRecorder(false)
      custom.forget()

      // Also for the chord that stood in for a shortcut: now it is the choice.
      if (trigger !== status?.chord || status.trigger === 'custom' || status.shortcutIssue) {
        void write(() => api.setChord(trigger))
      }
    }
  }

  return (
    <>
      <ToggleRow
        checked={status?.enabled ?? false}
        description={status?.appshots || isWindowsPlatform() ? s.enabledDescWindows : s.enabledDesc}
        disabled={!status || busy}
        id={settingElementId(SETTING_IDS.appshots.screenshot)}
        label={s.enabledTitle}
        onChange={enabled => void refresh(enabled)}
      />
      {status?.chord && (
        <ListRow
          below={
            // Padding: the settings card sets the margin of a row's blocks itself.
            <div className="pt-2">
              <SegmentedControl<ScreenshotTrigger>
                className={WRAPPING_SEGMENTS}
                disabled={busy}
                onChange={chooseTrigger}
                options={[
                  { id: 'alt', label: s.chordAlt },
                  { id: 'ctrl', label: s.chordCtrl },
                  { id: 'custom', label: appshotCopy(locale).customShortcut }
                ]}
                radioLabel={s.chordTitle}
                value={customShown ? 'custom' : status.chord}
              />
            </div>
          }
          description={s.chordDesc}
          title={s.chordTitle}
          wide
        />
      )}
      {status?.chord && customShown && <AppshotShortcutRow api={api} disabled={busy} shortcut={custom} status={status} />}
      <ListRow
        action={
          busy ? (
            <Loader className="size-5" label={s.checking} />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {permission && (
                <Button
                  onClick={() => void write(() => api.openPermissionSettings(permission), 'permissionFailed')}
                  size="sm"
                  variant="secondary"
                >
                  {s.openSettings}
                </Button>
              )}
              {canRetry && (
                <Button onClick={() => void refresh(retryEnabled)} size="sm" variant="secondary">
                  {s.retry}
                </Button>
              )}
            </div>
          )
        }
        description={<span aria-live="polite">{description}</span>}
        title={
          error ? (
            <span className="flex items-center gap-2">
              <ErrorIcon size="1rem" />
              {s.errorTitle}
            </span>
          ) : (
            s.statusTitle
          )
        }
      />
    </>
  )
}

/** Keyboard Shortcuts' one Appshots row: the gesture's keys as main reports them, and the way to the
 *  Appshots page, where it is set. */
export function AppshotShortcutLink() {
  const { locale, t } = useI18n()
  const api = window.hermesDesktop?.screenshot
  const { status } = useScreenshotStatus(api)

  if (!api) {
    return null
  }

  const s = t.settings.screenshot
  const keys = status && appshotKeys(locale, status)

  return (
    <SettingsLinkRow
      description={status && !status.enabled ? s.disabled : undefined}
      meta={keys && <KbdGroup keys={keys} />}
      onClick={() => requestRoute(`${SETTINGS_ROUTE}?tab=appshots`)}
      title={s.enabledTitle}
    />
  )
}

/** Settings ▸ Appshots: the page, or why it is missing where the desktop bridge has no capture. */
export function AppshotSettingsPage() {
  const { t } = useI18n()
  useSettingDeepLink('appshots')

  // The page draws its own groups (explainer, shortcut, capture, apps), in both shells.
  return (
    <SettingsContent>
      <SettingsOverview>
        {window.hermesDesktop?.screenshot ? (
          <ScreenshotSettings />
        ) : (
          <AppshotsUnavailable title={t.settings.nav.appshots} />
        )}
      </SettingsOverview>
    </SettingsContent>
  )
}

/** The Appshots page's groups. */
export function ScreenshotSettings() {
  const { locale, t } = useI18n()
  const api = window.hermesDesktop?.screenshot
  const state = useScreenshotStatus(api)
  const { busy, status, write } = state

  if (!api) {
    return null
  }

  const c = appshotCopy(locale)

  return (
    <>
      <AppshotGroup description={c.subtitle} icon={AppWindow} title={t.settings.nav.appshots}>
        {status && (status.appshots || !isWindowsPlatform()) && <AppshotExplainer status={status} />}
        {status?.appshots && <AppshotLimits level={status.appshots.level} />}
      </AppshotGroup>
      <AppshotGroup icon={Keyboard} title={c.shortcut}>
        <ShortcutRows api={api} state={state} />
      </AppshotGroup>
      {/* macOS has no appshot options; its one capture setting is the click. Windows has it under After capture. */}
      {status && !status.appshots && (
        <AppshotGroup icon={ImageIcon} title={c.capture}>
          <ShutterSoundRow />
        </AppshotGroup>
      )}
      {status?.appshots && (
        <AppshotSettings
          blocked={status.blocked}
          change={change => write(() => api.changeOptions(change))}
          disabled={busy}
          options={status.appshots}
        />
      )}
    </>
  )
}
