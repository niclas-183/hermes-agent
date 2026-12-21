import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { $commandPaletteOpen, $commandPalettePage, $commandPaletteSeed } from '@/store/command-palette'
import { $routeRequest } from '@/store/recovery-requests'
import { $shellChoice } from '@/store/shell-variant'

import type { ScreenshotStatus } from '../../../electron/command-screenshot-types'

import { KeybindSettings } from './keybind-settings'

const PORTAL_CONTROLS = readFileSync(resolve(process.cwd(), 'src/app/redesign/portal-controls.css'), 'utf8')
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
  it('draws the page field as the boxed Portal search, never the faint underline', () => {
    const { container } = renderPage()

    const field = container.querySelector('[data-slot="settings-page-search"] [data-slot="search-field"]')

    expect(field?.getAttribute('data-variant')).toBe('box')
    // The underline variant recedes to 30% opacity; the boxed one must not.
    expect(field?.className).not.toContain('opacity-30')

    // The glyph rule those attributes key on must keep matching this DOM, and must hold the hint
    // ink whole (the 70% veil measures 4.1:1 dark / 3.4:1 light, under AA).
    expect(
      container.querySelector("[data-slot='settings-page-search'] [data-slot='search-field'][data-variant='box'] > svg")
    ).toBeTruthy()
    expect(PORTAL_CONTROLS.replace(/\s+/g, ' ')).toContain(
      "[data-slot='settings-page-search'] [data-slot='search-field'][data-variant='box'] > svg { color: var(--portal-text-tertiary); }"
    )
  })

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

describe('Keyboard Shortcuts search and the folded disclosures', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('opens the folded All shortcuts list when a binding inside it matches', () => {
    const { container } = renderPage()
    const field = screen.getByPlaceholderText('Search shortcuts…')

    fireEvent.change(field, { target: { value: 'settings' } })

    expect(screen.getByText('Open settings')).toBeTruthy()
    expect(detailsWithSummary(container, 'All shortcuts')?.open).toBe(true)
  })

  it('finds the HUD gesture inside the folded Advanced list and opens it', () => {
    installBridge()
    const { container } = renderPage()
    const field = screen.getByPlaceholderText('Search shortcuts…')

    fireEvent.change(field, { target: { value: 'hud' } })

    const advanced = detailsWithSummary(container, 'Advanced')

    expect(advanced?.open).toBe(true)
    expect(screen.getByText('Tap to summon HUD')).toBeTruthy()
  })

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

    expect(screen.getByRole('button', { name: /^Appshot shortcut/ })).toBeTruthy()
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
    expect(detailsWithSummary(container, 'All shortcuts')?.open).toBe(false)
  })
})

function detailsWithSummary(container: HTMLElement, summary: string) {
  return [...container.querySelectorAll('details')].find(details =>
    details.querySelector('summary')?.textContent?.includes(summary)
  )
}
