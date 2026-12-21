import { useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { Button } from '@/components/ui/button'
import { I18nProvider, useI18n } from '@/i18n'
import { appshotAppName } from '@/lib/appshot-apps'
import { ShieldLock } from '@/lib/icons'
import { ThemeProvider } from '@/themes/context'

import type { AppshotDecision, AppshotPrompt, AppshotPromptSize } from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'

/** Mirrors main's APPSHOT_ARM_MS (electron/appshot-consent.ts), which enforces it. */
const ARM_MS = 500

// Button's own disabled look, keyed on aria-disabled: a real `disabled` would drop Allow out of the
// tab order while the prompt arms. The opacity change on arming stays still under reduced motion.
const ARMING =
  'aria-disabled:pointer-events-none aria-disabled:cursor-default aria-disabled:opacity-50 motion-reduce:transition-none'

interface Question {
  title: string
  /** One paragraph each: why Hermes asks when the title does not say it all, what an appshot takes, the ask. */
  body: readonly string[]
  /** Main cancels an Always allow for a question that does not offer it (electron/appshot-consent.ts). */
  always: boolean
}

type Ask = (c: ReturnType<typeof appshotCopy>, app: string, level: AppshotPrompt['level']) => Question

const QUESTIONS: Record<AppshotPrompt['kind'], Ask> = {
  sensitive: (c, app, level) => ({ title: c.consentTitle(app), body: [c.consentScope[level], c.consentAsk], always: true }),
  'unknown-site': (c, app, level) => ({
    title: c.unknownSiteTitle,
    body: [c.unknownSiteReason(app), c.consentScope[level], c.consentAsk],
    always: false
  }),
  // No scope line: at every level only the picture is attached, which the reason says.
  password: c => ({ title: c.passwordTitle, body: [c.passwordReason, c.passwordAsk], always: false })
}

interface ConsentProps {
  prompt: AppshotPrompt
  decide: (choice: AppshotDecision) => void
  /** Main sizes the window to the card before showing it, so no transparent padding covers the target. */
  fit: (size: AppshotPromptSize) => void
}

/** The card's full height even while the window still clips it, plus the shadow room around it. */
function measure(frame: HTMLElement, card: HTMLElement): AppshotPromptSize {
  const style = getComputedStyle(frame)
  const room = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)

  return {
    width: Math.ceil(frame.getBoundingClientRect().width),
    height: Math.ceil(card.scrollHeight + card.offsetHeight - card.clientHeight + room)
  }
}

/** The question before a capture, a Quick Entry-style card on the transparent window main anchors over
 *  the target and fits to it. Cancel takes focus so Enter never captures by accident; Esc, a click
 *  outside and the timeout cancel in main. For 500 ms after it appears the Allow buttons do
 *  nothing (main ignores them too): a click meant for the app underneath must not allow it. Cancel
 *  always works. It wears Quick Entry's elevated surface and secondary stroke: it floats over another
 *  app's window, often a dark one, where the faint overlay stroke disappears. */
export function AppshotConsent({ prompt, decide, fit }: ConsentProps) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const app = 'app' in prompt ? appshotAppName(prompt.app) : ''
  const { title, body, always } = QUESTIONS[prompt.kind](c, app, prompt.level)
  const frame = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  const [armed, setArmed] = useState(false)

  // Before main shows the window (it takes only the first size); the guard starts with the show.
  useLayoutEffect(() => {
    fit(measure(frame.current!, card.current!))
    const timer = window.setTimeout(() => setArmed(true), ARM_MS)

    return () => window.clearTimeout(timer)
  }, [fit])

  const allow = (choice: 'once' | 'always') => () => {
    if (armed) {
      decide(choice)
    }
  }

  return (
    <div className="flex h-screen items-start p-3 pb-5" ref={frame}>
      <section
        aria-describedby="appshot-consent-scope"
        aria-labelledby="appshot-consent-title"
        className="flex max-h-full w-full flex-col gap-3 overflow-auto rounded-xl border border-(--ui-stroke-secondary) bg-(--ui-bg-elevated) p-4 text-foreground shadow-nous"
        ref={card}
        role="alertdialog"
      >
        <h2
          className="flex items-center gap-2 text-[length:var(--conversation-text-font-size)] font-semibold"
          id="appshot-consent-title"
        >
          <ShieldLock aria-hidden className="size-4 shrink-0 text-primary" />
          <span className="min-w-0 wrap-anywhere">{title}</span>
        </h2>
        <div
          className="space-y-1 text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-secondary)"
          id="appshot-consent-scope"
        >
          {body.map(line => (
            <p key={line}>{line}</p>
          ))}
        </div>
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button autoFocus onClick={() => decide('cancel')} size="sm" variant="ghost">
            {c.cancel}
          </Button>
          {/* The title names the app; a long site or exe name in the label would push Allow once
              onto its own row. The accessible name still says which app is always allowed. */}
          {always && (
            <Button
              aria-disabled={!armed || undefined}
              aria-label={c.alwaysFor(app)}
              className={ARMING}
              onClick={allow('always')}
              size="sm"
              variant="secondary"
            >
              {c.allow}
            </Button>
          )}
          <Button aria-disabled={!armed || undefined} className={ARMING} onClick={allow('once')} size="sm">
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
        <AppshotConsent decide={api.decide} fit={api.fit} prompt={prompt} />
      </I18nProvider>
    </ThemeProvider>
  )
}
