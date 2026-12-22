// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buttonVariants } from '@/components/ui/button'
import { I18nProvider } from '@/i18n'

import type { AppshotDecision, AppshotPick, AppshotPrompt, AppshotPromptSize } from '../../../electron/command-screenshot-types'

import { AppshotConsent } from './appshot-consent'
import { appshotCopy } from './appshot-copy'

/** jsdom has no font set. */
const fontsReady = (ready: Promise<unknown>) => Object.defineProperty(window.document, 'fonts', { configurable: true, value: { ready } })

beforeEach(() => {
  vi.useFakeTimers()
  fontsReady(Promise.resolve())
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Reflect.deleteProperty(window.document, 'fonts')
})

const c = appshotCopy('en')
const LEVELS = ['image', 'info', 'full'] as const

/** Rendered and, unless its fonts are still loading, measured. */
async function renderPrompt(
  level: (typeof LEVELS)[number],
  app = 'signal.exe',
  fit = vi.fn<(size: AppshotPromptSize) => void>(),
  prompt: AppshotPrompt = { kind: 'sensitive', app, level, choice: level !== 'image' }
) {
  const decide = vi.fn<(choice: AppshotDecision, scope?: AppshotPick) => void>()

  render(
    <I18nProvider configClient={null}>
      <AppshotConsent decide={decide} fit={fit} prompt={prompt} />
    </I18nProvider>
  )

  await act(async () => undefined)

  return decide
}

describe('AppshotConsent', () => {
  it.each([
    ['image', false, [c.consentScope.image]],
    // A stored minimal entry decides already: the card says so instead of offering a choice that changes nothing.
    ['info', false, [c.consentScope.minimal]],
    ['full', false, [c.consentScope.minimal]],
    ['info', true, [c.consentChoice.label, c.consentChoice.minimal, c.consentChoice.info]],
    ['full', true, [c.consentChoice.label, c.consentChoice.minimal, c.consentChoice.full, c.consentChoice.hiddenMessages]]
  ] as const)('names the app and what it would attach at %s (choice: %s), with Cancel focused', async (level, choice, scope) => {
    const decide = await renderPrompt(level, undefined, undefined, { kind: 'sensitive', app: 'signal.exe', level, choice })
    const prompt = screen.getByRole('alertdialog', { name: c.consentTitle('Signal') })

    // Every word of the card, so nothing of another level or of the other form is on it.
    expect(prompt.textContent).toBe([c.consentTitle('Signal'), ...scope, c.consentAsk, c.cancel, c.allow, c.once].join(''))
    expect(prompt.getAttribute('aria-describedby')).toBeTruthy()
    expect(screen.queryAllByRole('radio')).toHaveLength(choice ? 2 : 0)

    const cancel = screen.getByRole('button', { name: c.cancel })
    expect(cancel.ownerDocument.activeElement).toBe(cancel)
    expect(decide).not.toHaveBeenCalled()
  })

  it.each([
    [c.cancel, ['cancel']],
    [c.alwaysFor('Signal'), ['always', 'minimal']],
    [c.once, ['once', 'minimal']]
  ] as const)('answers %s with %j once the prompt has been up for 500 ms', async (name, decision) => {
    const decide = await renderPrompt('full')

    act(() => void vi.advanceTimersByTime(500))
    fireEvent.click(screen.getByRole('button', { name }))

    expect(decide).toHaveBeenCalledExactlyOnceWith(...decision)
  })

  /** By its label; at level full a hint follows it in the accessible name. */
  const radio = (label: string) => screen.getByRole<HTMLInputElement>('radio', { name: name => name.startsWith(label) })

  it.each([
    ['info', c.once, 'once'],
    ['full', c.alwaysFor('Signal'), 'always']
  ] as const)('sends the picked scope with the Allow (%s, %s), and preselects the narrow one', async (level, name, decision) => {
    const decide = await renderPrompt(level)
    const [minimal, everything] = [radio(c.consentChoice.minimal), radio(c.consentChoice[level])]
    expect([minimal.checked, everything.checked]).toEqual([true, false])

    // Picking decides nothing, and the prompt arms by its time alone.
    fireEvent.click(screen.getByText(c.consentChoice[level]))
    expect([minimal.checked, everything.checked]).toEqual([false, true])
    fireEvent.click(screen.getByRole('button', { name }))
    expect(decide).not.toHaveBeenCalled()

    act(() => void vi.advanceTimersByTime(500))
    fireEvent.click(minimal)
    fireEvent.click(everything)
    expect(decide).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name }))
    expect(decide).toHaveBeenCalledExactlyOnceWith(decision, 'level')
  })

  it('is one native radio group, so the arrow keys move in it and Tab passes it', async () => {
    await renderPrompt('full')
    const group = screen.getByRole('group', { name: c.consentChoice.label })
    const options = [radio(c.consentChoice.minimal), radio(c.consentChoice.full)]

    // jsdom moves no focus on keys. The browser does it for enabled radios that share a name.
    expect(options.every(option => group.contains(option) && option.type === 'radio' && !option.disabled)).toBe(true)
    expect(options[0]!.name).toBeTruthy()
    expect(options[1]!.name).toBe(options[0]!.name)
    expect(options.map(option => option.tabIndex)).toEqual([0, 0])
    expect(group.ownerDocument.activeElement).toBe(screen.getByRole('button', { name: c.cancel }))
  })

  it.each([c.alwaysFor('Signal'), c.once])('ignores %s for the first 500 ms, but Cancel works at once', async name => {
    const decide = await renderPrompt('full')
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
    const early = await renderPrompt('full')
    fireEvent.click(screen.getByRole('button', { name: c.cancel }))
    expect(early).toHaveBeenCalledExactlyOnceWith('cancel')
  })

  it('makes both Allow buttons look disabled until they arm, and never Cancel', async () => {
    // Button's own disabled look, as the aria-disabled state wears it.
    const disabledLook = buttonVariants()
      .split(/\s+/)
      .filter(name => name.startsWith('disabled:'))
      .map(name => name.replace('disabled:', 'aria-disabled:'))

    const looksDisabled = (button: HTMLElement) =>
      button.getAttribute('aria-disabled') === 'true' && disabledLook.every(name => button.classList.contains(name))

    await renderPrompt('full')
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

  it('reports its whole card once, even while the window still clips it, plus the shadow room', async () => {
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
      await renderPrompt('info', 'signal.exe', fit)
    } finally {
      layout.forEach(spy => spy.mockRestore())
    }

    expect(fit).toHaveBeenCalledExactlyOnceWith({ width: 420, height: 334 })
    act(() => void vi.advanceTimersByTime(1000))
    expect(fit).toHaveBeenCalledOnce()
  })

  it('measures the card and starts to arm once its fonts are in, 150 ms at the latest', async () => {
    const fonts = Promise.withResolvers<void>()
    fontsReady(fonts.promise)
    const fit = vi.fn<(size: AppshotPromptSize) => void>()
    const decide = await renderPrompt('full', undefined, fit)
    const armed = () => screen.getByRole('button', { name: c.once }).getAttribute('aria-disabled') === null

    act(() => void vi.advanceTimersByTime(100))
    expect(fit).not.toHaveBeenCalled()
    await act(async () => fonts.resolve())
    expect(fit).toHaveBeenCalledOnce()
    act(() => void vi.advanceTimersByTime(499))
    expect(armed()).toBe(false)
    act(() => void vi.advanceTimersByTime(1))
    expect(armed()).toBe(true)
    // Main takes one size: the cap that passed meanwhile sent no second one.
    expect(fit).toHaveBeenCalledOnce()

    // Fonts that never come hold the question up no longer than that, and never Cancel.
    cleanup()
    fit.mockClear()
    const slow = Promise.withResolvers<void>()
    fontsReady(slow.promise)
    const late = await renderPrompt('full', undefined, fit)
    act(() => void vi.advanceTimersByTime(149))
    expect(fit).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(1))
    expect(fit).toHaveBeenCalledOnce()
    act(() => void vi.advanceTimersByTime(499))
    expect(armed()).toBe(false)
    // Fonts after the cap change neither the size nor the arming.
    await act(async () => slow.resolve())
    act(() => void vi.advanceTimersByTime(1))
    expect(armed()).toBe(true)
    expect(fit).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: c.cancel }))
    expect(late).toHaveBeenCalledExactlyOnceWith('cancel')
    expect(decide).not.toHaveBeenCalled()

    // Gone before its fonts: nothing is measured any more.
    cleanup()
    fit.mockClear()
    const gone = Promise.withResolvers<void>()
    fontsReady(gone.promise)
    await renderPrompt('full', undefined, fit)
    cleanup()
    await act(async () => gone.resolve())
    act(() => void vi.advanceTimersByTime(1000))
    expect(fit).not.toHaveBeenCalled()
  })

  it.each(['info', 'full'] as const)('says with each Allow what it attaches as picked now (%s)', async level => {
    await renderPrompt(level)
    const described = (name: string) =>
      (screen.getByRole('button', { name }).getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map(id => window.document.getElementById(id)?.textContent)

    const allows = [c.alwaysFor('Signal'), c.once]
    const everything = level === 'full' ? c.consentChoice.full + c.consentChoice.hiddenMessages : c.consentChoice.info
    expect(allows.map(described)).toEqual(Array(2).fill([c.consentChoice.label, c.consentChoice.minimal]))
    fireEvent.click(radio(c.consentChoice[level]))
    expect(allows.map(described)).toEqual(Array(2).fill([c.consentChoice.label, everything]))
    fireEvent.click(radio(c.consentChoice.minimal))
    expect(allows.map(described)).toEqual(Array(2).fill([c.consentChoice.label, c.consentChoice.minimal]))

    // Without a choice the card's own description says it.
    cleanup()
    await renderPrompt(level, undefined, undefined, { kind: 'sensitive', app: 'signal.exe', level, choice: false })
    expect(screen.getByRole('button', { name: c.once }).getAttribute('aria-describedby')).toBeNull()
    const card = screen.getByRole('alertdialog').getAttribute('aria-describedby')!.split(' ')
    expect(card.map(id => window.document.getElementById(id)?.textContent)).toContain(c.consentScope.minimal)
  })

  it.each([
    ['a messenger', { kind: 'sensitive', app: 'signal.exe' }, 'hiddenMessages', 'hiddenContent'],
    ['a default site', { kind: 'sensitive', app: 'web.whatsapp.com' }, 'hiddenMessages', 'hiddenContent'],
    ['an added app', { kind: 'sensitive', app: 'notes.exe' }, 'hiddenContent', 'hiddenMessages'],
    ['an added site', { kind: 'sensitive', app: 'wiki.example.com' }, 'hiddenContent', 'hiddenMessages'],
    ['an unknown site', { kind: 'unknown-site', app: 'Google Chrome' }, 'hiddenContent', 'hiddenMessages']
  ] as const)('says with Everything, and only there, that the text of %s can hold more than is visible', async (_what, asked, hint, other) => {
    const { [hint]: shown, [other]: otherHint, minimal, info } = c.consentChoice
    const includesHint = (text: string) => text.includes(shown)
    await renderPrompt('full', undefined, undefined, { ...asked, level: 'full', choice: true })

    const everything = screen.getByRole<HTMLInputElement>('radio', { name: includesHint })
    expect(everything.value).toBe('level')
    expect(screen.getByRole('alertdialog').textContent).not.toContain(otherHint)

    // Allow says it once that is what it attaches.
    expect(screen.queryByRole('button', { name: c.once, description: includesHint })).toBeNull()
    fireEvent.click(everything)
    expect(screen.getByRole('button', { name: c.once, description: includesHint })).toBeTruthy()

    // App info reads no window text.
    cleanup()
    await renderPrompt('info', undefined, undefined, { ...asked, level: 'info', choice: true })
    expect(screen.getAllByRole('radio')).toEqual([minimal, info].map(name => screen.getByRole('radio', { name })))
    expect(screen.getByRole('alertdialog').textContent).not.toContain(shown)
  })

  it('shows an app without a known name by its file name', async () => {
    await renderPrompt('info', 'mytool.exe')

    expect(screen.getByRole('alertdialog', { name: c.consentTitle('mytool') })).toBeTruthy()
    expect(screen.getByRole('button', { name: c.alwaysFor('mytool') })).toBeTruthy()
  })

  it.each(LEVELS)('says why it asks about an unknown site, and offers only this once (%s)', async level => {
    const decide = await renderPrompt(level, undefined, undefined, { kind: 'unknown-site', app: 'Google Chrome', level, choice: level !== 'image' })
    const prompt = screen.getByRole('alertdialog', { name: c.unknownSiteTitle })
    const scope = level === 'image' ? c.consentScope.image : c.consentChoice[level]

    for (const text of [c.unknownSiteReason('Google Chrome'), scope, c.consentAsk]) {
      expect(prompt.textContent).toContain(text)
    }

    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([c.cancel, c.once])
    expect(prompt.ownerDocument.activeElement).toBe(screen.getByRole('button', { name: c.cancel }))

    act(() => void vi.advanceTimersByTime(500))
    fireEvent.click(screen.getByRole('button', { name: c.once }))
    expect(decide).toHaveBeenCalledExactlyOnceWith('once', 'minimal')
  })

  it.each(LEVELS)('says what a password manager gives at %s, and offers only this once when no exe identifies it', async level => {
    const decide = await renderPrompt(level, undefined, undefined, { kind: 'password', level })
    const prompt = screen.getByRole('alertdialog', { name: c.passwordTitle })

    // Every word of the card: whatever is not here (an app name, a level's scope) is not shown.
    expect(prompt.textContent).toBe([c.passwordTitle, c.passwordReason[level], c.passwordAsk, c.cancel, c.once].join(''))
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([c.cancel, c.once])
    expect(prompt.ownerDocument.activeElement).toBe(screen.getByRole('button', { name: c.cancel }))

    act(() => void vi.advanceTimersByTime(500))
    fireEvent.click(screen.getByRole('button', { name: c.once }))
    expect(decide).toHaveBeenCalledExactlyOnceWith('once', 'minimal')
  })

  it('promises the app name only at the levels that attach it', () => {
    expect(c.passwordReason.image).not.toContain('app name')
    expect(c.passwordReason.info).toContain('app name')
    expect(c.passwordReason.full).toBe(c.passwordReason.info)
  })

  it('offers to always allow a password manager its exe identifies, with Cancel focused and both Allows arming', async () => {
    const decide = await renderPrompt('full', undefined, undefined, { kind: 'password', app: 'keepassxc.exe', level: 'full' })
    const prompt = screen.getByRole('alertdialog', { name: c.passwordTitle })
    const always = screen.getByRole('button', { name: c.alwaysFor('KeePassXC') })

    // Every word of the card: its text is never read, so there is no hint about it either.
    expect(prompt.textContent).toBe([c.passwordTitle, c.passwordReason.full, c.passwordAsk, c.cancel, c.allow, c.once].join(''))
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([c.cancel, c.allow, c.once])
    expect(prompt.ownerDocument.activeElement).toBe(screen.getByRole('button', { name: c.cancel }))

    act(() => void vi.advanceTimersByTime(499))
    fireEvent.click(always)
    fireEvent.click(screen.getByRole('button', { name: c.once }))
    expect(decide).not.toHaveBeenCalled()

    act(() => void vi.advanceTimersByTime(1))
    fireEvent.click(always)
    expect(screen.queryAllByRole('radio')).toEqual([])
    expect(decide).toHaveBeenCalledExactlyOnceWith('always', 'minimal')
  })

  it('names a sensitive site by the site, the entry Always allow stores', async () => {
    await renderPrompt('image', 'web.whatsapp.com')

    expect(screen.getByRole('alertdialog', { name: c.consentTitle('web.whatsapp.com') })).toBeTruthy()
    expect(screen.getByRole('button', { name: c.alwaysFor('web.whatsapp.com') })).toBeTruthy()
  })
})
