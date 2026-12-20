// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'

import type { AppshotDecision } from '../../../electron/command-screenshot-types'

import { AppshotConsent } from './appshot-consent'
import { appshotCopy } from './appshot-copy'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const c = appshotCopy('en')
const LEVELS = ['image', 'info', 'full'] as const

function renderPrompt(level: (typeof LEVELS)[number], app = 'signal.exe') {
  const decide = vi.fn<(choice: AppshotDecision) => void>()

  render(
    <I18nProvider configClient={null}>
      <AppshotConsent decide={decide} prompt={{ app, level }} />
    </I18nProvider>
  )

  return decide
}

describe('AppshotConsent', () => {
  it.each(LEVELS)('names the app and explains only the %s scope, with Cancel focused', level => {
    const decide = renderPrompt(level)
    const prompt = screen.getByRole('alertdialog', { name: c.consentTitle('Signal') })

    expect(prompt.getAttribute('aria-describedby')).toBeTruthy()
    expect(prompt.textContent).toContain(c.consentScope[level])
    expect(prompt.textContent).toContain(c.consentAsk)

    for (const other of LEVELS.filter(item => item !== level)) {
      expect(prompt.textContent).not.toContain(c.consentScope[other])
    }

    const cancel = screen.getByRole('button', { name: c.cancel })
    expect(cancel.ownerDocument.activeElement).toBe(cancel)
    expect(decide).not.toHaveBeenCalled()
  })

  it.each([
    [c.cancel, 'cancel'],
    [c.alwaysFor('Signal'), 'always'],
    [c.once, 'once']
  ] as const)('answers %s with %s once the prompt has been up for 500 ms', (name, decision) => {
    const decide = renderPrompt('full')

    act(() => void vi.advanceTimersByTime(500))
    fireEvent.click(screen.getByRole('button', { name }))

    expect(decide).toHaveBeenCalledExactlyOnceWith(decision)
  })

  it.each([c.alwaysFor('Signal'), c.once])('ignores %s for the first 500 ms, but Cancel works at once', name => {
    const decide = renderPrompt('full')
    const allow = screen.getByRole('button', { name })
    const before = allow.outerHTML

    expect(allow.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(allow)
    act(() => void vi.advanceTimersByTime(499))
    fireEvent.click(allow)
    expect(decide).not.toHaveBeenCalled()

    act(() => void vi.advanceTimersByTime(1))
    // Same button and label: nothing moves when it arms; only its disabled state is gone.
    expect(allow.isConnected).toBe(true)
    expect(allow.getAttribute('aria-disabled')).toBeNull()
    expect(allow.outerHTML).toBe(before.replace(' aria-disabled="true"', ''))
    fireEvent.click(allow)
    expect(decide).toHaveBeenCalledOnce()

    cleanup()
    const early = renderPrompt('full')
    fireEvent.click(screen.getByRole('button', { name: c.cancel }))
    expect(early).toHaveBeenCalledExactlyOnceWith('cancel')
  })

  it('shows an app without a known name by its file name', () => {
    renderPrompt('info', 'mytool.exe')

    expect(screen.getByRole('alertdialog', { name: c.consentTitle('mytool') })).toBeTruthy()
    expect(screen.getByRole('button', { name: c.alwaysFor('mytool') })).toBeTruthy()
  })

  it('names a sensitive site by the site, the entry Always allow stores', () => {
    renderPrompt('image', 'web.whatsapp.com')

    expect(screen.getByRole('alertdialog', { name: c.consentTitle('web.whatsapp.com') })).toBeTruthy()
    expect(screen.getByRole('button', { name: c.alwaysFor('web.whatsapp.com') })).toBeTruthy()
  })
})
