import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import { useSessionView } from '@/app/chat/session-view'
import { SETTINGS_ROUTE } from '@/app/routes'
import { appshotCopy } from '@/app/settings/appshot-copy'
import { useDirectiveImageSource, useSessionFilePath } from '@/components/assistant-ui/directive-content'
import { useOpenMediaFile } from '@/components/chat/media-attachment'
import { ImageLightbox } from '@/components/chat/zoomable-image'
import { usePaneVisible } from '@/components/pane-shell/pane-visibility'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tip } from '@/components/ui/tooltip'
import { useImageDownload } from '@/hooks/use-image-download'
import { type Translations, useI18n } from '@/i18n'
import {
  appshotAppFromSlug,
  type AppshotIncludedParts,
  appshotIncludedParts,
  appshotLabel,
  appshotRedactions,
  type AppshotRefGroup,
  type AppshotTextPart,
  carriesAppshotRead,
  hasAppshotParts
} from '@/lib/appshot'
import { type AppshotText, parseAppshotText } from '@/lib/appshot-context'
import { isDesktopFsRemoteMode, isReadFileErrorResult, readDesktopFileText } from '@/lib/desktop-fs'
import { ExternalLink, iconSize, ImageIcon, Plus, X } from '@/lib/icons'
import { LruCache } from '@/lib/lru-cache'
import { deferNetworkPreview } from '@/lib/media'
import { cn } from '@/lib/utils'
import type { ComposerAttachment } from '@/store/composer'
import { notifyError } from '@/store/notifications'
import { $portalDensity } from '@/store/portal-density'
import { requestRoute } from '@/store/recovery-requests'
import { $retiredTips, $tipsEnabled, $tipShownAt, retireTips } from '@/store/tips'

import { SCREENSHOT_TEXT_MAX_CHARS } from '../../../../electron/command-screenshot-types'

import { removeAppshotTextPart } from './appshot-actions'
import { fadeAppshotSwap, forgetAppshot, playAppshotEntrance } from './appshot-motion'
import { $appshotEntries, $readingAppshots } from './appshot-presence'
import { PILL_LABEL_CLASS, pillButtonClass, PillRemoveButton, PillThumb, useAttachmentImageLightbox } from './attachment-pill'
import { requestComposerFocus } from './focus'
import { useComposerScope } from './scope'

/*
 * One chip for an appshot (`src/lib/appshot.ts`): its screenshot's thumbnail, the
 * app and where it was (host or window title), and which parts of the window read
 * it carries. Clicking it opens the detail: the screenshot (to the lightbox), each
 * part with its size, the window text on demand, and, in the composer, a remove
 * per part. The same chip, read-only, stands for a sent appshot in the transcript.
 *
 * Two layouts, picked by the spacing setting (no setting of its own): wide (two
 * lines at an image chip's height) by default, flat (one line at a file chip's
 * height) under compact spacing. Both mark extra parts with a "+" on the thumbnail.
 *
 * In the composer a fresh appshot is this chip from its first render: held invisible
 * for the capture overlay's landing, or fading in (appshot-motion.ts), and saying the
 * window text is still being read until it is. The text then changes the label and
 * the "+" in place: the same chip, never a remount.
 */

type AppshotCopy = Translations['composer']['appshot']
type ChipCopy = ReturnType<typeof appshotCopy>
type ChipVariant = 'wide' | 'flat'

// The flat thumbnail stays inside a file chip's one label line; its "+" shrinks with it.
const THUMB_BOX: Record<ChipVariant, string> = { wide: 'h-8 w-13', flat: 'h-4 w-6 rounded-sm' }
const EXTRAS_BOX: Record<ChipVariant, string> = { wide: 'size-3.5 [&>svg]:size-2.5', flat: 'size-3 [&>svg]:size-2' }

interface AppshotModel {
  id: string
  /** The chip's name for the app, kept when the person removed it from the read (`parts.app`). */
  app: string
  /** The exe, for the App row's tooltip only; never in a file written now. */
  process?: string
  parts: AppshotIncludedParts
  /** Transcript only: its window text was sent too, whether or not `parts` could be read back from it. */
  textSent?: boolean
  /** The chip's square. */
  thumbnail?: string
  /** The detail's picture: the full source when one is in hand. */
  image?: string
  /** Transcript only, once its text settled: the picture sent with it is gone, unreadable or was never named by the message. */
  pictureMissing?: boolean
  /** `image` is the screenshot at full size, so its pixel size is the screenshot's. */
  imageIsFull: boolean
  /** The worst of its attachments' upload states, shown as an image chip shows its own. */
  uploadState?: ComposerAttachment['uploadState']
  /** Credential-like values main redacted in the parts still included. */
  redactions: number
  /** Why the window text still included is not all of it. */
  textGap?: 'truncated' | 'partial'
  /** Composer only: why there is no window text, as its notice said. */
  textMissing?: string
  /** Composer only: a large part of the picture is black, possibly because the website blocks it. */
  blackArea?: boolean
  /** Composer only: main is still reading the window text. */
  reading?: boolean
}

const NO_PARTS: AppshotIncludedParts = { app: undefined, text: undefined, title: undefined, url: undefined }

const textGapOf = (read: AppshotText, parts: AppshotIncludedParts): AppshotModel['textGap'] =>
  !parts.text ? undefined : read.truncated ? 'truncated' : read.partial ? 'partial' : undefined

// Worst first: an error on either half outranks an upload still running on either.
const UPLOAD_STATES_WORST_FIRST = ['error', 'uploading'] as const

const worstUploadState = (...attachments: Array<ComposerAttachment | undefined>): ComposerAttachment['uploadState'] =>
  UPLOAD_STATES_WORST_FIRST.find(state => attachments.some(attachment => attachment?.uploadState === state))

interface AppshotChipProps {
  model: AppshotModel
  /** Composer only: drawn invisible, its layout kept, until the capture overlay's copy lands on it. */
  held?: boolean
  surface: 'composer' | 'transcript'
  lightbox: ReactNode
  onOpenImage: () => void
  /** Transcript only: the picture in hand could not be shown. */
  onImageError?: () => void
  /** Composer only: remove the whole appshot (both attachments, and the text's file). */
  onRemove?: () => void
  /** Composer only: remove one part of the window read. */
  onRemovePart?: (part: AppshotTextPart) => void
  /** Stands in for the screenshot row when the picture is not in hand (a sent appshot's, unreadable or on a share). */
  imageFallback?: ReactNode
  /** Stands in for the window text row when the text is not in hand (a sent appshot that could not be read). */
  textFallback?: ReactNode
  /** The chip's button: where focus returns from the lightbox. */
  triggerRef: RefObject<HTMLButtonElement | null>
}

/**
 * What the chip calls its appshot. Without an app (macOS, a window whose name is withheld as a sign-in
 * page's, or a sent one whose app was removed) it is a screenshot, "only" when no window text comes
 * with it; never the file's name.
 */
function appshotNames(copy: AppshotCopy, c: ChipCopy, { app, parts, textSent }: AppshotModel) {
  if (app) {
    return { app, title: copy.title(app), remove: copy.removeAppshot(app) }
  }

  const name = textSent || carriesAppshotRead(parts) ? copy.screenshot : c.image

  return { app: name, title: name, remove: `${c.remove}: ${name}` }
}

const listFormat = (locale: string, names: Array<string | false | undefined>) =>
  new Intl.ListFormat(locale, { type: 'conjunction' }).format(names.filter((name): name is string => Boolean(name)))

/**
 * The chip's accessible name: "Appshot from Notepad, includes text and window title"; without an app,
 * "Screenshot · Includes window text and the window title".
 */
function appshotChipLabel(copy: AppshotCopy, c: ChipCopy, model: AppshotModel, locale: string) {
  const { app, parts } = model
  const gaps = [model.textGap && c.textIncomplete, model.pictureMissing && c.pictureUnavailable]
  const names = listFormat(locale, [
    parts.text && copy.includesText,
    parts.url && copy.includesUrl,
    parts.links && c.includedParts.links,
    parts.title && copy.includesTitle
  ])

  if (names && app) {
    return [copy.chipLabel(app, names), ...gaps].filter(Boolean).join(' · ')
  }

  return [appshotNames(copy, c, model).title, app ? undefined : includesTip(c, parts, locale), ...gaps].filter(Boolean).join(' · ')
}

/** The chip's tooltip: "Includes window text, link targets and the address"; none for the picture alone. */
function includesTip(c: ChipCopy, parts: AppshotIncludedParts, locale: string): string | undefined {
  const names = listFormat(locale, [
    parts.text && c.includedParts.text,
    parts.links && c.includedParts.links,
    parts.url && c.includedParts.url,
    parts.title && c.includedParts.title
  ])

  return names ? c.includesTip(names) : undefined
}

/** The wide chip's second line, most important first: "Window text" ("Text incomplete"), "12,150 characters", "3 links";
 *  "App info"; "Reading window text…" while main still reads it; "Picture not available"; or "Screenshot
 *  only" (none when that is already the chip's name). */
function wideSummary(copy: AppshotCopy, c: ChipCopy, model: AppshotModel, locale: string): string[] {
  const { parts } = model

  if (!carriesAppshotRead(parts)) {
    // Sent, and no picture in hand (yet): never "Screenshot only".
    if (model.textSent && !model.image) {
      return model.pictureMissing ? [c.pictureUnavailable] : []
    }

    return model.reading ? [c.readingText] : model.app ? [c.image] : []
  }

  const format = new Intl.NumberFormat(locale).format
  const read = parts.text ? [model.textGap ? c.textIncomplete : copy.windowText, copy.characters(parts.text.length, format(parts.text.length))] : [c.appInfo]
  const links = parts.links ? [c.linkCount(parts.links.length, format(parts.links.length))] : []

  return [...read, ...links]
}

/** The flat chip's one badge: "Text · URL", "Info" for a window title or an app name alone, none for the picture alone. */
function flatMarkers(copy: AppshotCopy, c: ChipCopy, { parts, textGap }: AppshotModel): string | undefined {
  const markers = [parts.text && (textGap ? c.textIncomplete : copy.markerText), parts.url && copy.markerUrl, parts.links && c.links].filter(Boolean)

  return markers.length ? markers.join(' · ') : parts.title || parts.app ? c.infoBadge : undefined
}

// ---------------------------------------------------------------------------
// First-use hint
// ---------------------------------------------------------------------------

/*
 * The hint keeps the in-app tips' ledgers (store/tips.ts) without their rotation: it shows
 * once ($tipShownAt), its dismiss retires it ($retiredTips), the tips switch turns it off,
 * and Settings' tip reset brings it back. Not a catalog tip, so the rotation never shows it.
 */
const HINT_TIP_ID = 'appshot-hint'

// The appshot the hint was first shown beside: it stays with that chip (and only that one) until dismissed.
const $hintHolder = atom<null | string>(null)

const dismissHint = () => retireTips([HINT_TIP_ID])

function useAppshotHint(id: string, eligible: boolean): boolean {
  const enabled = useStore($tipsEnabled)
  const retired = useStore($retiredTips).includes(HINT_TIP_ID)
  const seen = Object.hasOwn(useStore($tipShownAt), HINT_TIP_ID)
  const holder = useStore($hintHolder)
  const open = eligible && enabled && !retired

  useEffect(() => {
    // Read again, not `seen`: chips mounted in the same commit claim one after another.
    if (open && id && !Object.hasOwn($tipShownAt.get(), HINT_TIP_ID)) {
      $hintHolder.set(id)
      $tipShownAt.set({ ...$tipShownAt.get(), [HINT_TIP_ID]: Date.now() })
    }
  }, [open, id, seen])

  return open && holder === id
}

/**
 * The hint beside the chip: the house coachmark (the tip bubble's accent popover), never a
 * dialog. It takes no focus and survives clicks elsewhere; Esc is its own only while focus
 * is on it or on its chip, so in the composer Esc stays the composer's.
 */
function AppshotHint({ triggerRef }: { triggerRef: RefObject<HTMLButtonElement | null> }) {
  const { locale } = useI18n()
  const c = appshotCopy(locale)
  const contentRef = useRef<HTMLDivElement>(null)
  const holdsFocus = () => Boolean(contentRef.current?.contains(document.activeElement))

  const dismiss = () => {
    // Its button goes with it: a keyboard user lands back on the chip, not on the page.
    if (holdsFocus()) {
      triggerRef.current?.focus()
    }

    dismissHint()
  }

  return (
    <Popover
      onOpenChange={open => {
        if (!open) {
          dismiss()
        }
      }}
      open
    >
      <PopoverAnchor className="pointer-events-none absolute inset-0" />
      <PopoverContent
        align="start"
        aria-live="polite"
        className="p-2.5"
        data-slot="appshot-hint"
        onCloseAutoFocus={event => event.preventDefault()}
        onEscapeKeyDown={event => {
          if (!holdsFocus() && document.activeElement !== triggerRef.current) {
            event.preventDefault()
          }
        }}
        onFocusOutside={event => event.preventDefault()}
        onInteractOutside={event => event.preventDefault()}
        onOpenAutoFocus={event => event.preventDefault()}
        ref={contentRef}
        role="status"
        side="top"
        variant="accent"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height)">
              {c.hint}
            </p>
            <button
              className="mt-2.5 inline-flex cursor-pointer items-center rounded-md bg-current/15 px-2.5 py-1 text-[length:var(--conversation-caption-font-size)] font-semibold transition-colors hover:bg-current/25"
              onClick={() => {
                dismissHint()
                requestRoute(`${SETTINGS_ROUTE}?tab=appshots`)
              }}
              type="button"
            >
              {c.settings}
            </button>
          </div>
          <button
            aria-label={c.dismiss}
            className="-mr-0.5 -mt-0.5 shrink-0 cursor-pointer rounded-[3px] p-0.5 text-current/70 transition-colors hover:bg-current/15 hover:text-current"
            onClick={dismiss}
            type="button"
          >
            <X className={iconSize.sm} />
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

// ---------------------------------------------------------------------------
// The chip
// ---------------------------------------------------------------------------

/** A ref whose element fades in again each time `signature` changes after the first render: what changed in place. */
function useSwapFade<T extends Element>(signature: string) {
  const ref = useRef<T>(null)
  const shown = useRef(signature)

  useLayoutEffect(() => {
    if (shown.current !== signature) {
      shown.current = signature
      fadeAppshotSwap(ref.current)
    }
  }, [signature])

  return ref
}

function ChipThumb({
  extras,
  model,
  onImageError,
  variant
}: {
  extras: boolean
  model: AppshotModel
  onImageError?: () => void
  variant: ChipVariant
}) {
  const extrasRef = useSwapFade<HTMLSpanElement>(String(extras))

  return (
    // The landing settles this slot with a slight scale-up (appshot-motion.ts).
    <span className="relative shrink-0" data-slot="appshot-thumb">
      <PillThumb
        alt=""
        box={THUMB_BOX[variant]}
        icon={ImageIcon}
        image={model.thumbnail}
        onImageError={onImageError}
        uploadState={model.uploadState}
      />
      {/* Bottom corner: the chip's remove sits at its top end. The name and the tooltip say what it means. */}
      {extras && (
        <span
          aria-hidden
          className={cn(
            'absolute -end-1 -bottom-1 grid place-items-center rounded-full border border-background bg-primary text-primary-foreground',
            EXTRAS_BOX[variant]
          )}
          data-slot="appshot-extras"
          ref={extrasRef}
        >
          <Plus />
        </span>
      )}
    </span>
  )
}

/*
 * The text column. The redesign repaints a chip's `> span:last-child > span` as one meta-size
 * line (portal-composer.css): the flat chip's label takes exactly that, so it matches a file
 * chip's height; the wide chip nests its two 16px lines one level deeper so they stay 32px,
 * an image chip's thumbnail.
 */
function ChipText({ model, variant }: { model: AppshotModel; variant: ChipVariant }) {
  const { locale, t } = useI18n()
  const copy = t.composer.appshot
  const c = appshotCopy(locale)
  const { app, detail } = appshotLabel(appshotNames(copy, c, model).app, model.parts)
  const name = detail ? `${app} · ${detail}` : app
  const markers = variant === 'flat' && !model.reading ? flatMarkers(copy, c, model) : undefined
  const summary = variant === 'wide' ? wideSummary(copy, c, model, locale) : []
  const ref = useSwapFade<HTMLSpanElement>([name, markers, model.reading, ...summary].join('\n'))

  if (variant === 'flat') {
    return (
      <span className="min-w-0" ref={ref}>
        <span className={cn(PILL_LABEL_CLASS, 'flex min-w-0 items-center gap-1.5')}>
          <span className="min-w-0 truncate font-semibold">{name}</span>
          {model.reading && <span className="min-w-0 truncate text-muted-foreground">{c.readingText}</span>}
          {markers && (
            // Restated: the size's font-size class drops the badge's own `leading-none` in the merge,
            // and the inherited line would make the chip taller than a file chip.
            <Badge className="leading-none" size="xs" variant="outline">
              {markers}
            </Badge>
          )}
        </span>
      </span>
    )
  }

  return (
    <span className="min-w-0" ref={ref}>
      <span className="flex min-w-0 flex-col">
        <span className="block truncate text-xs leading-4 font-semibold text-foreground/90">{name}</span>
        {/* One line high: a segment that no longer fits wraps out of sight, so a narrow chip drops
            "· 3 links" whole, then the count, instead of cutting a word. The name and tooltip keep all. */}
        <span className="flex h-4 flex-wrap overflow-hidden text-xs leading-4 text-muted-foreground">
          {summary.map((segment, index) =>
            index ? (
              <span className="whitespace-pre" key={segment}>
                {` · ${segment}`}
              </span>
            ) : (
              <span className="min-w-0 truncate" key={segment}>
                {segment}
              </span>
            )
          )}
        </span>
      </span>
    </span>
  )
}

function AppshotChip({
  held = false,
  imageFallback,
  lightbox,
  model,
  onImageError,
  onOpenImage,
  onRemove,
  onRemovePart,
  surface,
  textFallback,
  triggerRef
}: AppshotChipProps) {
  const { locale, t } = useI18n()
  const copy = t.composer.appshot
  const c = appshotCopy(locale)
  const [open, setOpen] = useState(false)
  const [tipOpen, setTipOpen] = useState(false)
  const variant: ChipVariant = useStore($portalDensity) === 'compact' ? 'flat' : 'wide'
  const visible = usePaneVisible()
  // Its words list the window's text, title and links: not beside a read of the app's name alone.
  const hint = useAppshotHint(model.id, surface === 'composer' && hasAppshotParts(model.parts) && visible && !held)
  const hasUploadError = model.uploadState === 'error'
  const names = appshotNames(copy, c, model)
  const tip = [includesTip(c, model.parts, locale), model.pictureMissing && c.pictureUnavailable].filter(Boolean).join(' · ')
  const rootRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (surface === 'composer') {
      playAppshotEntrance(model.id, rootRef.current)
    }
  }, [model.id, surface])

  return (
    <>
      {/* Held: no visible entry, out of the accessibility tree and the tab order, its box still laid out. */}
      <div
        aria-hidden={held || undefined}
        className={cn('group/attachment relative min-w-0 max-w-full shrink-0', held && 'opacity-0')}
        data-appshot-held={held ? '' : undefined}
        data-appshot-id={model.id}
        data-appshot-variant={variant}
        inert={held}
        ref={rootRef}
      >
        <Popover onOpenChange={setOpen} open={open}>
          {/* The hint already says what an appshot carries; the tooltip waits until it is gone. Always a Tip,
              disabled without a label, so the window text arriving never remounts the chip's button. */}
          <Tip
            disabled={!tip || hint}
            label={tip || names.title}
            onOpenChange={setTipOpen}
            open={tipOpen}
          >
            <PopoverTrigger asChild>
              <button
                aria-busy={model.uploadState === 'uploading' || model.reading || undefined}
                aria-label={appshotChipLabel(copy, c, model, locale)}
                className={cn(
                  pillButtonClass(hasUploadError),
                  'w-full max-w-80',
                  surface === 'transcript' && 'rounded-lg border-(--ui-stroke-tertiary) bg-transparent shadow-none'
                )}
                data-kind="image"
                data-slot="composer-attachment"
                data-upload-error={hasUploadError ? '' : undefined}
                ref={triggerRef}
                type="button"
              >
                <ChipThumb
                  extras={carriesAppshotRead(model.parts)}
                  model={model}
                  onImageError={onImageError}
                  variant={variant}
                />
                <ChipText model={model} variant={variant} />
              </button>
            </PopoverTrigger>
          </Tip>
          <AppshotDetail
            copy={copy}
            imageFallback={imageFallback}
            locale={locale}
            model={model}
            onImageError={onImageError}
            onOpenImage={() => {
              setOpen(false)
              onOpenImage()
            }}
            onRemove={onRemove}
            onRemovePart={onRemovePart}
            side={surface === 'composer' ? 'top' : 'bottom'}
            textFallback={textFallback}
          />
        </Popover>
        {hint && !open && <AppshotHint triggerRef={triggerRef} />}
        {onRemove && <PillRemoveButton label={names.remove} onClick={onRemove} />}
      </div>
      {lightbox}
    </>
  )
}

type AppshotLinkTarget = NonNullable<AppshotIncludedParts['links']>[number]

// What a row shows of an address: the host first, so the ellipsis cuts the path, not the domain.
const withoutScheme = (url: string) => url.replace(/^https?:\/\//i, '')

/** One line, cut with an ellipsis: the whole text stays in the DOM, and `tip` shows it in full. */
function PartRow({
  action,
  children,
  label,
  onRemove,
  removeLabel,
  tip,
  value
}: {
  /** A control of the row's own, before its remove. */
  action?: ReactNode
  /** What the row's disclosure opens, in place under it. */
  children?: ReactNode
  label: ReactNode
  onRemove?: () => void
  removeLabel?: string
  tip?: ReactNode
  value?: ReactNode
}) {
  return (
    <li className="flex flex-col text-xs leading-6" data-slot="appshot-part">
      <div className="flex min-h-6 min-w-0 items-center gap-1">
        <Tip label={tip}>
          <span className="min-w-0 flex-1 truncate">
            <span className="text-foreground">{label}</span>
            {value && <span className="text-muted-foreground"> · {value}</span>}
          </span>
        </Tip>
        {action}
        {onRemove && (
          <Button aria-label={removeLabel} onClick={onRemove} size="icon-xs" variant="ghost">
            <X />
          </Button>
        )}
      </div>
      {children}
    </li>
  )
}

/** A disclosure named by what it shows; `aria-expanded` says which way it is. */
function DisclosureButton({
  controls,
  label,
  onToggle,
  open
}: {
  controls: string
  label: string
  onToggle: () => void
  open: boolean
}) {
  return (
    <Button
      aria-controls={controls}
      aria-expanded={open}
      aria-label={label}
      onClick={onToggle}
      size="icon-xs"
      variant="ghost"
    >
      <DisclosureCaret open={open} />
    </Button>
  )
}

// A disclosure's content, opened in place under its row and ruled off from the next one; about
// eight lines, then it scrolls.
const DISCLOSED_REGION_CLASS =
  'mb-1 max-h-48 overflow-y-auto border-y border-(--ui-stroke-tertiary) py-1 text-xs text-muted-foreground'

/** A link target as one line: its name, then where it goes. Read only, never followed from here. */
function LinkLine({ link }: { link: AppshotLinkTarget }) {
  return (
    <li className="leading-6">
      <Tip
        label={
          <>
            {link.name && <bdi className="block">{link.name}</bdi>}
            <bdi className="block">{link.url}</bdi>
          </>
        }
      >
        <span className="flex min-w-0 gap-1.5">
          {link.name && <bdi className="min-w-0 truncate text-foreground">{link.name}</bdi>}
          <bdi className="min-w-[40%] flex-1 truncate">{withoutScheme(link.url)}</bdi>
        </span>
      </Tip>
    </li>
  )
}

function AppshotDetail({
  copy,
  imageFallback,
  locale,
  model,
  onImageError,
  onOpenImage,
  onRemove,
  onRemovePart,
  side,
  textFallback
}: Omit<AppshotChipProps, 'lightbox' | 'surface' | 'triggerRef'> & {
  copy: AppshotCopy
  locale: string
  side: 'bottom' | 'top'
}) {
  const [textOpen, setTextOpen] = useState(false)
  const [linksOpen, setLinksOpen] = useState(false)
  const [size, setSize] = useState<string>()
  const textId = useId()
  const linksId = useId()
  const contentRef = useRef<HTMLDivElement>(null)
  const { parts } = model
  const c = appshotCopy(locale)

  // The row's X goes with its row: focus stays in the detail rather than dropping to the page.
  const removePart = (part: AppshotTextPart) =>
    onRemovePart
      ? () => {
          contentRef.current?.focus()
          onRemovePart(part)
        }
      : undefined

  const format = new Intl.NumberFormat(locale).format
  const characters = parts.text ? copy.characters(parts.text.length, format(parts.text.length)) : ''
  const names = appshotNames(copy, c, model)

  const textNote =
    model.textGap === 'truncated'
      ? c.textGaps.truncated(format(SCREENSHOT_TEXT_MAX_CHARS))
      : model.textGap
        ? c.textGaps.partial
        : !parts.text && model.textMissing

  return (
    <PopoverContent
      align="start"
      aria-label={names.title}
      className="flex max-h-(--radix-popover-content-available-height) flex-col gap-2 overflow-y-auto"
      data-appshot-id={model.id}
      // Radix's focus scope makes the content itself focusable (tabIndex -1).
      ref={contentRef}
      side={side}
    >
      {model.image && (
        <button
          aria-label={copy.openScreenshot}
          className="block shrink-0 cursor-pointer overflow-hidden rounded-md border border-(--ui-stroke-tertiary)"
          onClick={onOpenImage}
          type="button"
        >
          <img
            alt=""
            className="max-h-40 w-full object-contain"
            draggable={false}
            onError={onImageError}
            onLoad={event => {
              const { naturalHeight, naturalWidth } = event.currentTarget
              setSize(naturalWidth && naturalHeight ? `${naturalWidth}×${naturalHeight}` : undefined)
            }}
            src={model.image}
          />
        </button>
      )}
      <ul className="flex flex-col">
        {/* Only with a read: the image tag's app names the chip, but is nothing the model reads. */}
        {parts.app && (
          <PartRow
            label={c.appRow}
            onRemove={removePart('app')}
            removeLabel={c.removeApp}
            // The exe only says which program file drew the window: kept to this tooltip.
            tip={
              <>
                <bdi className="block">{parts.app}</bdi>
                {model.process && <bdi className="block opacity-55">{model.process}</bdi>}
              </>
            }
            value={<bdi>{parts.app}</bdi>}
          />
        )}
        {imageFallback ?? (
          <PartRow
            label={copy.screenshot}
            onRemove={onRemove}
            removeLabel={names.remove}
            value={model.imageIsFull ? size : undefined}
          />
        )}
        {parts.text ? (
          <PartRow
            action={
              <DisclosureButton
                controls={textId}
                label={copy.windowText}
                onToggle={() => setTextOpen(value => !value)}
                open={textOpen}
              />
            }
            label={copy.windowText}
            onRemove={removePart('text')}
            removeLabel={copy.removeWindowText}
            value={characters}
          >
            {textOpen && (
              <div
                aria-label={copy.windowText}
                className={cn(DISCLOSED_REGION_CLASS, 'whitespace-pre-wrap wrap-anywhere')}
                id={textId}
                role="region"
                tabIndex={0}
              >
                {parts.text}
              </div>
            )}
          </PartRow>
        ) : (
          textFallback
        )}
        {parts.url && (
          <PartRow
            label={copy.url}
            onRemove={removePart('url')}
            removeLabel={copy.removeUrl}
            tip={<bdi>{parts.url}</bdi>}
            value={<bdi>{withoutScheme(parts.url)}</bdi>}
          />
        )}
        {parts.links && (
          <PartRow
            action={
              <DisclosureButton
                controls={linksId}
                label={c.links}
                onToggle={() => setLinksOpen(value => !value)}
                open={linksOpen}
              />
            }
            label={c.links}
            onRemove={removePart('links')}
            removeLabel={`${c.remove}: ${c.links}`}
            value={format(parts.links.length)}
          >
            {linksOpen && (
              <div aria-label={c.links} className={DISCLOSED_REGION_CLASS} id={linksId} role="region" tabIndex={0}>
                <ul>
                  {parts.links.map((link, index) => (
                    <LinkLine key={`${index}:${link.url}`} link={link} />
                  ))}
                </ul>
              </div>
            )}
          </PartRow>
        )}
        {parts.title && (
          <PartRow
            label={copy.windowTitle}
            onRemove={removePart('title')}
            removeLabel={copy.removeWindowTitle}
            tip={<bdi>{parts.title}</bdi>}
            value={<bdi>{parts.title}</bdi>}
          />
        )}
      </ul>
      {textNote && (
        <p
          className="border-t border-(--ui-stroke-tertiary) pt-2 text-xs text-muted-foreground"
          data-slot="appshot-text-gap"
        >
          {textNote}
        </p>
      )}
      {model.blackArea && (
        <p
          className="border-t border-(--ui-stroke-tertiary) pt-2 text-xs text-muted-foreground"
          data-slot="appshot-black-area"
        >
          {c.blackArea}
        </p>
      )}
      {model.redactions > 0 && (
        <p
          className="border-t border-(--ui-stroke-tertiary) pt-2 text-xs text-muted-foreground"
          data-slot="appshot-redactions"
        >
          {copy.secretsHidden(model.redactions, format(model.redactions))}
        </p>
      )}
    </PopoverContent>
  )
}

// ---------------------------------------------------------------------------
// Composer
// ---------------------------------------------------------------------------

/** An appshot in the composer: its image attachment and, once read, its text attachment. */
export function ComposerAppshotChip({
  image,
  onRemove,
  text
}: {
  image: ComposerAttachment
  onRemove?: (id: string) => void
  text?: ComposerAttachment
}) {
  const { t } = useI18n()
  const scope = useComposerScope()
  const cwd = useStore(useSessionView().$cwd)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const lightbox = useAttachmentImageLightbox(image, () => triggerRef.current)
  const id = image.appshot?.id ?? ''
  const textTag = text?.appshot?.part === 'text' ? text.appshot : undefined
  const imageTag = image.appshot?.part === 'image' ? image.appshot : undefined
  const app = textTag?.read.context.app ?? imageTag?.app ?? ''
  const held = useStore($appshotEntries)[id] === 'held'
  const reading = Boolean(useStore($readingAppshots)[id]) && !textTag
  const parts = textTag ? appshotIncludedParts(textTag.read, textTag.removed) : NO_PARTS

  const model: AppshotModel = {
    id,
    app,
    parts,
    process: textTag?.read.context.process,
    thumbnail: image.thumbnailUrl || image.previewUrl,
    image: image.previewUrl || image.thumbnailUrl,
    imageIsFull: Boolean(image.previewUrl),
    uploadState: worstUploadState(image, text),
    redactions: textTag ? appshotRedactions(textTag.read, textTag.removed) : 0,
    textGap: textTag && textGapOf(textTag.read, parts),
    textMissing: imageTag?.textMissing,
    blackArea: imageTag?.blackArea,
    reading
  }

  // The chip and its detail go with it: focus goes back to where the person writes.
  const removeAll = onRemove
    ? () => {
        forgetAppshot(id)
        onRemove(image.id)

        if (text) {
          onRemove(text.id)
        }

        requestComposerFocus(scope.target)
      }
    : undefined

  const removePart = onRemove
    ? (part: AppshotTextPart) =>
        void removeAppshotTextPart(id, part, {
          cwd: cwd || '',
          onError: error => notifyError(error, t.desktop.pasteAttachFailed),
          onRemove,
          scope: scope.attachments
        })
    : undefined

  return (
    <AppshotChip
      held={held}
      lightbox={lightbox.lightbox}
      model={model}
      onOpenImage={() => void lightbox.open()}
      onRemove={removeAll}
      onRemovePart={removePart}
      surface="composer"
      triggerRef={triggerRef}
    />
  )
}

// ---------------------------------------------------------------------------
// Transcript
// ---------------------------------------------------------------------------

// A sent appshot's text file, parsed; null when it is not an appshot read. Re-readable, so a cache.
const sentReads = new LruCache<string, AppshotText | null>(64)

/** A sent appshot's window read, read off disk once the chip mounts; never blocks the chip. A network
 *  share is not read unasked (silent SMB auth): its text waits behind the detail's open button. */
function useSentAppshotRead(path: string): { failed: boolean; read?: AppshotText } {
  const deferRead = !isDesktopFsRemoteMode() && deferNetworkPreview(path)

  const [state, setState] = useState<{ failed: boolean; path: string; read?: AppshotText }>(() => {
    const cached = sentReads.get(path)

    return { failed: cached === null, path, read: cached ?? undefined }
  })

  useEffect(() => {
    if (deferRead || sentReads.has(path)) {
      return
    }

    let alive = true

    void readDesktopFileText(path, undefined, { automatic: true })
      .then(result => (isReadFileErrorResult(result) ? null : parseAppshotText(result.text)))
      .catch(() => null)
      .then(read => {
        sentReads.set(path, read)

        if (alive) {
          setState({ failed: read === null, path, read: read ?? undefined })
        }
      })

    return () => {
      alive = false
    }
  }, [deferRead, path])

  if (deferRead) {
    return { failed: true }
  }

  return state.path === path ? state : { failed: false }
}

/** A sent half that is not in hand, one action away: it opens as any sent file does, on click only. */
function OpenFileRow({ label, note, openLabel, path }: { label: string; note?: string; openLabel: string; path: string }) {
  const { t } = useI18n()
  const { open, openFailed } = useOpenMediaFile(path)

  return (
    <PartRow
      action={
        <Button aria-label={openLabel} onClick={open} size="icon-xs" variant="ghost">
          <ExternalLink />
        </Button>
      }
      label={label}
      value={openFailed ? t.composer.previewUnavailable : note}
    />
  )
}

/** A sent picture the chip can show, or why it has none: `missing` unless it only waits to be asked for. */
function useSentAppshotPicture(source = '') {
  const { deferred, failed, id: path, src, zoomSrc } = useDirectiveImageSource(source)
  // The one that would not paint: another source gets its own chance.
  const [broken, setBroken] = useState<string | null>(null)
  const shown = src !== null && src !== broken

  return {
    missing: !shown && !deferred && (!source || failed || src !== null),
    onError: () => setBroken(src),
    // A picture whose bytes were in the message is nowhere else to be opened from.
    openPath: !shown && (failed || src !== null) && !/^(?:blob|data):/i.test(path) ? path : undefined,
    src: shown ? src : undefined,
    zoomSrc: shown ? (zoomSrc ?? undefined) : undefined
  }
}

/** A sent appshot (its text's ref, and its picture's unless that is gone), read-only. */
export function AppshotRefChip({ group }: { group: AppshotRefGroup }) {
  const { locale, t } = useI18n()
  const c = appshotCopy(locale)
  const copy = t.composer.appshot
  const textPath = useSessionFilePath(group.textPath)
  const { failed, read } = useSentAppshotRead(textPath)
  const picture = useSentAppshotPicture(group.imageSource)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const { download, saving } = useImageDownload(picture.zoomSrc)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const parts = read ? appshotIncludedParts(read) : NO_PARTS
  const pictureMissing = picture.missing && !group.pictureUnidentified

  const model: AppshotModel = {
    id: group.id,
    app: read?.context.app ?? appshotAppFromSlug(group.slug ?? ''),
    parts,
    textSent: true,
    thumbnail: picture.src,
    image: picture.zoomSrc ?? picture.src,
    imageIsFull: Boolean(picture.zoomSrc),
    pictureMissing: pictureMissing && (failed || Boolean(read)),
    redactions: read ? appshotRedactions(read) : 0,
    textGap: read && textGapOf(read, parts)
  }

  const missingNote = pictureMissing ? c.pictureUnavailable : undefined

  return (
    <AppshotChip
      imageFallback={
        picture.openPath ? (
          <OpenFileRow label={copy.screenshot} note={missingNote} openLabel={copy.openScreenshot} path={picture.openPath} />
        ) : missingNote ? (
          <PartRow label={copy.screenshot} value={missingNote} />
        ) : undefined
      }
      lightbox={
        picture.zoomSrc ? (
          <ImageLightbox
            alt={model.app || copy.screenshot}
            copy={t.desktop}
            onClick={download}
            onOpenChange={setLightboxOpen}
            open={lightboxOpen}
            returnFocus={() => triggerRef.current}
            saving={saving}
            src={picture.zoomSrc}
          />
        ) : null
      }
      model={model}
      onImageError={picture.onError}
      onOpenImage={() => setLightboxOpen(true)}
      surface="transcript"
      textFallback={
        failed ? <OpenFileRow label={copy.windowText} openLabel={copy.openWindowText} path={textPath} /> : undefined
      }
      triggerRef={triggerRef}
    />
  )
}
