import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { $commandPaletteOpen, $commandPalettePage, $commandPaletteSeed } from '@/store/command-palette'
import { $routeRequest } from '@/store/recovery-requests'
import { $shellChoice } from '@/store/shell-variant'

import type { ScreenshotStatus } from '../../../electron/command-screenshot-types'

import { KeybindSettings } from './keybind-settings'

const initialChoice = $shellChoice.get()

beforeEach(() => {
  $shellChoice.set(true)
  $commandPaletteOpen.set(false)
  $commandPalettePage.set(null)
  $commandPaletteSeed.set(null)
})

afterEach(() => {
  cleanup()
  $shellChoice.set(initialChoice)
  $commandPaletteOpen.set(false)
  $commandPalettePage.set(null)
  $commandPaletteSeed.set(null)
})

function renderPage() {
  return render(
    <I18nProvider configClient={null} initialLocale="en">
      <KeybindSettings />
    </I18nProvider>
  )
}

describe('Keyboard Shortcuts page search', () => {
  it('searches from the top of the page and matches the command palette row', () => {
    renderPage()

    const field = screen.getByPlaceholderText('Search shortcuts…')

    fireEvent.change(field, { target: { value: 'palette' } })

    expect(screen.getByText('Open command palette')).toBeTruthy()
    // Rows that do not match are not drawn while the query is active.
    expect(screen.queryByText('Open command center')).toBeNull()
  })

  it('offers the full settings search with the exact query when nothing matches', () => {
    renderPage()

    const field = screen.getByPlaceholderText('Search shortcuts…')

    fireEvent.change(field, { target: { value: 'zzzz' } })

    expect(screen.getByText('No settings match “zzzz”')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Search all settings/ }))

    expect($commandPaletteOpen.get()).toBe(true)
    expect($commandPalettePage.get()).toBe('settings')
    expect($commandPaletteSeed.get()).toBe('zzzz')
  })

  it('restores the page categories when the query is cleared', () => {
    renderPage()

    const field = screen.getByPlaceholderText('Search shortcuts…')

    fireEvent.change(field, { target: { value: 'palette' } })
    expect(screen.queryByText('Open settings')).toBeNull()

    fireEvent.change(field, { target: { value: '' } })

    expect(screen.getByText('Open settings')).toBeTruthy()
  })
})

function installBridge(status: ScreenshotStatus = { enabled: false, state: 'disabled' }) {
  const hud = {
    getSettings: vi.fn().mockResolvedValue({ enabled: false, state: 'disabled' }),
    setEnabled: vi.fn().mockResolvedValue({ enabled: false, state: 'disabled' }),
    openPermissionSettings: vi.fn().mockResolvedValue(undefined),
    onStatus: vi.fn(() => () => {})
  }
  const screenshot = {
    getSettings: vi.fn().mockResolvedValue(status),
    setEnabled: vi.fn().mockResolvedValue(status),
    openPermissionSettings: vi.fn().mockResolvedValue(undefined),
    onStatus: vi.fn(() => () => {})
  }

  vi.stubGlobal('hermesDesktop', { hudModifier: hud, screenshot })
}

describe('the Appshot shortcut row', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([true, false])('shows the chord main reports and opens the Appshots page (redesign: %s)', async portal => {
    $shellChoice.set(portal)
    installBridge({ enabled: true, state: 'ready', chord: 'ctrl' })
    renderPage()

    const row = await screen.findByRole('button', { name: /^Appshot shortcut/ })

    expect(await within(row).findByLabelText('Ctrl Ctrl')).toBeTruthy()
    fireEvent.click(row)
    expect($routeRequest.get()?.path).toBe('/settings?tab=appshots')
  })

  it('shows the Command keys where main reports no chord (macOS) and says when the shortcut is off', async () => {
    installBridge()
    renderPage()

    const row = await screen.findByRole('button', { name: /^Appshot shortcut/ })

    expect(await within(row).findByLabelText('⌘ ⌘')).toBeTruthy()
    expect(within(row).getByText('Appshot shortcut is off.')).toBeTruthy()
  })

  it('is not offered where the desktop bridge cannot capture', () => {
    renderPage()

    expect(screen.queryByRole('button', { name: /^Appshot shortcut/ })).toBeNull()
  })
})

describe('Keyboard Shortcuts search and the folded gesture list', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('finds the HUD by keyword inside Advanced and the appshot gesture by its own keywords outside it', () => {
    installBridge()
    const { container } = renderPage()
    const field = screen.getByPlaceholderText('Search shortcuts…')

    fireEvent.change(field, { target: { value: 'modifier' } })

    expect(detailsWithSummary(container, 'Advanced')?.open).toBe(true)
    expect(screen.getByText('Tap to summon HUD')).toBeTruthy()
    // The appshot gesture's copy does not mention modifiers.
    expect(screen.queryByRole('button', { name: /^Appshot shortcut/ })).toBeNull()

    fireEvent.change(field, { target: { value: 'screenshot' } })

    // On the page itself, never folded under Advanced.
    expect(screen.getByRole('button', { name: /^Appshot shortcut/ }).closest('details')).toBeNull()
    expect(screen.queryByText('No settings match “screenshot”')).toBeNull()
  })

  it('folds the lists back closed when the query is cleared', () => {
    installBridge()
    const { container } = renderPage()
    const field = screen.getByPlaceholderText('Search shortcuts…')

    fireEvent.change(field, { target: { value: 'hud' } })
    expect(detailsWithSummary(container, 'Advanced')?.open).toBe(true)

    fireEvent.change(field, { target: { value: '' } })

    expect(detailsWithSummary(container, 'Advanced')?.open).toBe(false)
  })
})

function detailsWithSummary(container: HTMLElement, summary: string) {
  return [...container.querySelectorAll('details')].find(details =>
    details.querySelector('summary')?.textContent?.includes(summary)
  )
}
