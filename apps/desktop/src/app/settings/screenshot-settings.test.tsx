// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { en } from '@/i18n/en'
import { $appshotShutterSound } from '@/store/appshot-sound'
import { $routeRequest } from '@/store/recovery-requests'
import { $shellChoice } from '@/store/shell-variant'

import type { ScreenshotStatus } from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'
import { AppshotSettingsPage, AppshotShortcutLink, ScreenshotSettings } from './screenshot-settings'

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: en, locale: 'en' }) }))

/** Each observed element's resize handler. jsdom lays nothing out, so the real hook never reports;
 *  this one does the same unless a test reports a size itself. */
const resizeHandlers = vi.hoisted(() => new Map<Element, (entries: readonly ResizeObserverEntry[]) => void>())

vi.mock('@/hooks/use-resize-observer', async () => {
  const { useLayoutEffect } = await import('react')

  return {
    useResizeObserver: (
      onResize: (entries: readonly ResizeObserverEntry[]) => void,
      ...refs: readonly { current: Element | null }[]
    ) =>
      useLayoutEffect(() => {
        const elements = refs.flatMap(ref => (ref.current ? [ref.current] : []))
        elements.forEach(element => resizeHandlers.set(element, onResize))

        return () => elements.forEach(element => resizeHandlers.delete(element))
      }, [onResize, refs])
  }
})

const copy = en.settings.screenshot

function deferred<T>() {
  let resolve!: (value: T) => void

  const promise = new Promise<T>(yes => {
    resolve = yes
  })

  return { promise, resolve }
}

function installBridge() {
  let onStatus: (status: ScreenshotStatus) => void = () => {}
  const unsubscribe = vi.fn()

  const api = {
    getSettings: vi.fn<() => Promise<ScreenshotStatus>>(),
    setEnabled: vi.fn<(enabled: boolean) => Promise<ScreenshotStatus>>(),
    setChord: vi.fn<(chord: 'alt' | 'ctrl') => Promise<ScreenshotStatus>>(),
    changeOptions: vi.fn<() => Promise<ScreenshotStatus>>(),
    openPermissionSettings: vi.fn<(kind: 'input' | 'screen') => Promise<void>>().mockResolvedValue(undefined),
    onStatus: vi.fn((callback: (status: ScreenshotStatus) => void) => {
      onStatus = callback

      return unsubscribe
    })
  }

  vi.stubGlobal('hermesDesktop', { screenshot: api })

  return { api, emit: (status: ScreenshotStatus) => onStatus(status), unsubscribe }
}

/** The page's Capture group: the section its heading heads. */
const captureGroup = () => screen.getByRole('heading', { name: appshotCopy('en').capture }).closest('section')!

async function click(element: HTMLElement) {
  await act(async () => fireEvent.click(element))
}

beforeEach(() => {
  // Radix' select scrolls its chosen option into view; jsdom has no layout.
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  $appshotShutterSound.set(true)
  $shellChoice.set(null)
})

describe('ScreenshotSettings', () => {
  it('requires opt-in and explicit permission retry before claiming the shortcut is ready', async () => {
    const { api, emit, unsubscribe } = installBridge()
    const initial = deferred<ScreenshotStatus>()
    const enabling = deferred<ScreenshotStatus>()
    api.getSettings.mockReturnValue(initial.promise)
    api.setEnabled.mockReturnValueOnce(enabling.promise)
    const view = render(<ScreenshotSettings />)
    const toggle = screen.getByRole('switch', { name: copy.enabledTitle })

    expect(toggle).toHaveProperty('disabled', true)
    expect(toggle).toHaveProperty('ariaChecked', 'false')
    expect(api.setEnabled).not.toHaveBeenCalled()
    await act(async () => initial.resolve({ enabled: false, state: 'disabled' }))
    await click(toggle)
    expect(api.setEnabled).toHaveBeenLastCalledWith(true)
    expect(toggle).toHaveProperty('ariaChecked', 'false')
    expect(screen.queryByText(copy.ready)).toBeNull()
    await act(async () => enabling.resolve({ enabled: true, state: 'input-permission' }))
    expect(toggle).toHaveProperty('ariaChecked', 'true')
    expect(screen.getByText(copy.inputPermission)).toBeTruthy()
    expect(screen.queryByText(copy.ready)).toBeNull()

    await click(screen.getByRole('button', { name: copy.openSettings }))
    expect(api.openPermissionSettings).toHaveBeenLastCalledWith('input')
    expect(api.setEnabled).toHaveBeenCalledTimes(1)
    api.setEnabled.mockResolvedValueOnce({ enabled: true, state: 'screen-permission' })
    await click(screen.getByRole('button', { name: copy.retry }))
    expect(api.setEnabled).toHaveBeenLastCalledWith(true)
    expect(screen.getByText(copy.screenPermission)).toBeTruthy()
    await click(screen.getByRole('button', { name: copy.openSettings }))
    expect(api.openPermissionSettings).toHaveBeenLastCalledWith('screen')

    api.setEnabled.mockResolvedValueOnce({ enabled: true, state: 'starting' })
    await click(screen.getByRole('button', { name: copy.retry }))
    expect(screen.getByText(copy.starting)).toBeTruthy()
    expect(screen.queryByText(copy.ready)).toBeNull()
    await act(async () => emit({ enabled: true, state: 'ready' }))
    expect(screen.getByText(copy.ready)).toBeTruthy()
    api.setEnabled.mockResolvedValueOnce({ enabled: false, state: 'disabled' })
    await click(toggle)
    expect(api.setEnabled).toHaveBeenLastCalledWith(false)
    expect(toggle).toHaveProperty('ariaChecked', 'false')
    expect(screen.queryByText(copy.ready)).toBeNull()
    view.unmount()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('keeps read, write, and permission failures recoverable without claiming success', async () => {
    const { api, emit } = installBridge()
    api.getSettings.mockRejectedValueOnce(new Error('IPC unavailable'))
    render(<ScreenshotSettings />)
    const toggle = screen.getByRole('switch', { name: copy.enabledTitle })
    expect(await screen.findByText(copy.loadFailed)).toBeTruthy()
    expect(toggle).toHaveProperty('disabled', true)
    expect(api.setEnabled).not.toHaveBeenCalled()

    api.getSettings.mockResolvedValueOnce({ enabled: false, state: 'disabled' })
    await click(screen.getByRole('button', { name: copy.retry }))
    expect(toggle).toHaveProperty('disabled', false)
    api.setEnabled.mockImplementationOnce(async () => {
      emit({ enabled: false, state: 'disabled' })
      throw new Error('Unconfirmed write')
    })
    await click(toggle)
    expect(screen.getByText(copy.saveFailed)).toBeTruthy()
    expect(toggle).toHaveProperty('ariaChecked', 'false')
    expect(screen.queryByText(copy.ready)).toBeNull()

    // A write may have landed even if IPC rejected: reread, don't guess.
    api.getSettings.mockResolvedValueOnce({ enabled: true, state: 'screen-permission' })
    await click(screen.getByRole('button', { name: copy.retry }))
    expect(toggle).toHaveProperty('ariaChecked', 'true')
    api.openPermissionSettings.mockRejectedValueOnce(new Error('Cannot open settings'))
    await click(screen.getByRole('button', { name: copy.openSettings }))
    expect(screen.getByText(copy.permissionFailed)).toBeTruthy()
    expect(screen.queryByText(copy.ready)).toBeNull()

    // Manual permission recovery must restart the listener, not just reread.
    api.setEnabled.mockResolvedValueOnce({ enabled: true, state: 'unavailable' })
    await click(screen.getByRole('button', { name: copy.retry }))
    expect(api.setEnabled).toHaveBeenCalledTimes(2)
    expect(screen.getByText(copy.unavailable)).toBeTruthy()
    api.setEnabled.mockResolvedValueOnce({ enabled: true, state: 'ready' })
    await click(screen.getByRole('button', { name: copy.retry }))
    expect(screen.getByText(copy.ready)).toBeTruthy()
  })

  it('keeps newer native status over stale reads and hides without the native capability', async () => {
    const { api, emit, unsubscribe } = installBridge()
    const initial = deferred<ScreenshotStatus>()
    api.getSettings.mockReturnValue(initial.promise)
    const view = render(<ScreenshotSettings />)
    await act(async () => emit({ enabled: false, state: 'disabled' }))
    await act(async () => initial.resolve({ enabled: true, state: 'ready' }))
    expect(screen.getByRole('switch', { name: copy.enabledTitle })).toHaveProperty('ariaChecked', 'false')
    expect(screen.queryByText(copy.ready)).toBeNull()
    expect(api.setEnabled).not.toHaveBeenCalled()
    view.unmount()
    expect(unsubscribe).toHaveBeenCalledOnce()

    vi.stubGlobal('hermesDesktop', {})
    const unsupported = render(<ScreenshotSettings />)
    expect(unsupported.container.childElementCount).toBe(0)
  })

  it('shows Windows copy and offers the chord only when main reports one', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')

    try {
      const { api, emit } = installBridge()
      api.getSettings.mockResolvedValueOnce({ enabled: true, state: 'ready' })
      render(<ScreenshotSettings />)
      expect(await screen.findByText(copy.ready)).toBeTruthy()
      expect(screen.getByText(copy.enabledDescWindows)).toBeTruthy()
      expect(screen.queryByText(copy.enabledDesc)).toBeNull()
      expect(screen.queryByText(copy.chordTitle)).toBeNull()

      await act(async () => emit({ enabled: true, state: 'ready', chord: 'alt' }))
      const pressed = (name: string) => screen.getByRole('radio', { name }).getAttribute('aria-checked')
      expect(screen.getByText(copy.chordTitle)).toBeTruthy()
      expect(pressed(copy.chordAlt)).toBe('true')
      api.setChord.mockResolvedValueOnce({ enabled: true, state: 'ready', chord: 'ctrl' })
      await click(screen.getByRole('radio', { name: copy.chordCtrl }))
      expect(api.setChord).toHaveBeenCalledExactlyOnceWith('ctrl')
      expect(pressed(copy.chordCtrl)).toBe('true')
      expect(api.setEnabled).not.toHaveBeenCalled()

      // An unconfirmed write keeps the last confirmed chord and says so.
      api.setChord.mockRejectedValueOnce(new Error('Unconfirmed write'))
      await click(screen.getByRole('radio', { name: copy.chordAlt }))
      expect(api.setChord).toHaveBeenLastCalledWith('alt')
      expect(screen.getByText(copy.saveFailed)).toBeTruthy()
      expect(pressed(copy.chordCtrl)).toBe('true')
    } finally {
      platform.mockRestore()
    }
  })

  it('gives the three shortcut choices the full row below their description, not a column beside it', async () => {
    const { api } = installBridge()
    api.getSettings.mockResolvedValueOnce({ enabled: true, state: 'ready', chord: 'alt' })
    render(<ScreenshotSettings />)

    const choices = await screen.findByRole('radiogroup', { name: copy.chordTitle })
    expect(within(choices).getAllByRole('radio')).toHaveLength(3)
    const row = choices.closest<HTMLElement>('[data-slot="settings-row"]')!
    expect(row.hasAttribute('data-wide')).toBe(true)
    // A wide row's own control slot is on the title's line: the choices come after the description.
    const description = within(row).getByText(copy.chordDesc)
    expect(description.compareDocumentPosition(choices) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps the macOS copy off Windows', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')

    try {
      const { api } = installBridge()
      api.getSettings.mockResolvedValueOnce({ enabled: false, state: 'disabled' })
      render(<ScreenshotSettings />)
      expect(await screen.findByText(copy.enabledDesc)).toBeTruthy()
      expect(screen.queryByText(copy.enabledDescWindows)).toBeNull()
      expect(screen.queryByText(copy.chordTitle)).toBeNull()
      expect(await screen.findByText(appshotCopy('en').mac)).toBeTruthy()
      expect(screen.queryByText(appshotCopy('en').full)).toBeNull()
    } finally {
      platform.mockRestore()
    }
  })

  it('offers three levels only with the capability and keeps the last confirmed choice after failure', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')

    try {
      const { api } = installBridge()
      const appshots = { level: 'image', destination: 'auto', after: 'forward', sensitive: ['sample.exe'], allowed: [], allowedPasswordManagers: [] } as const
      const settings: ScreenshotStatus = { enabled: true, state: 'ready', chord: 'alt', appshots: { ...appshots, sensitive: ['sample.exe'], allowed: [], minimal: [], info: [], allowedPasswordManagers: [] } }
      api.getSettings.mockResolvedValueOnce(settings)
      render(<ScreenshotSettings />)
      const c = appshotCopy('en')
      const full = await screen.findByRole('button', { name: c.full })
      expect(full.getAttribute('aria-pressed')).toBe('false')
      api.changeOptions.mockResolvedValueOnce({ ...settings, appshots: { ...settings.appshots!, level: 'full' } })
      await click(full)
      expect(api.changeOptions).toHaveBeenCalledExactlyOnceWith({ level: 'full' })
      expect(full.getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByText(c.content)).toBeTruthy()
      expect(api.setEnabled).not.toHaveBeenCalled()
      expect(api.setChord).not.toHaveBeenCalled()

      api.changeOptions.mockRejectedValueOnce(new Error('Unconfirmed write'))
      await click(screen.getByRole('button', { name: c.info }))
      expect(api.changeOptions).toHaveBeenLastCalledWith({ level: 'info' })
      expect(screen.getByText(copy.saveFailed)).toBeTruthy()
      expect(full.getAttribute('aria-pressed')).toBe('true')
    } finally {
      platform.mockRestore()
    }
  })

  it('keeps macOS to the picture and the shortcut, without the Windows-only groups', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')

    try {
      const { api } = installBridge()
      api.getSettings.mockResolvedValueOnce({ enabled: true, state: 'ready' })
      render(<ScreenshotSettings />)
      const c = appshotCopy('en')
      expect(await screen.findByText(c.mac)).toBeTruthy()
      expect(screen.getByRole('switch', { name: copy.enabledTitle })).toBeTruthy()
      expect(within(screen.getByRole('list', { name: c.includes })).getAllByRole('listitem')).toHaveLength(1)
      expect(screen.getByText(c.parts.image)).toBeTruthy()

      // Capture holds only the shutter sound here: macOS has no appshot options.
      expect(within(captureGroup()).getAllByRole('switch')).toEqual([
        screen.getByRole('switch', { name: c.shutterSound })
      ])

      for (const hidden of [
        c.level,
        c.after,
        c.destination,
        c.sensitive,
        c.blocked,
        c.frontTitle,
        c.neverTitle,
        c.askFirst,
        c.learnMore
      ]) {
        expect(screen.queryByText(hidden)).toBeNull()
      }

      expect(screen.queryByText(c.parts.text)).toBeNull()
      expect(api.changeOptions).not.toHaveBeenCalled()
    } finally {
      platform.mockRestore()
    }
  })
})

const APPSHOTS = {
  level: 'info',
  destination: 'auto',
  after: 'forward',
  sensitive: ['signal.exe', 'mytool.exe'],
  allowed: ['mytool.exe'],
  minimal: [],
  info: [],
  allowedPasswordManagers: []
} satisfies ScreenshotStatus['appshots']

const WINDOWS: ScreenshotStatus = {
  enabled: true,
  state: 'ready',
  chord: 'ctrl',
  appshots: APPSHOTS,
  blocked: ['1Password', 'Bitwarden']
}

async function renderWindows(status: ScreenshotStatus = WINDOWS) {
  const bridge = installBridge()
  bridge.api.getSettings.mockResolvedValueOnce(status)
  const view = render(<ScreenshotSettings />)
  await screen.findByRole('button', { name: appshotCopy('en').full })

  return { ...bridge, view }
}

describe('Appshots page', () => {
  const c = appshotCopy('en')

  it('seats the page on the redesign card', () => {
    $shellChoice.set(true)
    const { container } = render(<AppshotSettingsPage />)

    expect(container.querySelector('.global-settings-card')).toBeTruthy()
  })

  it('explains the confirmed level in the explainer and follows a new one', async () => {
    const { api } = await renderWindows()
    const parts = () =>
      within(screen.getAllByRole('list', { name: c.includes })[0]!)
        .getAllByRole('listitem')
        .map(item => item.textContent)

    expect(screen.getByText(c.explainerLead(c.keys.ctrl))).toBeTruthy()
    expect(parts()).toEqual([c.parts.image, c.parts.info])
    expect(screen.getByText(c.summary.info)).toBeTruthy()

    api.changeOptions.mockResolvedValueOnce({ ...WINDOWS, appshots: { ...APPSHOTS, level: 'full' } })
    await click(screen.getByRole('button', { name: c.full }))

    expect(api.changeOptions).toHaveBeenCalledExactlyOnceWith({ level: 'full' })
    expect(parts()).toEqual([c.parts.image, c.parts.info, c.parts.text, c.parts.links])
    expect(screen.getByText(c.summary.full)).toBeTruthy()
  })

  it('promises the window in front, what is never read even there, and who asks first', async () => {
    await renderWindows()

    expect(screen.getByText(c.frontTitle)).toBeTruthy()
    expect(screen.getByText(c.frontText)).toBeTruthy()
    expect(
      within(screen.getByRole('list', { name: c.neverTitle }))
        .getAllByRole('listitem')
        .map(item => item.textContent)
    ).toEqual([...c.never])
    expect(screen.getByText(c.askFirst)).toBeTruthy()
    expect(screen.getByText(c.askFirstText)).toBeTruthy()
  })

  it('says keys are hidden only at levels that read text, following the confirmed level', async () => {
    const { api } = await renderWindows()
    expect(screen.getByText(c.secretsTitle)).toBeTruthy()

    api.changeOptions.mockResolvedValueOnce({ ...WINDOWS, appshots: { ...APPSHOTS, level: 'image' } })
    await click(screen.getByRole('button', { name: c.image }))
    expect(screen.queryByText(c.secretsTitle)).toBeNull()
    expect(screen.getByText(c.neverTitle)).toBeTruthy()

    api.changeOptions.mockResolvedValueOnce({ ...WINDOWS, appshots: { ...APPSHOTS, level: 'full' } })
    await click(screen.getByRole('button', { name: c.full }))
    expect(screen.getByText(c.secretsTitle)).toBeTruthy()
  })

  it('lands the appshot in the Hermes window composer, where the chip waits in its slot', async () => {
    const { view } = await renderWindows()
    const composer = view.container.querySelector('[data-appshot-demo] [data-demo-hermes] [data-demo-composer]')

    expect(composer?.querySelector('[data-demo-chip] [data-demo-thumb] [data-demo-mock="thumb"]')).toBeTruthy()
    // The copy that flies there is the app window the keys captured.
    expect(view.container.querySelector('[data-demo-mock="window"]')).toBeTruthy()
    expect(view.container.querySelector('[data-demo-mock="ghost"]')).toBeTruthy()
  })

  it('reveals what the confirmed level reads above the chip and follows a new level', async () => {
    const { api, view } = await renderWindows()
    const badge = () => view.container.querySelector('[data-demo-composer] [data-demo-chip] [data-demo-badge]')
    const rows = () => [...view.container.querySelectorAll('[data-demo-context] [data-demo-row]')].map(row => row.textContent)

    expect(badge()).toBeTruthy()
    expect(rows()).toEqual([c.partsShort.info])

    api.changeOptions.mockResolvedValueOnce({ ...WINDOWS, appshots: { ...APPSHOTS, level: 'full' } })
    await click(screen.getByRole('button', { name: c.full }))
    expect(badge()).toBeTruthy()
    expect(rows()).toEqual([c.partsShort.text, c.partsShort.links, c.partsShort.info])

    // The picture alone is the chip with nothing more: no "+", no rows.
    api.changeOptions.mockResolvedValueOnce({ ...WINDOWS, appshots: { ...APPSHOTS, level: 'image' } })
    await click(screen.getByRole('button', { name: c.image }))
    expect(badge()).toBeNull()
    expect(rows()).toEqual([])
    expect(view.container.querySelector('[data-demo-composer] [data-demo-chip]')).toBeTruthy()
  })

  /** The composed scene: Hermes brought forward over the receding app, the chip in the composer with
   *  the level's "+" and rows, no copy in flight, no flash. */
  function expectFinalScene(container: HTMLElement) {
    expect(container.querySelector('[data-appshot-demo]')?.getAttribute('data-demo-front')).toBe('hermes')
    expect(container.querySelector('[data-demo-composer] [data-demo-chip] [data-demo-badge]')).toBeTruthy()
    expect(container.querySelectorAll('[data-demo-context] [data-demo-row]')).toHaveLength(1)
    expect(container.querySelector('[data-demo-mock="ghost"]')).toBeNull()
    expect(container.querySelector('[data-demo-flash]')).toBeNull()
  }

  it('lets the explainer animation be paused on its composed scene and resumed', async () => {
    const { view } = await renderWindows()
    const demo = () => view.container.querySelector('[data-appshot-demo]')?.getAttribute('data-appshot-demo')

    expect(demo()).toBe('playing')
    await click(screen.getByRole('button', { name: c.pause }))
    expect(demo()).toBe('paused')
    expectFinalScene(view.container)
    expect(screen.queryByRole('button', { name: c.pause })).toBeNull()
    await click(screen.getByRole('button', { name: c.play }))
    expect(demo()).toBe('playing')
    expect(view.container.querySelector('[data-demo-mock="ghost"]')).toBeTruthy()
  })

  it('shows the composed scene without motion or a pause control under reduced motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    const { view } = await renderWindows()

    expect(view.container.querySelector('[data-appshot-demo]')?.getAttribute('data-appshot-demo')).toBe('still')
    expectFinalScene(view.container)
    expect(screen.queryByRole('button', { name: c.pause })).toBeNull()
    expect(screen.queryByRole('button', { name: c.play })).toBeNull()
  })

  it('keeps the app in front and flies nothing when Hermes stays in the background', async () => {
    const { api, view } = await renderWindows()
    const demo = () => view.container.querySelector('[data-appshot-demo]')!

    api.changeOptions.mockResolvedValueOnce({ ...WINDOWS, appshots: { ...APPSHOTS, after: 'background' } })
    await click(screen.getByRole('button', { name: c.background }))

    expect(demo().getAttribute('data-appshot-demo')).toBe('playing')
    expect(demo().getAttribute('data-demo-front')).toBe('app')
    // The real one only flashes: the chip and its rows still appear in Hermes' composer.
    expect(demo().querySelector('[data-demo-flash]')).toBeTruthy()
    expect(demo().querySelector('[data-demo-mock="ghost"]')).toBeNull()
    expect(demo().querySelector('[data-demo-composer] [data-demo-chip] [data-demo-badge]')).toBeTruthy()
    expect(demo().querySelectorAll('[data-demo-context] [data-demo-row]')).toHaveLength(1)
  })

  it('sleeps while scrolled out of view and resumes where it was', async () => {
    const observers = new Map<Element, IntersectionObserverCallback>()

    vi.stubGlobal(
      'IntersectionObserver',
      class {
        readonly callback: IntersectionObserverCallback
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback
        }
        observe(element: Element) {
          observers.set(element, this.callback)
        }
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return []
        }
      }
    )
    const { view } = await renderWindows()
    const stage = view.container.querySelector<HTMLElement>('[data-appshot-stage]')!
    const report = (isIntersecting: boolean) =>
      act(async () =>
        observers.get(stage)!([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver)
      )

    await report(false)
    expect(stage.hasAttribute('data-demo-offscreen')).toBe(true)
    // Not the final-state switch: the loop keeps its place.
    expect(stage.querySelector('[data-appshot-demo]')?.getAttribute('data-appshot-demo')).toBe('playing')
    expect(stage.querySelector('[data-demo-mock="ghost"]')).toBeTruthy()
    await report(true)
    expect(stage.hasAttribute('data-demo-offscreen')).toBe(false)
  })

  // Chromium keeps a just-started animation's keyframes resolved against the stage's old size, so a
  // resize must start the scene over on the new one.
  it('starts the scene over when its stage is resized, not for its first size or sub-pixel noise', async () => {
    const { view } = await renderWindows()
    const stage = view.container.querySelector<HTMLElement>('[data-appshot-stage]')!
    const scene = () => stage.querySelector('[data-appshot-demo]')
    const report = (width: number, height = 224) =>
      act(async () => resizeHandlers.get(stage)!([{ contentRect: { width, height } } as ResizeObserverEntry]))

    const mounted = scene()
    await report(261)
    await report(261.4, 224.3)
    expect(scene()).toBe(mounted)

    await report(405)
    const resized = scene()
    expect(resized).not.toBe(mounted)
    expect(resized?.getAttribute('data-appshot-demo')).toBe('playing')
    expect(resized?.querySelector('[data-demo-mock="ghost"]')).toBeTruthy()

    await report(405.6)
    expect(scene()).toBe(resized)
  })

  it('changes where an appshot goes and whether Hermes comes forward', async () => {
    const { api } = await renderWindows()
    api.changeOptions.mockResolvedValue(WINDOWS)

    await click(screen.getByRole('button', { name: c.background }))
    expect(api.changeOptions).toHaveBeenLastCalledWith({ after: 'background' })
    await click(screen.getByRole('button', { name: c.new }))
    expect(api.changeOptions).toHaveBeenLastCalledWith({ destination: 'new' })
  })

  it('clicks like a camera by default, says so right after After capture, and keeps a change in this app', async () => {
    const { api } = await renderWindows()
    const shutter = within(captureGroup()).getByRole('switch', { name: c.shutterSound })
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

    expect(screen.getAllByRole('switch', { name: c.shutterSound })).toEqual([shutter])
    expect(follows(screen.getByRole('group', { name: c.after }), shutter)).toBe(true)
    expect(follows(shutter, screen.getByRole('group', { name: c.destination }))).toBe(true)
    expect(screen.getByText(c.shutterSoundDesc)).toBeTruthy()
    expect(shutter.getAttribute('aria-checked')).toBe('true')

    await click(shutter)
    expect($appshotShutterSound.get()).toBe(false)
    expect(shutter.getAttribute('aria-checked')).toBe('false')
    await click(shutter)
    expect($appshotShutterSound.get()).toBe(true)
    expect(shutter.getAttribute('aria-checked')).toBe('true')
    expect(api.changeOptions).not.toHaveBeenCalled()
  })

  it('offers the shutter sound on macOS too, in a Capture group of its own', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')

    try {
      const { api } = installBridge()
      api.getSettings.mockResolvedValueOnce({ enabled: true, state: 'ready' })
      render(<ScreenshotSettings />)
      await screen.findByRole('heading', { name: c.capture })
      const shutter = within(captureGroup()).getByRole('switch', { name: c.shutterSound })

      expect(shutter.getAttribute('aria-checked')).toBe('true')
      await click(shutter)
      expect($appshotShutterSound.get()).toBe(false)
      expect(shutter.getAttribute('aria-checked')).toBe('false')
      expect(api.changeOptions).not.toHaveBeenCalled()
    } finally {
      platform.mockRestore()
    }
  })

  it('lists sensitive apps by name and changes, removes and resets them through main', async () => {
    const { api } = await renderWindows()
    api.changeOptions.mockResolvedValue(WINDOWS)

    expect(screen.getByText('Signal')).toBeTruthy()
    expect(screen.getByText('signal.exe')).toBeTruthy()
    expect(screen.getByText('mytool')).toBeTruthy()
    const signal = screen.getByRole('switch', { name: c.alwaysFor('Signal') })
    const mytool = screen.getByRole('switch', { name: c.alwaysFor('mytool') })
    expect(signal.getAttribute('aria-checked')).toBe('false')
    expect(mytool.getAttribute('aria-checked')).toBe('true')

    await click(signal)
    expect(api.changeOptions).toHaveBeenLastCalledWith({ allow: 'signal.exe' })
    await click(mytool)
    expect(api.changeOptions).toHaveBeenLastCalledWith({ ask: 'mytool.exe' })
    await click(screen.getByRole('button', { name: c.removeFor('Signal') }))
    expect(api.changeOptions).toHaveBeenLastCalledWith({ remove: 'signal.exe' })
    await click(screen.getByRole('button', { name: c.reset }))
    expect(api.changeOptions).toHaveBeenLastCalledWith({ reset: true })
    expect(within(screen.getByRole('list', { name: c.blocked })).getByText('Bitwarden')).toBeTruthy()
  })

  it.each(['info', 'full'] as const)('shows the most each allowed entry may give at %s, and changes it through main', async level => {
    const appshots = {
      ...APPSHOTS,
      level,
      sensitive: ['signal.exe', 'slack.exe', 'mytool.exe', 'web.whatsapp.com'],
      allowed: ['slack.exe', 'mytool.exe', 'web.whatsapp.com'],
      minimal: ['web.whatsapp.com'],
      info: ['slack.exe'],
      allowedPasswordManagers: ['keepassxc.exe']
    }

    const { api } = await renderWindows({ ...WINDOWS, appshots })
    const scope = (name: string) => screen.getByRole('combobox', { name: c.scopeFor(name) })

    const pick = async (name: string, option: string) => {
      fireEvent.keyDown(scope(name), { key: 'Enter' })
      expect(screen.getAllByRole('option').map(item => item.textContent)).toEqual([c.scopeMinimal, c.info, c.full])
      await act(async () => fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' }))
    }

    // One per allowed entry: not for one that asks, nor for a password manager, whose scope is fixed.
    // At "app info" too, the entry without a limit looks unlike the limited one: a raised level gives its text.
    expect(screen.getAllByRole('combobox').map(item => item.textContent)).toEqual([c.info, c.full, c.scopeMinimal])
    expect(screen.getAllByRole('combobox')).toEqual([scope('Slack'), scope('mytool'), scope('web.whatsapp.com')])

    // Main confirms the scope; the row follows what it said, not the click.
    api.changeOptions.mockResolvedValueOnce({ ...WINDOWS, appshots: { ...appshots, minimal: ['web.whatsapp.com', 'mytool.exe'] } })
    await pick('mytool', c.scopeMinimal)
    expect(api.changeOptions).toHaveBeenCalledExactlyOnceWith({ scope: { entry: 'mytool.exe', scope: 'minimal' } })
    expect(scope('mytool').textContent).toBe(c.scopeMinimal)

    api.changeOptions.mockResolvedValueOnce({ ...WINDOWS, appshots: { ...appshots, minimal: ['web.whatsapp.com'], info: ['slack.exe', 'mytool.exe'] } })
    await pick('mytool', c.info)
    expect(api.changeOptions).toHaveBeenLastCalledWith({ scope: { entry: 'mytool.exe', scope: 'info' } })
    expect(scope('mytool').textContent).toBe(c.info)

    api.changeOptions.mockResolvedValueOnce({ ...WINDOWS, appshots: { ...appshots, info: ['mytool.exe'] } })
    await pick('Slack', c.full)
    expect(api.changeOptions).toHaveBeenLastCalledWith({ scope: { entry: 'slack.exe', scope: 'full' } })
    expect(scope('Slack').textContent).toBe(c.full)

    api.changeOptions.mockRejectedValueOnce(new Error('Unconfirmed write'))
    await pick('web.whatsapp.com', c.full)
    expect(api.changeOptions).toHaveBeenLastCalledWith({ scope: { entry: 'web.whatsapp.com', scope: 'full' } })
    expect(scope('web.whatsapp.com').textContent).toBe(c.scopeMinimal)
  })

  it('hides what an allowed entry gives at Screenshot only, where it is the picture either way', async () => {
    await renderWindows({ ...WINDOWS, appshots: { ...APPSHOTS, level: 'image', minimal: ['mytool.exe'] } })
    expect(screen.getByRole('switch', { name: c.alwaysFor('mytool') }).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('lists a password manager only while it is always allowed, and switching it off revokes that', async () => {
    const { api } = await renderWindows({ ...WINDOWS, appshots: { ...APPSHOTS, allowedPasswordManagers: ['keepassxc.exe'] } })
    const row = () => screen.queryByRole('switch', { name: c.alwaysFor('KeePassXC') })

    expect(row()?.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(c.passwordManagerRow)).toBeTruthy()
    // The switch is its only control, and it stands after the sensitive entries.
    expect(screen.queryByRole('button', { name: c.removeFor('KeePassXC') })).toBeNull()
    expect(within(row()!.closest('section')!).getAllByRole('switch').map(item => item.getAttribute('aria-label'))).toEqual(
      ['Signal', 'mytool', 'KeePassXC'].map(c.alwaysFor)
    )

    api.changeOptions.mockResolvedValueOnce(WINDOWS)
    await click(row()!)
    expect(api.changeOptions).toHaveBeenCalledExactlyOnceWith({ ask: 'keepassxc.exe' })
    expect(row()).toBeNull()
    expect(screen.queryByText(c.passwordManagerRow)).toBeNull()
  })

  it('explains a rejected app name inline and clears the field after an add main confirmed', async () => {
    const { api } = await renderWindows()

    await click(screen.getByRole('button', { name: c.addApp }))
    const field = screen.getByRole('textbox', { name: c.addLabel })
    expect(field.ownerDocument.activeElement).toBe(field)

    fireEvent.change(field, { target: { value: 'my tool' } })
    await click(screen.getByRole('button', { name: c.add }))
    expect(screen.getByRole('alert').textContent).toBe(c.invalid)
    expect(field.getAttribute('aria-invalid')).toBe('true')

    fireEvent.change(field, { target: { value: 'Signal.exe' } })
    expect(screen.queryByRole('alert')).toBeNull()
    await click(screen.getByRole('button', { name: c.add }))
    expect(screen.getByRole('alert').textContent).toBe(c.duplicate('Signal'))
    expect(api.changeOptions).not.toHaveBeenCalled()

    // Main refuses a password manager on this list: say where it is listed instead.
    fireEvent.change(field, { target: { value: 'KeePassXC.exe' } })
    await click(screen.getByRole('button', { name: c.add }))
    expect(screen.getByRole('alert').textContent).toBe(c.addPasswordManager)
    expect(api.changeOptions).not.toHaveBeenCalled()

    // An unconfirmed write keeps what was typed.
    api.changeOptions.mockRejectedValueOnce(new Error('Unconfirmed write'))
    fireEvent.change(field, { target: { value: ' Notes.EXE ' } })
    await click(screen.getByRole('button', { name: c.add }))
    expect(api.changeOptions).toHaveBeenLastCalledWith({ add: 'notes.exe' })
    expect(field).toHaveProperty('value', ' Notes.EXE ')

    api.changeOptions.mockResolvedValueOnce({
      ...WINDOWS,
      appshots: { ...APPSHOTS, sensitive: [...APPSHOTS.sensitive, 'notes.exe'] }
    })
    await click(screen.getByRole('button', { name: c.add }))
    expect(api.changeOptions).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('textbox', { name: c.addLabel })).toHaveProperty('value', '')
    expect(screen.getByText('notes.exe')).toBeTruthy()

    fireEvent.keyDown(screen.getByRole('textbox', { name: c.addLabel }), { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: c.addLabel })).toBeNull()
    expect(screen.getByRole('button', { name: c.addApp }).ownerDocument.activeElement).toBe(
      screen.getByRole('button', { name: c.addApp })
    )
  })

  it('lists a sensitive site by the site with its product, and adds one typed as the address bar shows it', async () => {
    const appshots = { ...APPSHOTS, sensitive: ['web.whatsapp.com', 'chat.example.org'], allowed: ['chat.example.org'] }
    const { api } = await renderWindows({ ...WINDOWS, appshots })
    api.changeOptions.mockResolvedValue({ ...WINDOWS, appshots })

    expect(screen.getByText('web.whatsapp.com')).toBeTruthy()
    expect(screen.getByText('WhatsApp Web')).toBeTruthy()
    // A site without a known product says what it is.
    expect(screen.getByText('chat.example.org')).toBeTruthy()
    expect(screen.getByText(c.website)).toBeTruthy()
    const whatsapp = screen.getByRole('switch', { name: c.alwaysFor('web.whatsapp.com') })
    expect(whatsapp.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('switch', { name: c.alwaysFor('chat.example.org') }).getAttribute('aria-checked')).toBe('true')

    await click(whatsapp)
    expect(api.changeOptions).toHaveBeenLastCalledWith({ allow: 'web.whatsapp.com' })
    await click(screen.getByRole('button', { name: c.removeFor('chat.example.org') }))
    expect(api.changeOptions).toHaveBeenLastCalledWith({ remove: 'chat.example.org' })
    api.changeOptions.mockClear()

    await click(screen.getByRole('button', { name: c.addApp }))
    const field = screen.getByRole('textbox', { name: c.addLabel })
    fireEvent.change(field, { target: { value: 'example.com/a/b' } })
    await click(screen.getByRole('button', { name: c.add }))
    expect(screen.getByRole('alert').textContent).toBe(c.invalid)
    fireEvent.change(field, { target: { value: 'https://Web.WhatsApp.com/' } })
    await click(screen.getByRole('button', { name: c.add }))
    expect(screen.getByRole('alert').textContent).toBe(c.duplicate('web.whatsapp.com'))
    expect(api.changeOptions).not.toHaveBeenCalled()

    fireEvent.change(field, { target: { value: 'https://Mail.Example.com/' } })
    await click(screen.getByRole('button', { name: c.add }))
    expect(api.changeOptions).toHaveBeenCalledExactlyOnceWith({ add: 'mail.example.com' })
  })

  it('offers another page the gesture as one row with its keys, leading to the Appshots page', async () => {
    const { api } = installBridge()
    api.getSettings.mockResolvedValueOnce(WINDOWS)
    render(<AppshotShortcutLink />)
    const link = await screen.findByRole('button', { name: new RegExp(`^${copy.enabledTitle}`) })

    expect(await within(link).findByLabelText('Ctrl Ctrl')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: copy.enabledTitle })).toBeNull()
    expect(screen.queryByText(c.explainerTitle)).toBeNull()
    await click(link)
    expect($routeRequest.get()?.path).toBe('/settings?tab=appshots')
  })
})
