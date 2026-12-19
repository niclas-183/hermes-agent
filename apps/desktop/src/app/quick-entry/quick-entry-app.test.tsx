/** Quick Entry composer contracts, including the in-window "Send to" list (#77429, #173104). */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { QuickEntryStatePush } from '@/store/quick-entry'

import { QuickEntryApp } from './quick-entry-app'

const initialHermesDesktop = window.hermesDesktop

describe('QuickEntryApp', () => {
  let pushState: ((payload: QuickEntryStatePush) => void) | undefined

  // jsdom has no scrollIntoView; the item-aligned list focuses its selected item with it.
  beforeAll(() => {
    HTMLElement.prototype.scrollIntoView ??= () => undefined
  })

  beforeEach(() => {
    pushState = undefined
    window.hermesDesktop = {
      quickEntry: {
        dismiss: vi.fn(),
        onShown: vi.fn(() => vi.fn()),
        onState: vi.fn(callback => {
          pushState = callback

          return vi.fn()
        }),
        onLateResult: vi.fn(() => vi.fn()),
        submit: vi.fn()
      }
    } as never
  })

  afterEach(() => {
    cleanup()
    window.hermesDesktop = initialHermesDesktop
    vi.restoreAllMocks()
  })

  it('requires a fresh Enter to pick a replacement window and another to send the preview', async () => {
    const captureWindow = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'unavailable' })
      .mockResolvedValueOnce({ ok: true, attachmentId: 'image', label: 'Notes', preview: 'preview' })
    const submit = vi.fn(async () => ({ ok: true }))
    Object.assign(window.hermesDesktop!.quickEntry!, {
      captureWindow,
      listWindows: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, windows: [{ id: 'one', label: 'Calendar' }] })
        .mockResolvedValueOnce({ ok: true, windows: [{ id: 'two', label: 'Notes' }] }),
      releaseWindow: vi.fn(),
      submit
    })
    render(<QuickEntryApp />)
    act(() => pushState?.({ connected: true, sessions: [] }))
    const draft = screen.getByRole('textbox')
    fireEvent.change(draft, { target: { value: 'review' } })
    fireEvent.click(screen.getByRole('button'))
    await screen.findByRole('option', { name: 'Calendar' })
    const search = screen.getByRole('textbox')
    fireEvent.keyDown(search, { key: 'Enter' })
    const replacement = await screen.findByRole('option', { name: 'Notes' })
    const held = { key: 'Enter', repeat: true }
    // Native buttons need preventDefault, not just an early return from the input handler.
    expect(fireEvent.keyDown(replacement, held)).toBe(false)
    fireEvent.keyDown(search, held)
    expect(captureWindow).toHaveBeenCalledTimes(1)
    await act(async () => {
      fireEvent.keyDown(search, { key: 'Enter' })
    })
    expect(captureWindow.mock.calls).toEqual([['one'], ['two']])
    fireEvent.keyDown(draft, held)
    fireEvent.keyDown(draft, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(draft, { key: 'Enter', isComposing: true })
    expect(submit).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.keyDown(draft, { key: 'Enter' })
    })
    expect(submit).toHaveBeenCalledExactlyOnceWith({ target: 'current', text: 'review', windowAttachment: 'image' })
  })

  it('sends once under StrictMode and ignores a capture across blur and reactivation', async () => {
    let shown!: () => void
    let finish!: (value: unknown) => void
    const releaseWindow = vi.fn()
    const submit = vi.fn(async () => ({ ok: true }))
    Object.assign(window.hermesDesktop!.quickEntry!, {
      captureWindow: () =>
        new Promise(resolve => {
          finish = resolve
        }),
      listWindows: async () => ({ ok: true, windows: [{ id: 'one', label: 'Invoice' }] }),
      onShown: (fn: () => void) => {
        shown = fn
      },
      releaseWindow,
      submit
    })
    render(
      <StrictMode>
        <QuickEntryApp />
      </StrictMode>
    )
    act(() => pushState?.({ connected: true, sessions: [] }))
    fireEvent.click(screen.getByRole('button'))
    fireEvent.click(await screen.findByRole('option', { name: 'Invoice' }))
    act(() => {
      window.dispatchEvent(new Event('blur'))
      shown()
    })
    await act(async () => finish({ ok: true, attachmentId: 'late' }))
    expect(releaseWindow).toHaveBeenCalledWith('late')
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'review' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(submit).toHaveBeenCalledExactlyOnceWith({ target: 'current', text: 'review' })
  })

  it('uses the primary locale for the picker and an expired capture without resetting the draft', async () => {
    Object.assign(window.hermesDesktop!.quickEntry!, {
      listWindows: async () => ({ ok: true, windows: [] }),
      submit: async () => ({ code: 'window-expired', ok: false, message: 'That window capture expired.' })
    })
    render(<QuickEntryApp />)
    act(() => pushState?.({ connected: true, sessions: [] }))
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'review' } })
    act(() => pushState?.({ connected: true, locale: 'ja', sessions: [] }))
    expect(screen.getByRole('button').textContent).toBe('ウィンドウ…')
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(screen.getByRole('alert').textContent).toContain('キャプチャの有効期限')
    expect((input as HTMLInputElement).value).toBe('review')
  })

  it('picks a target from the in-window list without dismissing the draft, then sends there', async () => {
    const { dismiss } = window.hermesDesktop!.quickEntry!
    const submit = vi.fn(async () => ({ ok: true }))
    Object.assign(window.hermesDesktop!.quickEntry!, { submit })
    render(<QuickEntryApp />)
    act(() =>
      pushState?.({ connected: true, locale: 'en', sessions: [{ id: 'session-1', title: 'A recent session' }] })
    )
    const input = screen.getByRole('textbox') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'review' } })
    const target = screen.getByRole('combobox', { name: 'Target chat' })

    fireEvent.click(target)
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
      'Current chat',
      'New chat',
      'A recent session'
    ])
    // Escape with the list open closes only the list.
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.click(target)
    fireEvent.click(screen.getByRole('option', { name: 'A recent session' }))
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(dismiss).not.toHaveBeenCalled()
    expect(input.value).toBe('review')

    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(submit).toHaveBeenCalledExactlyOnceWith({ target: 'session-1', text: 'review' })
  })

  it('dismisses the composer on Escape from the closed target control', () => {
    render(<QuickEntryApp />)
    act(() => pushState?.({ connected: true, locale: 'en', sessions: [] }))
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Target chat' }), { key: 'Escape' })
    expect(window.hermesDesktop!.quickEntry!.dismiss).toHaveBeenCalledTimes(1)
  })
})
