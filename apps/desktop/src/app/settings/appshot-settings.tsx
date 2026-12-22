import './appshot.css'

import { useStore } from '@nanostores/react'
import { type ReactNode, type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Kbd } from '@/components/ui/kbd'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useResizeObserver } from '@/hooks/use-resize-observer'
import { useI18n } from '@/i18n'
import {
  appshotAppName,
  appshotSiteProduct,
  isAppshotPasswordManager,
  isAppshotSite,
  parseAppshotEntry
} from '@/lib/appshot-apps'
import {
  AppWindow,
  EyeOff,
  FileText,
  type IconComponent,
  ImageIcon,
  Info,
  Link,
  Lock,
  Pause,
  Play,
  Plus,
  ShieldLock,
  X
} from '@/lib/icons'
import { acceleratorTokens } from '@/lib/keybinds/accelerator'
import { cn } from '@/lib/utils'
import { $appshotShutterSound, setAppshotShutterSound } from '@/store/appshot-sound'
import { usePortalShell } from '@/store/shell-variant'

import {
  type AppshotChange,
  type AppshotOptions,
  type AppshotScope,
  entryScope,
  type ScreenshotStatus
} from '../../../electron/command-screenshot-types'

import { appshotCopy } from './appshot-copy'
import { ListRow, Pill, SectionHeading, ToggleRow } from './primitives'
import { SettingsAddRow, SettingsCard, SettingsDisclosure, SettingsEmptyRow, SettingsGroup } from './settings-card'
import { SETTING_IDS, settingElementId } from './settings-manifest'

const CAPTION =
  'text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)'
// Long localized option labels wrap between words inside their segment instead of overflowing a
// narrow pane; each segment keeps its longest word's width, so no label breaks mid-word.
export const WRAPPING_SEGMENTS = 'w-full [&_button]:min-h-7 [&_button]:whitespace-normal'

type Level = AppshotOptions['level']
type After = AppshotOptions['after']
type Part = 'image' | 'info' | 'text' | 'links'

const LEVEL_PARTS: Record<Level, readonly Part[]> = {
  image: ['image'],
  info: ['image', 'info'],
  full: ['image', 'info', 'text', 'links']
}

const PART_ICONS: Record<Part, IconComponent> = { image: ImageIcon, info: AppWindow, text: FileText, links: Link }

const CHOICES = {
  level: ['image', 'info', 'full'],
  after: ['forward', 'background'],
  destination: ['auto', 'current', 'new']
} as const

interface AppshotGroupProps {
  title: string
  /** Classic draws its section headings with an icon. */
  icon: IconComponent
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
}

/** A titled group of rows. Classic's SettingsGroup draws no heading, so classic gets its own. */
export function AppshotGroup({ action, children, description, icon, title }: AppshotGroupProps) {
  const redesign = usePortalShell()

  if (redesign) {
    return (
      <SettingsGroup action={action} description={description} title={title}>
        <SettingsCard>{children}</SettingsCard>
      </SettingsGroup>
    )
  }

  return (
    <section aria-label={title} className="mb-6">
      <SectionHeading aside={action} icon={icon} title={title} />
      {description && <p className={CAPTION}>{description}</p>}
      {children}
    </section>
  )
}

/** Without the desktop bridge there is nothing to set; say why instead of drawing an empty page. */
export function AppshotsUnavailable({ title }: { title: string }) {
  const { locale } = useI18n()

  return (
    <AppshotGroup icon={AppWindow} title={title}>
      <SettingsEmptyRow title={appshotCopy(locale).unavailable} />
    </AppshotGroup>
  )
}

function PartList({ level, className }: { level: Level; className?: string }) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)

  return (
    <ul aria-label={c.includes} className={className}>
      {LEVEL_PARTS[level].map(part => {
        const Icon = PART_ICONS[part]

        return (
          <li className="flex items-start gap-2" key={part}>
            <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
            {c.parts[part]}
          </li>
        )
      })}
    </ul>
  )
}

/** What the chip's context card lists per level, in the order the scene reveals it. The picture is
 *  the chip itself; "App · title · address" stands for the app, its window title and its URL. */
const CONTEXT_ROWS: Record<Level, readonly Part[]> = { image: [], info: ['info'], full: ['text', 'links', 'info'] }

type MockKind = 'window' | 'ghost' | 'thumb'

/** The captured window in a few strokes: the app in front, its copy in flight, and the chip's thumbnail. */
function WindowMock({ kind }: { kind: MockKind }) {
  return (
    <div className="overflow-hidden rounded-md border bg-background shadow-sm" data-demo-mock={kind}>
      <div className="flex h-4 items-center gap-1 bg-muted px-2">
        {[1, 2, 3].map(dot => (
          <i className="size-1.5 rounded-full bg-muted-foreground/40" key={dot} />
        ))}
      </div>
      <div className="grid gap-1.5 p-3">
        {['w-full', 'w-4/5', 'w-3/5', 'w-2/3'].map(width => (
          <i className={`h-1.5 rounded-full bg-muted-foreground/30 ${width}`} key={width} />
        ))}
      </div>
    </div>
  )
}

/** The small Hermes window the appshot lands in: two messages, the level's context card rising from
 *  the chip, and the composer holding the chip (the real chip's thumbnail, label and "+"). The outer
 *  box moves and carries the focus shadow, which the inner box's clipping would cut off. */
function HermesMock({ level }: { level: Level }) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const rows = CONTEXT_ROWS[level]

  return (
    <div data-demo-hermes="">
      <div className="relative size-full overflow-hidden rounded-md border bg-background shadow-sm">
        <div className="flex h-3.5 items-center justify-end bg-muted px-1.5">
          <i className="size-1.5 rounded-full bg-primary" data-demo-dot="" />
        </div>
        <div className="grid gap-1.5 p-1.5">
          <i className="ms-auto h-4 w-3/5 rounded-lg bg-primary/15" />
          <i className="h-7 w-4/5 rounded-lg bg-muted" />
        </div>
        {rows.length > 0 && (
          <div
            className="grid gap-0.5 rounded-md border bg-background px-1.5 py-1 text-[0.625rem] text-muted-foreground shadow-sm"
            data-demo-context=""
          >
            {rows.map(part => {
              const Icon = PART_ICONS[part]

              return (
                <span className="flex min-w-0 items-center gap-1" data-demo-row={part} key={part}>
                  <Icon className="size-2.5 shrink-0 text-primary" />
                  <span className="line-clamp-2">{c.partsShort[part]}</span>
                </span>
              )
            })}
          </div>
        )}
        <div className="rounded-md border bg-background" data-demo-composer="">
          <span className="flex min-w-0 items-center gap-1.5" data-demo-chip="">
            <span className="relative shrink-0" data-demo-thumb="">
              <span className="absolute inset-0 overflow-hidden rounded-sm">
                <WindowMock kind="thumb" />
              </span>
              {rows.length > 0 && (
                <span
                  className="absolute -end-1 -bottom-1 grid size-3.5 place-items-center rounded-full border border-background bg-primary text-primary-foreground [&>svg]:size-2.5"
                  data-demo-badge=""
                >
                  <Plus />
                </span>
              )}
            </span>
            <span className="grid min-w-0 flex-1 gap-1">
              <i className="h-1.5 w-4/5 rounded-full bg-muted-foreground/40" />
              <i className="h-1.5 w-1/2 rounded-full bg-muted-foreground/25" />
            </span>
          </span>
          <i className="absolute end-1 top-1/2 size-3 -translate-y-1/2 rounded-full bg-primary/50" />
        </div>
      </div>
    </div>
  )
}

/** False while `ref`'s element is scrolled out of view: the loop sleeps there and resumes where it was. */
function useInView(ref: RefObject<HTMLElement | null>) {
  const [inView, setInView] = useState(true)

  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        setInView(entry.isIntersecting)
      }
    })

    observer.observe(ref.current!)

    return () => observer.disconnect()
  }, [ref])

  return inView
}

/** How often `ref`'s element has been resized. The scene is keyed by it: Chromium loses a resize that
 *  comes while a new animation is still pending (measured: the stage resized up to two frames after
 *  mount), and then paints the copy flying to where the slot was, in every loop. A new scene starts
 *  on the new size. */
function useResizeCount(ref: RefObject<HTMLElement | null>) {
  const [count, setCount] = useState(0)
  const size = useRef<DOMRectReadOnly | null>(null)

  const onResize = useCallback((entries: readonly ResizeObserverEntry[]) => {
    for (const { contentRect } of entries) {
      const last = size.current

      // Sub-pixel layout noise is not worth a restart.
      if (last && Math.abs(contentRect.width - last.width) < 1 && Math.abs(contentRect.height - last.height) < 1) {
        continue
      }

      size.current = contentRect

      // The first report is the size the scene was mounted at.
      if (last) {
        setCount(resizes => resizes + 1)
      }
    }
  }, [])

  useResizeObserver(onResize, ref)

  return count
}

/** Which window the scene ends with in front: Hermes comes forward, or the app keeps the front and
 *  Hermes only pulses (the real "Stay in background" flashes, with no flight). */
const FRONT: Record<After, 'hermes' | 'app'> = { forward: 'hermes', background: 'app' }

/** One scene (appshot.css): the keys press, the app window flashes, a copy of it flies into the
 *  Hermes window's composer and becomes the chip while Hermes comes forward (or, in the background,
 *  the chip appears and Hermes pulses), and the chip shows what the level reads. Paused or under
 *  reduced motion it rests on that composed scene. */
function AppshotDemo({ after, keys, level }: { after: After; keys: readonly string[]; level: Level }) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const [paused, setPaused] = useState(false)
  const still = useMediaQuery('(prefers-reduced-motion: reduce)')
  const stageRef = useRef<HTMLDivElement>(null)
  const inView = useInView(stageRef)
  const resizes = useResizeCount(stageRef)
  const state = still ? 'still' : paused ? 'paused' : 'playing'

  return (
    <div
      className="relative h-56 min-w-0 flex-1 basis-56 overflow-hidden rounded-lg bg-(--ui-bg-tertiary)"
      data-appshot-stage=""
      data-demo-offscreen={inView ? undefined : ''}
      ref={stageRef}
    >
      {/* Keyed by level and ending so a new choice replays from the key press, and by the stage's
          resizes. Isolated so the windows' stacking stays under the pause button. */}
      <div
        aria-hidden
        className="absolute inset-0 isolate"
        data-appshot-demo={state}
        data-demo-front={FRONT[after]}
        key={`${level}-${after}-${resizes}`}
      >
        <HermesMock level={level} />
        <div className={cn('flex justify-center', keys.length > 2 ? 'gap-1' : 'gap-2')} data-demo-keys="">
          {keys.map((key, index) => (
            <Kbd
              className={cn('h-8 text-sm', keys.length > 2 ? 'min-w-8 px-1.5' : 'min-w-12 px-3')}
              data-demo-key=""
              key={`${key}-${index}`}
            >
              {key}
            </Kbd>
          ))}
        </div>
        <WindowMock kind="window" />
        {state === 'playing' && after === 'forward' && (
          <div data-demo-flight="">
            <WindowMock kind="ghost" />
            <i data-demo-tint="" />
          </div>
        )}
        {state === 'playing' && <i data-demo-flash="" />}
      </div>
      {/* WCAG 2.2.2: the loop runs past five seconds, so it can be stopped. */}
      {!still && (
        <Button
          aria-label={paused ? c.play : c.pause}
          className="absolute end-1.5 top-1.5"
          onClick={() => setPaused(!paused)}
          size="icon-xs"
          variant="ghost"
        >
          {paused ? <Play /> : <Pause />}
        </Button>
      )}
    </div>
  )
}

/** The key the gesture presses on both sides: the chord main reports (Windows), else Command (macOS). */
const chordKey = (locale: string, status: ScreenshotStatus) => appshotCopy(locale).keys[status.chord ?? 'command']

/** The custom shortcut while it is what takes an appshot. */
const activeShortcut = ({ shortcut, trigger }: ScreenshotStatus) => (trigger === 'custom' ? shortcut : undefined)

/** The key caps of a custom shortcut, with Ctrl as this page calls it (German: Strg). */
export function appshotCaps(locale: string, shortcut: string): string[] {
  const { ctrl } = appshotCopy(locale).keys

  return acceleratorTokens(shortcut).map(token => (token === 'Ctrl' ? ctrl : token))
}

/** The key caps of what takes an appshot. */
export function appshotKeys(locale: string, status: ScreenshotStatus): string[] {
  const shortcut = activeShortcut(status)
  const key = chordKey(locale, status)

  return shortcut ? appshotCaps(locale, shortcut) : [key, key]
}

/** What an appshot is, for the level main has confirmed. Without `appshots` (macOS) it is the picture. */
export function AppshotExplainer({ status }: { status: ScreenshotStatus }) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const keys = appshotKeys(locale, status)
  const level = status.appshots?.level ?? 'image'
  const after = status.appshots?.after ?? 'forward'

  return (
    <div className="flex flex-wrap gap-x-6 gap-y-4 py-4">
      <AppshotDemo after={after} keys={keys} level={level} />
      <div className="min-w-0 flex-1 basis-64 space-y-3">
        <p className="text-[length:var(--conversation-text-font-size)] font-medium text-foreground">
          {status.appshots ? c.explainerTitle : c.explainerTitleMac}
        </p>
        <p className={CAPTION}>
          {activeShortcut(status) ? c.customShortcutLead(keys.join('+')) : c.explainerLead(chordKey(locale, status))}
        </p>
        <PartList
          className="grid gap-2 text-[length:var(--conversation-caption-font-size)] text-foreground"
          level={level}
        />
        <p className={CAPTION}>{status.appshots ? c.summary[level] : c.mac}</p>
      </div>
    </div>
  )
}

/** The promises under the explainer; key removal only applies once text is read, so not to the picture alone. */
export function AppshotLimits({ level }: { level: Level }) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)

  return (
    <>
      <ListRow description={c.frontText} title={c.frontTitle} />
      <ListRow
        below={
          <ul aria-label={c.neverTitle} className="mt-2 flex flex-wrap gap-1.5">
            {c.never.map(item => (
              <li key={item}>
                <Pill>
                  <EyeOff aria-hidden />
                  {item}
                </Pill>
              </li>
            ))}
          </ul>
        }
        title={c.neverTitle}
        wide
      />
      {level !== 'image' && <ListRow description={c.secretsText} title={c.secretsTitle} />}
      <ListRow description={c.askFirstText} title={c.askFirst} />
    </>
  )
}

interface OptionsProps {
  options: AppshotOptions
  blocked?: readonly string[]
  disabled: boolean
  /** Resolves true once main confirmed the change. */
  change: (value: AppshotChange) => Promise<boolean>
}

function LevelRow({ options, disabled, change }: OptionsProps) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const lines: Record<Level, string> = { image: c.pictureOnly, info: c.metadata, full: c.content }

  return (
    <ListRow
      below={
        <div className="mt-3 grid gap-2">
          <div aria-label={c.level} role="group">
            <SegmentedControl
              className={WRAPPING_SEGMENTS}
              disabled={disabled}
              onChange={level => void change({ level })}
              options={CHOICES.level.map(id => ({ id, label: c[id] }))}
              value={options.level}
            />
          </div>
          <p aria-live="polite" className={CAPTION}>
            {lines[options.level]}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={CAPTION}>{c.includes}</span>
            <ul aria-label={c.includes} className="flex flex-wrap gap-1.5">
              {LEVEL_PARTS[options.level].map(part => {
                const Icon = PART_ICONS[part]

                return (
                  <li key={part}>
                    <Pill>
                      <Icon aria-hidden />
                      {c.partsShort[part]}
                    </Pill>
                  </li>
                )
              })}
            </ul>
          </div>
        </div>
      }
      description={c.levelDesc}
      title={c.level}
      wide
    />
  )
}

function ChoiceRow({
  field,
  description,
  options,
  disabled,
  change
}: OptionsProps & { field: 'after' | 'destination'; description: string }) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)

  return (
    <ListRow
      action={
        <div aria-label={c[field]} className="w-full" role="group">
          <SegmentedControl
            className={WRAPPING_SEGMENTS}
            disabled={disabled}
            onChange={value => void change({ [field]: value })}
            options={CHOICES[field].map(id => ({ id, label: c[id] }))}
            value={options[field]}
          />
        </div>
      }
      description={description}
      title={c[field]}
    />
  )
}

/** The click a taken appshot plays (shutter-sound.ts). Kept in this window's preferences, not main's,
 *  because the renderer plays it and macOS has no appshot options. */
export function ShutterSoundRow() {
  const { locale } = useI18n()
  const c = appshotCopy(locale)

  return (
    <ToggleRow
      checked={useStore($appshotShutterSound)}
      description={c.shutterSoundDesc}
      id={settingElementId(SETTING_IDS.appshots.shutterSound)}
      label={c.shutterSound}
      onChange={setAppshotShutterSound}
    />
  )
}

/** The most an always allowed entry may give; the level still limits it. All three at every level, so that at "app
 *  info" an entry without a limit does not pass for a limited one: once the level is raised, it gives its text. */
function ScopeSelect({ entry, name, options, disabled, change }: OptionsProps & { entry: string; name: string }) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)

  return (
    <Select
      disabled={disabled}
      onValueChange={(scope: AppshotScope) => void change({ scope: { entry, scope } })}
      value={entryScope(options, entry)}
    >
      <SelectTrigger aria-label={c.scopeFor(name)} className="w-auto max-w-full" size="xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="minimal">{c.scopeMinimal}</SelectItem>
        <SelectItem value="info">{c.info}</SelectItem>
        <SelectItem value="full">{c.full}</SelectItem>
      </SelectContent>
    </Select>
  )
}

/** One sensitive entry: an app by name over its file name, or a site over its product. */
function SensitiveAppRow({ exe, ...props }: OptionsProps & { exe: string }) {
  const { options, disabled, change } = props
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const name = appshotAppName(exe)
  const detail = isAppshotSite(exe) ? (appshotSiteProduct(exe) ?? c.website) : exe
  const allowed = options.allowed.includes(exe)

  return (
    <ListRow
      action={
        <>
          {/* At "Screenshot only" every scope is the picture alone. */}
          {allowed && options.level !== 'image' && <ScopeSelect {...props} entry={exe} name={name} />}
          <label className={`flex items-center gap-2 ${CAPTION}`}>
            {c.allow}
            <Switch
              aria-label={c.alwaysFor(name)}
              checked={allowed}
              disabled={disabled}
              onCheckedChange={allow => void change(allow ? { allow: exe } : { ask: exe })}
              size="xs"
            />
          </label>
          <Button
            aria-label={c.removeFor(name)}
            disabled={disabled}
            onClick={() => void change({ remove: exe })}
            size="icon-xs"
            variant="ghost"
          >
            <X />
          </Button>
        </>
      }
      description={<bdi className="wrap-anywhere">{detail}</bdi>}
      title={<bdi className="wrap-anywhere">{name}</bdi>}
    />
  )
}

/** A password manager the person always allowed. It is listed only while it is, so switching it off removes the row. */
function PasswordManagerRow({ exe, disabled, change }: Pick<OptionsProps, 'disabled' | 'change'> & { exe: string }) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const name = appshotAppName(exe)

  return (
    <ListRow
      action={
        <label className={`flex items-center gap-2 ${CAPTION}`}>
          {c.allow}
          <Switch
            aria-label={c.alwaysFor(name)}
            checked
            disabled={disabled}
            onCheckedChange={() => void change({ ask: exe })}
            size="xs"
          />
        </label>
      }
      description={c.passwordManagerRow}
      title={<bdi className="wrap-anywhere">{name}</bdi>}
    />
  )
}

/** "+ Add an app or website" opens an inline field; main's own entry rule is checked here so a typo is explained. */
function AddSensitiveApp({ options, disabled, change }: OptionsProps) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const [open, setOpen] = useState(false)
  const [returned, setReturned] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputId = useId()
  const noteId = useId()

  if (!open) {
    return (
      <SettingsAddRow autoFocus={returned} disabled={disabled} onClick={() => setOpen(true)}>
        {c.addApp}
      </SettingsAddRow>
    )
  }

  const close = () => {
    setOpen(false)
    setReturned(true)
    setName('')
    setError(null)
  }

  const submit = async () => {
    const entry = parseAppshotEntry(name)

    if (!entry) {
      setError(c.invalid)
    } else if (isAppshotPasswordManager(entry)) {
      setError(c.addPasswordManager)
    } else if (options.sensitive.includes(entry)) {
      setError(c.duplicate(appshotAppName(entry)))
    } else if (await change({ add: entry })) {
      setName('')
    }
  }

  return (
    <ListRow
      action={
        <form
          className="flex w-full items-center gap-2"
          onSubmit={event => {
            event.preventDefault()
            void submit()
          }}
        >
          <Input
            aria-describedby={noteId}
            aria-invalid={error ? true : undefined}
            autoFocus
            disabled={disabled}
            id={inputId}
            onChange={event => {
              setName(event.target.value)
              setError(null)
            }}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                close()
              }
            }}
            placeholder="example.exe · mail.example.com"
            spellCheck={false}
            value={name}
          />
          <Button disabled={disabled || !name.trim()} size="sm" type="submit" variant="secondary">
            {c.add}
          </Button>
          <Button aria-label={c.cancel} onClick={close} size="icon-xs" type="button" variant="ghost">
            <X />
          </Button>
        </form>
      }
      description={
        <span className={error ? 'text-destructive' : undefined} id={noteId} role={error ? 'alert' : undefined}>
          {error ?? c.addHint}
        </span>
      }
      title={<label htmlFor={inputId}>{c.addLabel}</label>}
    />
  )
}

/** The Windows-only groups: what is read, where it goes, who asks first, whose text is never attached. */
export function AppshotSettings(props: OptionsProps) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const { blocked, change, disabled, options } = props

  return (
    <>
      <AppshotGroup icon={ImageIcon} title={c.capture}>
        <LevelRow {...props} />
        <ChoiceRow {...props} description={c.afterDesc} field="after" />
        <ShutterSoundRow />
        <ChoiceRow {...props} description={c.timing} field="destination" />
      </AppshotGroup>
      <AppshotGroup
        action={
          <Button disabled={disabled} onClick={() => void change({ reset: true })} size="inline" variant="text">
            {c.reset}
          </Button>
        }
        description={c.ask}
        icon={ShieldLock}
        title={c.sensitive}
      >
        {options.sensitive.length === 0 && <SettingsEmptyRow title={c.empty} />}
        {options.sensitive.map(exe => (
          <SensitiveAppRow {...props} exe={exe} key={exe} />
        ))}
        {options.allowedPasswordManagers.map(exe => (
          <PasswordManagerRow change={change} disabled={disabled} exe={exe} key={exe} />
        ))}
        <AddSensitiveApp {...props} />
      </AppshotGroup>
      {blocked && blocked.length > 0 && (
        <AppshotGroup description={c.blockedDesc} icon={Lock} title={c.blocked}>
          <div className="py-3">
            <ul aria-label={c.blocked} className="flex flex-wrap gap-1.5">
              {blocked.map(name => (
                <li key={name}>
                  <Pill>
                    <bdi>{name}</bdi>
                  </Pill>
                </li>
              ))}
            </ul>
          </div>
        </AppshotGroup>
      )}
      <SettingsDisclosure
        classicHeading={<SectionHeading icon={Info} title={c.learnMore} />}
        description={c.learnMoreDesc}
        title={c.learnMore}
      >
        <SettingsCard>
          <div className={`grid gap-2 py-3 ${CAPTION}`}>
            {[c.learnRead, c.learnSecrets, c.learnPicture, c.learnAdmin, c.learnSites].map(text => (
              <p key={text}>{text}</p>
            ))}
          </div>
        </SettingsCard>
      </SettingsDisclosure>
    </>
  )
}
