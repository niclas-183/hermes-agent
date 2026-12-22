// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { en } from '@/i18n/en'
import { $capture, resetAllBindings, setBinding } from '@/store/keybinds'

import type { AppshotShortcutIssue, ScreenshotStatus } from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'
import { AppshotShortcutLink, ScreenshotSettings } from './screenshot-settings'

const language = vi.hoisted(() => ({ locale: 'en' }))
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: en, locale: language.locale }) }))
vi.mock('@/hooks/use-resize-observer', () => ({ useResizeObserver: () => undefined }))

const c = appshotCopy('en')
const s = en.settings.screenshot
const q = en.settings.quickEntry
const k = en.keybinds

const ALT: ScreenshotStatus = {
  enabled: true,
  state: 'ready',
  chord: 'alt',
  trigger: 'chord',
  appshots: {
    level: 'info',
    destination: 'auto',
    after: 'forward',
    sensitive: [],
    allowed: [],
    minimal: [],
    info: [],
    allowedPasswordManagers: []
  }
}

const custom = (shortcut: string): ScreenshotStatus => ({ ...ALT, trigger: 'custom', shortcut })

/** The page over a main that registers what it is asked to, unless a test makes it refuse. */
async function open(initial: ScreenshotStatus = ALT) {
  let status = initial

  const api = {
    getSettings: vi.fn(async () => status),
    setEnabled: vi.fn(),
    setChord: vi.fn(async (chord: 'alt' | 'ctrl'): Promise<ScreenshotStatus> => (status = { ...ALT, chord, shortcut: status.shortcut })),
    setShortcut: vi.fn(async (shortcut: string): Promise<ScreenshotStatus> => (status = { ...custom(shortcut), chord: status.chord })),
    recordShortcut: vi.fn(async (_recording: boolean) => undefined),
    changeOptions: vi.fn(),
    openPermissionSettings: vi.fn(),
    onStatus: vi.fn(() => () => undefined)
  }

  vi.stubGlobal('hermesDesktop', { screenshot: api })
  render(<ScreenshotSettings />)
  await screen.findByRole('radiogroup', { name: s.chordTitle })

  return {
    api,
    refuse: (issue: AppshotShortcutIssue) =>
      api.setShortcut.mockImplementationOnce(async () => (status = { ...status, shortcutIssue: issue }))
  }
}

const trigger = (name: string) => screen.getByRole('radio', { name })
const checked = () => screen.getAllByRole('radio').filter(radio => radio.getAttribute('aria-checked') === 'true')
const recorder = () => screen.getByRole('button', { name: new RegExp(`^${c.customShortcut}`) })
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element))
const press = (init: KeyboardEventInit, on = recorder()) => act(async () => void fireEvent.keyDown(on, init))
const CTRL_SHIFT_P = { key: 'P', keyCode: 80, ctrlKey: true, shiftKey: true }

async function record(init: KeyboardEventInit) {
  await click(recorder())
  await press(init)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  $capture.set(null)
  language.locale = 'en'
  resetAllBindings()
})

describe('the appshot trigger', () => {
  it('is one of three; a custom shortcut takes over only once it is recorded and registered', async () => {
    const { api } = await open()
    expect(screen.getAllByRole('radio').map(radio => radio.textContent)).toEqual([s.chordAlt, s.chordCtrl, c.customShortcut])
    expect(checked()).toEqual([trigger(s.chordAlt)])
    expect(screen.queryByText(c.customShortcutDesc)).toBeNull()

    await click(trigger(c.customShortcut))
    expect(checked()).toEqual([trigger(c.customShortcut)])
    expect(api.setShortcut).not.toHaveBeenCalled()
    expect(screen.getByText(c.stillActive(s.chordAlt))).toBeTruthy()

    await click(recorder())
    expect(recorder().textContent).toContain(k.pressKey)
    expect(api.recordShortcut.mock.calls).toEqual([[true]])
    // Hermes's own key bindings stay out of it.
    expect($capture.get()).not.toBeNull()
    await press({ key: 'Control', keyCode: 17, ctrlKey: true })
    expect(api.setShortcut).not.toHaveBeenCalled()
    await press(CTRL_SHIFT_P)

    expect(api.setShortcut).toHaveBeenCalledExactlyOnceWith('Control+Shift+P')
    expect(api.recordShortcut).toHaveBeenLastCalledWith(false)
    expect($capture.get()).toBeNull()
    expect(recorder().querySelector('[data-slot="kbd-group"]')?.getAttribute('aria-label')).toBe('Ctrl Shift P')
    expect(screen.getByText(q.active)).toBeTruthy()
    expect(screen.getByText(c.customShortcutLead('Ctrl+Shift+P'))).toBeTruthy()
    expect(screen.queryByText(c.explainerLead(c.keys.alt))).toBeNull()

    await click(trigger(s.chordCtrl))
    expect(api.setChord).toHaveBeenCalledExactlyOnceWith('ctrl')
    expect(checked()).toEqual([trigger(s.chordCtrl)])
    // It comes back with the choice.
    await click(trigger(c.customShortcut))
    expect(api.setShortcut).toHaveBeenLastCalledWith('Control+Shift+P')
  })

  it('moves with the arrow keys, as one tab stop', async () => {
    const { api } = await open()
    expect(screen.getAllByRole('radio').map(radio => radio.tabIndex)).toEqual([0, -1, -1])
    trigger(s.chordAlt).focus()
    await press({ key: 'ArrowRight' }, trigger(s.chordAlt))
    expect(api.setChord).toHaveBeenCalledExactlyOnceWith('ctrl')
    expect(trigger(s.chordCtrl).ownerDocument.activeElement).toBe(trigger(s.chordCtrl))
    await press({ key: 'ArrowLeft' }, trigger(s.chordCtrl))
    expect(api.setChord).toHaveBeenLastCalledWith('alt')
  })

  it('keeps the shortcut on Escape and when the recorder is left', async () => {
    const { api } = await open(custom('Control+Shift+P'))
    await record({ key: 'Escape', keyCode: 27 })
    expect(recorder().textContent).not.toContain(k.pressKey)
    await click(recorder())
    await act(async () => void fireEvent.blur(recorder()))
    expect(recorder().textContent).not.toContain(k.pressKey)
    expect(api.recordShortcut.mock.calls).toEqual([[true], [false], [true], [false]])
    expect(api.setShortcut).not.toHaveBeenCalled()
  })

  it.each<[AppshotShortcutIssue, string]>([
    [{ reason: 'taken', shortcut: 'Control+Shift+P' }, q.takenBy],
    [{ reason: 'invalid' }, q.invalidShortcut],
    [{ reason: 'windows-key', shortcut: 'Super+Alt+S' }, c.windowsKey],
    [{ reason: 'quick-entry', shortcut: 'Control+Shift+Space' }, c.takenByHermes(q.enabledTitle)],
    [{ reason: 'hud', shortcut: 'Control+Shift+G' }, c.takenByHermes(k.actions['hud.snapToPointer']!)]
  ])('says why main refused one, and what is still active: %o', async (issue, message) => {
    const { refuse } = await open(custom('Alt+F9'))
    refuse(issue)
    await record(CTRL_SHIFT_P)
    expect(screen.getByText(message)).toBeTruthy()
    expect(screen.getByText(c.stillActive('Alt+F9'))).toBeTruthy()
    expect(screen.queryByText(q.active)).toBeNull()
  })

  it("refuses the keys of a Hermes binding, the person's own and the fixed ones, naming it", async () => {
    setBinding('session.new', ['mod+shift+p'])
    const { api } = await open()
    await click(trigger(c.customShortcut))
    await record(CTRL_SHIFT_P)
    expect(screen.getByText(c.takenByHermes(k.actions['session.new']!))).toBeTruthy()
    await record({ key: 'K', keyCode: 75, ctrlKey: true, shiftKey: true })
    expect(screen.getByText(c.takenByHermes(k.actions['composer.sendQueued']!))).toBeTruthy()
    expect(screen.getByText(c.stillActive(s.chordAlt))).toBeTruthy()
    expect(api.setShortcut).not.toHaveBeenCalled()
  })

  it('knows the Hermes binding by the key this layout has it on', async () => {
    // German: the key that types - sits where US has /, and Hermes hears it so with Shift.
    setBinding('session.new', ['mod+shift+/'])
    const { api } = await open(custom('Alt+F9'))
    await record({ key: '_', code: 'Slash', keyCode: 189, ctrlKey: true, shiftKey: true })
    expect(screen.getByText(c.takenByHermes(k.actions['session.new']!))).toBeTruthy()
    expect(api.setShortcut).not.toHaveBeenCalled()
  })

  it('refuses the saved shortcut too when a Hermes binding got it meanwhile', async () => {
    const { api } = await open({ ...ALT, shortcut: 'Control+Shift+P' })
    setBinding('session.new', ['mod+shift+p'])
    await click(trigger(c.customShortcut))
    expect(screen.getByText(c.takenByHermes(k.actions['session.new']!))).toBeTruthy()
    expect(screen.getByText(c.stillActive(s.chordAlt))).toBeTruthy()
    expect(api.setShortcut).not.toHaveBeenCalled()
    // Nothing of it stays behind with the chord.
    await click(trigger(s.chordAlt))
    expect(checked()).toEqual([trigger(s.chordAlt)])
    resetAllBindings()
    await click(trigger(c.customShortcut))
    expect(api.setShortcut).toHaveBeenCalledExactlyOnceWith('Control+Shift+P')
    expect(screen.getByText(q.active)).toBeTruthy()
  })

  it('refuses a key it cannot name', async () => {
    const { api } = await open(custom('Alt+F9'))
    await record({ key: 'ü', keyCode: 186, ctrlKey: true })
    expect(screen.getByText(c.keyUnsupported)).toBeTruthy()
    expect(api.setShortcut).not.toHaveBeenCalled()
  })

  it('warns about a combination AltGr types with, and takes it', async () => {
    const { api } = await open(custom('Alt+F9'))
    expect(screen.queryByText(c.altGrWarning)).toBeNull()
    await record({ key: '@', keyCode: 81, modifierAltGraph: true })
    expect(api.setShortcut).toHaveBeenCalledExactlyOnceWith('Control+Alt+Q')
    expect(screen.getByText(c.altGrWarning)).toBeTruthy()
    expect(screen.getByText(q.active)).toBeTruthy()
  })

  it('warns about a character typed with Shift alone, and takes it', async () => {
    const { api } = await open(custom('Alt+F9'))
    expect(screen.queryByText(c.shiftWarning)).toBeNull()
    await record({ key: 'A', keyCode: 65, shiftKey: true })
    expect(api.setShortcut).toHaveBeenCalledExactlyOnceWith('Shift+A')
    expect(screen.getByText(c.shiftWarning)).toBeTruthy()
  })

  it('names the keys as the rest of the page does in German', async () => {
    language.locale = 'de'
    await open(custom('Control+Shift+P'))
    expect(screen.getByLabelText('Strg Shift P')).toBeTruthy()
    expect(screen.getByText(appshotCopy('de').customShortcutLead('Strg+Shift+P'))).toBeTruthy()
  })

  it('says after a restart that the saved shortcut is taken and which chord stands in, until one is chosen', async () => {
    const { api } = await open({
      ...ALT,
      shortcut: 'Control+Shift+P',
      shortcutIssue: { reason: 'taken', shortcut: 'Control+Shift+P' }
    })

    expect(checked()).toEqual([trigger(c.customShortcut)])
    expect(screen.getByText(q.takenBy)).toBeTruthy()
    expect(screen.getByText(c.stillActive(s.chordAlt))).toBeTruthy()
    expect(screen.getByText(c.explainerLead(c.keys.alt))).toBeTruthy()
    await click(trigger(s.chordAlt))
    expect(api.setChord).toHaveBeenCalledExactlyOnceWith('alt')
    expect(checked()).toEqual([trigger(s.chordAlt)])
  })

  it('shows the active shortcut on the Keyboard Shortcuts row', async () => {
    vi.stubGlobal('hermesDesktop', {
      screenshot: { getSettings: async () => custom('Control+Alt+Q'), onStatus: () => () => undefined }
    })
    render(<AppshotShortcutLink />)
    expect(await screen.findByLabelText('Ctrl Alt Q')).toBeTruthy()
  })
})
