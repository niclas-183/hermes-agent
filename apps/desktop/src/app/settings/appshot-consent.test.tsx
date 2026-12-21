// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buttonVariants } from '@/components/ui/button'
import { I18nProvider } from '@/i18n'

import type { AppshotDecision, AppshotPrompt, AppshotPromptSize } from '../../../electron/command-screenshot-types'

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

function renderPrompt(
  level: (typeof LEVELS)[number],
  app = 'signal.exe',
  fit = vi.fn<(size: AppshotPromptSize) => void>(),
  prompt: AppshotPrompt = { kind: 'sensitive', app, level }
) {
  const decide = vi.fn<(choice: AppshotDecision) => void>()

  render(
    <I18nProvider configClient={null}>
      <AppshotConsent decide={decide} fit={fit} prompt={prompt} />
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

  it('makes both Allow buttons look disabled until they arm, and never Cancel', () => {
    // Button's own disabled look, as the aria-disabled state wears it.
    const disabledLook = buttonVariants()
      .split(/\s+/)
      .filter(name => name.startsWith('disabled:'))
      .map(name => name.replace('disabled:', 'aria-disabled:'))

    const looksDisabled = (button: HTMLElement) =>
      button.getAttribute('aria-disabled') === 'true' && disabledLook.every(name => button.classList.contains(name))

    renderPrompt('full')
    const allows = [c.alwaysFor('Signal'), c.once].map(name => screen.getByRole('button', { name }))
    const cancel = screen.getByRole('button', { name: c.cancel })

    expect(disabledLook).toContain('aria-disabled:opacity-50')
    expect(allows.map(looksDisabled)).toEqual([true, true])
    // Still focusable: only the look and the click are held back, not the tab order.
    expect(allows.map(button => (button as HTMLButtonElement).disabled)).toEqual([false, false])
    // The arming fade stays still under reduced motion.
    expect(allows.every(button => button.classList.contains('motion-reduce:transition-none'))).toBe(true)
    expect(looksDisabled(cancel) || (cancel as HTMLButtonElement).disabled).toBe(false)

    act(() => void vi.advanceTimersByTime(500))
    expect(allows.map(looksDisabled)).toEqual([false, false])
    expect(looksDisabled(cancel) || (cancel as HTMLButtonElement).disabled).toBe(false)
  })

  it('reports its whole card once, even while the window still clips it, plus the shadow room', () => {
    // jsdom has no layout: a 420 px frame with 12 px / 20 px shadow room, and a card with a 1 px
    // border whose 300 px of content the 264 px window still clips to 230 px.
    const layout = [
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 419.5, 264)),
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(300),
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(232),
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(230),
      vi.spyOn(window, 'getComputedStyle').mockReturnValue({ paddingTop: '12px', paddingBottom: '20px' } as CSSStyleDeclaration)
    ]
    const fit = vi.fn<(size: AppshotPromptSize) => void>()

    try {
      renderPrompt('info', 'signal.exe', fit)
    } finally {
      layout.forEach(spy => spy.mockRestore())
    }

    expect(fit).toHaveBeenCalledExactlyOnceWith({ width: 420, height: 334 })
    act(() => void vi.advanceTimersByTime(1000))
    expect(fit).toHaveBeenCalledOnce()
  })

  it('shows an app without a known name by its file name', () => {
    renderPrompt('info', 'mytool.exe')

    expect(screen.getByRole('alertdialog', { name: c.consentTitle('mytool') })).toBeTruthy()
    expect(screen.getByRole('button', { name: c.alwaysFor('mytool') })).toBeTruthy()
  })

  it.each(LEVELS)('says why it asks about an unknown site, and offers only this once (%s)', level => {
    const decide = renderPrompt(level, undefined, undefined, { kind: 'unknown-site', app: 'Google Chrome', level })
    const prompt = screen.getByRole('alertdialog', { name: c.unknownSiteTitle })

    for (const text of [c.unknownSiteReason('Google Chrome'), c.consentScope[level], c.consentAsk]) {
      expect(prompt.textContent).toContain(text)
    }

    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([c.cancel, c.once])
    expect(prompt.ownerDocument.activeElement).toBe(screen.getByRole('button', { name: c.cancel }))

    act(() => void vi.advanceTimersByTime(500))
    fireEvent.click(screen.getByRole('button', { name: c.once }))
    expect(decide).toHaveBeenCalledExactlyOnceWith('once')
  })

  it.each(LEVELS)('says what a password manager gives at %s, and offers only this once when no exe identifies it', level => {
    const decide = renderPrompt(level, undefined, undefined, { kind: 'password', level })
    const prompt = screen.getByRole('alertdialog', { name: c.passwordTitle })

    // Every word of the card: whatever is not here (an app name, a level's scope) is not shown.
    expect(prompt.textContent).toBe([c.passwordTitle, c.passwordReason[level], c.passwordAsk, c.cancel, c.once].join(''))
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([c.cancel, c.once])
    expect(prompt.ownerDocument.activeElement).toBe(screen.getByRole('button', { name: c.cancel }))

    act(() => void vi.advanceTimersByTime(500))
    fireEvent.click(screen.getByRole('button', { name: c.once }))
    expect(decide).toHaveBeenCalledExactlyOnceWith('once')
  })

  it('promises the app name only at the levels that attach it', () => {
    expect(c.passwordReason.image).not.toContain('app name')
    expect(c.passwordReason.info).toContain('app name')
    expect(c.passwordReason.full).toBe(c.passwordReason.info)
  })

  it('offers to always allow a password manager its exe identifies, with Cancel focused and both Allows arming', () => {
    const decide = renderPrompt('full', undefined, undefined, { kind: 'password', app: 'keepassxc.exe', level: 'full' })
    const prompt = screen.getByRole('alertdialog', { name: c.passwordTitle })
    const always = screen.getByRole('button', { name: c.alwaysFor('KeePassXC') })

    expect(prompt.textContent).toContain(c.passwordReason.full)
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([c.cancel, c.allow, c.once])
    expect(prompt.ownerDocument.activeElement).toBe(screen.getByRole('button', { name: c.cancel }))

    act(() => void vi.advanceTimersByTime(499))
    fireEvent.click(always)
    fireEvent.click(screen.getByRole('button', { name: c.once }))
    expect(decide).not.toHaveBeenCalled()

    act(() => void vi.advanceTimersByTime(1))
    fireEvent.click(always)
    expect(decide).toHaveBeenCalledExactlyOnceWith('always')
  })

  it('names a sensitive site by the site, the entry Always allow stores', () => {
    renderPrompt('image', 'web.whatsapp.com')

    expect(screen.getByRole('alertdialog', { name: c.consentTitle('web.whatsapp.com') })).toBeTruthy()
    expect(screen.getByRole('button', { name: c.alwaysFor('web.whatsapp.com') })).toBeTruthy()
  })
})
