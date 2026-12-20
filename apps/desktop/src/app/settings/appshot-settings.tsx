import './appshot.css'

import { type ReactNode, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { AppWindow, ImageIcon, Link, Pause, Play, X } from '@/lib/icons'

import type { AppshotChange, AppshotOptions, ScreenshotStatus } from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'

export function AppshotExplainer({ status }: { status: ScreenshotStatus }) {
  const { locale, t } = useI18n()
  const c = appshotCopy(locale)
  const [paused, setPaused] = useState(false)
  const key = status.chord === 'ctrl' ? (locale === 'de' ? 'Strg' : 'Ctrl') : status.chord ? 'Alt' : '⌘'
  const level = status.appshots?.level ?? 'image'
  const rows = [
    { icon: ImageIcon, label: t.composer.appshot.screenshot, text: c.pixels },
    ...(level !== 'image' ? [{ icon: AppWindow, label: c.info, text: c.metadata }] : []),
    ...(level === 'full'
      ? [{ icon: Link, label: `${t.composer.appshot.windowText} · ${c.links}`, text: c.content }]
      : [])
  ]
  return (
    <div className="flex flex-wrap items-center gap-4 p-4">
      <div
        className="relative h-56 min-w-0 flex-1 basis-56 overflow-hidden rounded-xl bg-muted/40"
        data-appshot-demo={paused ? 'paused' : 'playing'}
      >
        <div aria-hidden className="absolute inset-0 flex items-end justify-center gap-3 pb-5">
          {[0, 1].map(side => (
            <kbd className="w-14 rounded-lg border bg-background py-2 text-center font-semibold shadow-md" key={side}>
              {key}
            </kbd>
          ))}
          <div
            className="absolute top-6 w-44 overflow-hidden rounded-lg border bg-background shadow-sm"
            data-demo-window=""
          >
            <div className="flex h-5 items-center gap-1 bg-muted px-2">
              {[1, 2, 3].map(n => (
                <i className="size-1.5 rounded-full bg-muted-foreground/40" key={n} />
              ))}
            </div>
            <div className="grid gap-2 p-4">
              {['w-full', 'w-4/5', 'w-3/5', 'w-2/3'].map(w => (
                <i className={`h-1.5 rounded bg-muted-foreground/30 ${w}`} key={w} />
              ))}
            </div>
            <div className="absolute inset-0 bg-white opacity-0" />
          </div>
          <div
            className="absolute top-10 grid w-48 max-w-full gap-2 rounded-xl border bg-background p-3 text-xs shadow-sm"
            data-demo-chip=""
          >
            <strong>Appshot</strong>
            {rows.map(({ icon: Icon, label }) => (
              <span className="flex items-center gap-2 text-muted-foreground" key={label}>
                <Icon className="size-3.5 shrink-0" />
                {label}
              </span>
            ))}
          </div>
        </div>
        <Button
          aria-label={paused ? c.play : c.pause}
          className="absolute end-1 top-1 motion-reduce:hidden"
          onClick={() => setPaused(!paused)}
          size="icon-xs"
          variant="ghost"
        >
          {paused ? <Play /> : <Pause />}
        </Button>
      </div>
      <div className="min-w-0 flex-1 basis-60 space-y-3 text-xs leading-relaxed text-muted-foreground">
        <p className="text-sm font-medium text-foreground">{c.intro}</p>
        <ul className="grid gap-2">
          {rows.map(({ icon: Icon, text }) => (
            <li className="flex gap-2" key={text}>
              <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground" />
              {text}
            </li>
          ))}
        </ul>
        <p className="border-t pt-2">{status.appshots ? c.privacy : c.mac}</p>
      </div>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid min-w-0 gap-2 p-4 text-xs text-muted-foreground">
      <h3 className="text-sm font-medium text-foreground">{title}</h3>
      {children}
    </section>
  )
}

interface OptionsProps {
  options: AppshotOptions
  blocked?: readonly string[]
  disabled: boolean
  change: (value: AppshotChange) => void
}

export function AppshotSettings({ options, blocked, disabled, change }: OptionsProps) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const [name, setName] = useState('')
  const choices = {
    level: ['image', 'info', 'full'],
    after: ['forward', 'background'],
    destination: ['auto', 'current', 'new']
  } as const
  return (
    <>
      {(['level', 'after', 'destination'] as const).map(field => (
        <Group key={field} title={c[field]}>
          <SegmentedControl
            className="w-full [&_button]:min-h-8 [&_button]:min-w-0 [&_button]:whitespace-normal [&_button]:wrap-anywhere"
            disabled={disabled}
            onChange={value => change({ [field]: value })}
            options={choices[field].map(id => ({ id, label: c[id] }))}
            value={options[field]}
          />
          {field === 'destination' && <p>{c.timing}</p>}
          {field === 'level' && (
            <p aria-live="polite">
              {options.level === 'image'
                ? c.image
                : options.level === 'info'
                  ? c.metadata
                  : `${c.metadata} ${c.content}`}
            </p>
          )}
        </Group>
      ))}
      <Group title={c.sensitive}>
        <p>{c.ask}</p>
        <details>
          <summary className="cursor-pointer py-1 font-medium text-foreground">
            {c.sensitive} ({options.sensitive.length})
          </summary>
          <ul className="divide-y">
            {options.sensitive.map(app => (
              <li className="flex flex-wrap items-center gap-2 py-1" key={app}>
                <bdi className="min-w-0 flex-1 wrap-anywhere">{app}</bdi>
                <label className="flex items-center gap-2">
                  {c.allow}
                  <Switch
                    aria-label={`${c.allow}: ${app}`}
                    checked={options.allowed.includes(app)}
                    disabled={disabled}
                    onCheckedChange={allow => change(allow ? { allow: app } : { ask: app })}
                    size="xs"
                  />
                </label>
                <Button
                  aria-label={`${c.remove}: ${app}`}
                  disabled={disabled}
                  onClick={() => change({ remove: app })}
                  size="icon-xs"
                  variant="ghost"
                >
                  <X />
                </Button>
              </li>
            ))}
          </ul>
          <form
            className="my-2 flex items-center gap-2"
            onSubmit={event => {
              event.preventDefault()
              if (!disabled && name.trim()) {change({ add: name.trim() })}
            }}
          >
            <Input
              aria-label={`${c.add} (.exe)`}
              disabled={disabled}
              onChange={event => setName(event.target.value)}
              placeholder="example.exe"
              required
              value={name}
            />
            <Button disabled={disabled || !name.trim()} size="sm" type="submit" variant="secondary">
              {c.add}
            </Button>
          </form>
          <Button disabled={disabled} onClick={() => change({ reset: true })} size="sm" variant="ghost">
            {c.reset}
          </Button>
        </details>
        <details>
          <summary className="cursor-pointer py-1 font-medium text-foreground">{c.blocked}</summary>
          <p className="wrap-anywhere leading-relaxed">{blocked?.join(' · ')}</p>
        </details>
      </Group>
    </>
  )
}
