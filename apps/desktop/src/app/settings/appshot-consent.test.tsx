// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'

import { AppshotConsent } from './appshot-consent'
import { appshotCopy } from './appshot-copy'

afterEach(cleanup)

it.each(['image', 'info', 'full'] as const)('explains only the requested %s scope and defaults to Cancel', level => {
  const decide = vi.fn()
  const c = appshotCopy('en')
  render(
    <I18nProvider configClient={null}>
      <AppshotConsent decide={decide} prompt={{ app: 'sample.exe', level }} />
    </I18nProvider>
  )
  const prompt = screen.getByRole('alertdialog', { name: 'sample.exe' })
  expect(prompt.textContent).toContain(c.pixels)
  expect(prompt.textContent?.includes(c.metadata)).toBe(level !== 'image')
  expect(prompt.textContent?.includes(c.content)).toBe(level === 'full')
  const cancel = screen.getByRole('button', { name: c.cancel })
  expect(cancel.ownerDocument.activeElement).toBe(cancel)
  expect(decide).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: c.once }))
  expect(decide).toHaveBeenCalledExactlyOnceWith('once')
})
