import { createRoot } from 'react-dom/client'

import { Button } from '@/components/ui/button'
import { I18nProvider, useI18n } from '@/i18n'
import { AppWindow } from '@/lib/icons'
import { ThemeProvider } from '@/themes/context'

import type { AppshotDecision, AppshotPrompt } from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'

interface ConsentProps {
  prompt: AppshotPrompt
  decide: (choice: AppshotDecision) => void
}

export function AppshotConsent({ prompt, decide }: ConsentProps) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  return (
    <section
      aria-describedby="capture-scope"
      aria-labelledby="capture-app"
      className="flex h-full flex-col gap-3 overflow-auto bg-background p-4 text-sm text-foreground"
      role="alertdialog"
    >
      <h2 className="flex items-center gap-2 font-semibold" id="capture-app">
        <AppWindow className="size-4 shrink-0" />
        <bdi className="truncate" title={prompt.app}>
          {prompt.app}
        </bdi>
      </h2>
      <div className="space-y-1 text-xs leading-relaxed text-muted-foreground" id="capture-scope">
        <p className="font-medium text-foreground">{c.confirm}</p>
        <p>
          {c.pixels} {prompt.level !== 'image' && c.metadata} {prompt.level === 'full' && c.content}
        </p>
      </div>
      <div className="mt-auto flex flex-wrap justify-end gap-1">
        <Button autoFocus onClick={() => decide('cancel')} size="sm" variant="ghost">
          {c.cancel}
        </Button>
        <Button aria-label={`${c.allow}: ${prompt.app}`} onClick={() => decide('always')} size="sm" variant="secondary">
          {c.allow}
        </Button>
        <Button onClick={() => decide('once')} size="sm">
          {c.once}
        </Button>
      </div>
    </section>
  )
}

export async function mountAppshotConsent() {
  const api = window.hermesDesktop?.screenshot
  if (!api) {return}
  const prompt = await api.prompt().catch(() => null)
  if (!prompt) {return api.decide('cancel')}
  createRoot(document.getElementById('root')!).render(
    <ThemeProvider>
      <I18nProvider configClient={null}>
        <AppshotConsent decide={api.decide} prompt={prompt} />
      </I18nProvider>
    </ThemeProvider>
  )
}
