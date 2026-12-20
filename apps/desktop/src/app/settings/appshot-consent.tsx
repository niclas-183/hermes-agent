import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { Button } from '@/components/ui/button'
import { I18nProvider, useI18n } from '@/i18n'
import { appshotAppName } from '@/lib/appshot-apps'
import { ShieldLock } from '@/lib/icons'
import { ThemeProvider } from '@/themes/context'

import type { AppshotDecision, AppshotPrompt } from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'

/** Mirrors main's APPSHOT_ARM_MS (electron/appshot-consent.ts), which enforces it. */
const ARM_MS = 500

interface ConsentProps {
  prompt: AppshotPrompt
  decide: (choice: AppshotDecision) => void
}

/** The sensitive-app question, a Quick Entry-style card on the transparent window main anchors over
 *  the target. Cancel takes focus so Enter never captures by accident; Esc, a click outside and the
 *  timeout cancel in main. For 500 ms after it appears the two Allow buttons do nothing (main ignores
 *  them too): a click meant for the app underneath must not allow it. Cancel always works. It wears
 *  Quick Entry's elevated surface and secondary stroke: it floats over another app's window, often a
 *  dark one, where the faint overlay stroke disappears. */
export function AppshotConsent({ prompt, decide }: ConsentProps) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const app = appshotAppName(prompt.app)
  const [armed, setArmed] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), ARM_MS)

    return () => window.clearTimeout(timer)
  }, [])

  const allow = (choice: 'once' | 'always') => () => {
    if (armed) {
      decide(choice)
    }
  }

  return (
    <div className="flex h-screen items-start p-3 pb-8">
      <section
        aria-describedby="appshot-consent-scope"
        aria-labelledby="appshot-consent-title"
        className="flex max-h-full w-full flex-col gap-3 overflow-auto rounded-xl border border-(--ui-stroke-secondary) bg-(--ui-bg-elevated) p-4 text-foreground shadow-nous"
        role="alertdialog"
      >
        <h2
          className="flex items-center gap-2 text-[length:var(--conversation-text-font-size)] font-semibold"
          id="appshot-consent-title"
        >
          <ShieldLock aria-hidden className="size-4 shrink-0 text-primary" />
          <span className="min-w-0 wrap-anywhere">{c.consentTitle(app)}</span>
        </h2>
        <div
          className="space-y-1 text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-secondary)"
          id="appshot-consent-scope"
        >
          <p>{c.consentScope[prompt.level]}</p>
          <p>{c.consentAsk}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button autoFocus onClick={() => decide('cancel')} size="sm" variant="ghost">
            {c.cancel}
          </Button>
          <Button aria-disabled={!armed || undefined} onClick={allow('always')} size="sm" variant="secondary">
            {c.alwaysFor(app)}
          </Button>
          <Button aria-disabled={!armed || undefined} onClick={allow('once')} size="sm">
            {c.once}
          </Button>
        </div>
      </section>
    </div>
  )
}

export async function mountAppshotConsent() {
  const api = window.hermesDesktop?.screenshot

  if (!api) {
    return
  }

  const prompt = await api.prompt().catch(() => null)

  if (!prompt) {
    return api.decide('cancel')
  }

  createRoot(document.getElementById('root')!).render(
    <ThemeProvider>
      <I18nProvider configClient={null}>
        <AppshotConsent decide={api.decide} prompt={prompt} />
      </I18nProvider>
    </ThemeProvider>
  )
}
