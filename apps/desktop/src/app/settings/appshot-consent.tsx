import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { Button } from '@/components/ui/button'
import { I18nProvider, useI18n } from '@/i18n'
import { appshotAppName, appshotHoldsMessages } from '@/lib/appshot-apps'
import { ShieldLock } from '@/lib/icons'
import { ThemeProvider } from '@/themes/context'

import {
  type AppshotDecision,
  type AppshotPick,
  type AppshotPrompt,
  type AppshotPromptSize,
  offersAlways,
  offersChoice
} from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'

/** Mirrors main's APPSHOT_ARM_MS (electron/appshot-consent.ts), which enforces it. */
const ARM_MS = 500
/** How long the card's size waits for its fonts. Main shows nothing before it. */
const FONTS_MS = 150

// Button's own disabled look, keyed on aria-disabled: a real `disabled` would drop Allow out of the
// tab order while the prompt arms. The opacity change on arming stays still under reduced motion.
const ARMING =
  'aria-disabled:pointer-events-none aria-disabled:cursor-default aria-disabled:opacity-50 motion-reduce:transition-none'

type Copy = ReturnType<typeof appshotCopy>

interface Question {
  title: string
  /** One paragraph each: why Hermes asks when the title does not say it all, and what an appshot takes when that is fixed. */
  body: readonly string[]
  ask: string
}

type Ask = (c: Copy, app: string, prompt: AppshotPrompt) => Question

/** What an Allow attaches when there is no choice: the picture, and its app's name at the levels that send one. */
const fixedScope = (c: Copy, prompt: AppshotPrompt) =>
  offersChoice(prompt) ? [] : [prompt.level === 'image' ? c.consentScope.image : c.consentScope.minimal]

const QUESTIONS: Record<AppshotPrompt['kind'], Ask> = {
  sensitive: (c, app, prompt) => ({ title: c.consentTitle(app), body: fixedScope(c, prompt), ask: c.consentAsk }),
  'unknown-site': (c, app, prompt) => ({
    title: c.unknownSiteTitle,
    body: [c.unknownSiteReason(app), ...fixedScope(c, prompt)],
    ask: c.consentAsk
  }),
  // The reason says what is attached, which is never the level's whole scope.
  password: (c, _app, { level }) => ({ title: c.passwordTitle, body: [c.passwordReason[level]], ask: c.passwordAsk })
}

interface ConsentProps {
  prompt: AppshotPrompt
  decide: (choice: AppshotDecision, scope?: AppshotPick) => void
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

const CAPTION = 'text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height)'

interface ScopeChoiceProps {
  level: 'info' | 'full'
  /** Whether what the window text may hold out of sight is messages, as far as Hermes knows the app. */
  messages: boolean
  value: AppshotPick
  onChange: (scope: AppshotPick) => void
}

const CHOICE_ID = 'appshot-consent-choice'
const pickId = (scope: AppshotPick) => `${CHOICE_ID}-${scope}`

/** What to attach, in place of the scope line. Native radios: the arrow keys move, Tab enters and leaves the group. */
function ScopeChoice({ level, messages, value, onChange }: ScopeChoiceProps) {
  const { locale } = useI18n()
  const c = appshotCopy(locale).consentChoice
  const group = useId()

  return (
    <fieldset className={`grid min-w-0 gap-1 pb-1 ${CAPTION}`}>
      <legend className="mb-1 text-(--ui-text-secondary)" id={CHOICE_ID}>
        {c.label}
      </legend>
      {([['minimal', c.minimal], ['level', c[level]]] as const).map(([scope, label]) => (
        <label className="flex cursor-pointer items-start gap-2" key={scope}>
          {/* As tall as the label's first line, so the dot sits on it at every font size. */}
          <span className="flex h-(--conversation-caption-line-height) shrink-0 items-center">
            <input
              checked={value === scope}
              className="size-3.5 cursor-pointer appearance-none rounded-full border border-(--ui-stroke-primary) checked:border-4 checked:border-primary focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-hidden"
              name={group}
              onChange={() => onChange(scope)}
              type="radio"
              value={scope}
            />
          </span>
          <span className="min-w-0" id={pickId(scope)}>
            {label}
            {/* Inside the option's text, so its accessible name and each Allow's description say it too. */}
            {scope === 'level' && level === 'full' && (
              <span className="block text-(--ui-text-tertiary)">{messages ? c.hiddenMessages : c.hiddenContent}</span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  )
}

/** The question before a capture, a Quick Entry-style card on the transparent window main anchors over
 *  the target and fits to it. Cancel takes focus so Enter never captures by accident; Esc, a click
 *  outside and the timeout cancel in main. For 500 ms after it appears the Allow buttons do
 *  nothing (main ignores them too): a click meant for the app underneath must not allow it. Cancel
 *  always works. Where main offers it, the person picks what an Allow attaches, the least preselected.
 *  It wears Quick Entry's elevated surface and secondary stroke: it floats over another
 *  app's window, often a dark one, where the faint overlay stroke disappears. */
export function AppshotConsent({ prompt, decide, fit }: ConsentProps) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const app = prompt.app === undefined ? '' : appshotAppName(prompt.app)
  const { title, body, ask } = QUESTIONS[prompt.kind](c, app, prompt)
  const frame = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  const [armed, setArmed] = useState(false)
  const [scope, setScope] = useState<AppshotPick>('minimal')

  // Before main shows the window (it takes only the first size); the guard starts with the show. The bundled
  // fonts swap in, and a card measured in the fallback one scrolls or leaves transparent room over the target.
  useLayoutEffect(() => {
    let timer = 0
    let sized = false

    const size = () => {
      if (sized) {
        return
      }

      sized = true
      window.clearTimeout(timer)
      fit(measure(frame.current!, card.current!))
      timer = window.setTimeout(() => setArmed(true), ARM_MS)
    }

    // Laying the card out is what requests its fonts, so `ready` waits for them.
    card.current!.getBoundingClientRect()
    timer = window.setTimeout(size, FONTS_MS)
    void document.fonts.ready.then(size)

    return () => {
      sized = true
      window.clearTimeout(timer)
    }
  }, [fit])

  // Focus starts on Cancel, past the options: each Allow says what is picked.
  const picked = offersChoice(prompt) ? `${CHOICE_ID} ${pickId(scope)}` : undefined

  const allow = (choice: 'once' | 'always') => () => {
    if (armed) {
      decide(choice, scope)
    }
  }

  return (
    <div className="flex h-screen items-start p-3 pb-5" ref={frame}>
      <section
        aria-describedby="appshot-consent-body appshot-consent-ask"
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
        <div className={`space-y-1 text-(--ui-text-secondary) ${CAPTION}`}>
          <div className="space-y-1 empty:hidden" id="appshot-consent-body">
            {body.map(line => (
              <p key={line}>{line}</p>
            ))}
          </div>
          {offersChoice(prompt) && prompt.level !== 'image' && (
            <ScopeChoice
              level={prompt.level}
              messages={prompt.kind === 'sensitive' && appshotHoldsMessages(prompt.app)}
              onChange={setScope}
              value={scope}
            />
          )}
          <p id="appshot-consent-ask">{ask}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button autoFocus onClick={() => decide('cancel')} size="sm" variant="ghost">
            {c.cancel}
          </Button>
          {/* Only where main takes it (electron/appshot-consent.ts). A long site or exe name in the label
              would push Allow once onto its own row; the accessible name says which app is always allowed. */}
          {offersAlways(prompt) && (
            <Button
              aria-describedby={picked}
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
          <Button
            aria-describedby={picked}
            aria-disabled={!armed || undefined}
            className={ARMING}
            onClick={allow('once')}
            size="sm"
          >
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
