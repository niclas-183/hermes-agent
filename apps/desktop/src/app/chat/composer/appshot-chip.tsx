import { useStore } from '@nanostores/react'
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react'

import { useSessionView } from '@/app/chat/session-view'
import { useDirectiveImageSource, useSessionFilePath } from '@/components/assistant-ui/directive-content'
import { useOpenMediaFile } from '@/components/chat/media-attachment'
import { ImageLightbox } from '@/components/chat/zoomable-image'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useImageDownload } from '@/hooks/use-image-download'
import { type Translations, useI18n } from '@/i18n'
import {
  appshotAppFromSlug,
  type AppshotIncludedParts,
  appshotIncludedParts,
  appshotLabel,
  appshotRedactions,
  type AppshotRefGroup,
  type AppshotTextPart
} from '@/lib/appshot'
import { type AppshotText, parseAppshotText } from '@/lib/appshot-context'
import { isReadFileErrorResult, readDesktopFileText } from '@/lib/desktop-fs'
import { AppWindow, ExternalLink, ImageIcon, X } from '@/lib/icons'
import { LruCache } from '@/lib/lru-cache'
import { cn } from '@/lib/utils'
import type { ComposerAttachment } from '@/store/composer'
import { notifyError } from '@/store/notifications'

import { removeAppshotTextPart } from './appshot-actions'
import { PILL_LABEL_CLASS, pillButtonClass, PillRemoveButton, PillThumb, useAttachmentImageLightbox } from './attachment-pill'
import { requestComposerFocus } from './focus'
import { useComposerScope } from './scope'

/*
 * One chip for an appshot (`src/lib/appshot.ts`): its screenshot's thumbnail, the
 * app and where it was (host or window title), and which parts of the window read
 * it carries. Clicking it opens the detail: the screenshot (to the lightbox), each
 * part with its size, the window text on demand, and, in the composer, a remove
 * per part. The same chip, read-only, stands for a sent appshot in the transcript.
 */

type AppshotCopy = Translations['composer']['appshot']

interface AppshotModel {
  id: string
  app: string
  parts: AppshotIncludedParts
  /** The chip's square. */
  thumbnail?: string
  /** The detail's picture: the full source when one is in hand. */
  image?: string
  /** `image` is the screenshot at full size, so its pixel size is the screenshot's. */
  imageIsFull: boolean
  /** The worst of its attachments' upload states, shown as an image chip shows its own. */
  uploadState?: ComposerAttachment['uploadState']
  /** Credential-like values main redacted in the parts still included. */
  redactions: number
}

const NO_PARTS: AppshotIncludedParts = { text: undefined, title: undefined, url: undefined }

// Worst first: an error on either half outranks an upload still running on either.
const UPLOAD_STATES_WORST_FIRST = ['error', 'uploading'] as const

const worstUploadState = (...attachments: Array<ComposerAttachment | undefined>): ComposerAttachment['uploadState'] =>
  UPLOAD_STATES_WORST_FIRST.find(state => attachments.some(attachment => attachment?.uploadState === state))

interface AppshotChipProps {
  model: AppshotModel
  surface: 'composer' | 'transcript'
  lightbox: ReactNode
  onOpenImage: () => void
  /** Composer only: remove the whole appshot (both attachments, and the text's file). */
  onRemove?: () => void
  /** Composer only: remove one part of the window read. */
  onRemovePart?: (part: AppshotTextPart) => void
  /** Stands in for the window text row when the text is not in hand (a sent appshot that could not be read). */
  textFallback?: ReactNode
  /** The chip's button: where focus returns from the lightbox. */
  triggerRef: RefObject<HTMLButtonElement | null>
}

function listParts(copy: AppshotCopy, parts: AppshotIncludedParts, locale: string): string {
  const names = [
    parts.text && copy.includesText,
    parts.url && copy.includesUrl,
    parts.title && copy.includesTitle
  ].filter((name): name is string => Boolean(name))

  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(names)
}

/** The chip's accessible name: "Appshot from Notepad, includes text and window title". */
export function appshotChipLabel(copy: AppshotCopy, model: Pick<AppshotModel, 'app' | 'parts'>, locale: string) {
  const parts = listParts(copy, model.parts, locale)

  return parts ? copy.chipLabel(model.app, parts) : copy.title(model.app)
}

function AppshotChip({
  lightbox,
  model,
  onOpenImage,
  onRemove,
  onRemovePart,
  surface,
  textFallback,
  triggerRef
}: AppshotChipProps) {
  const { locale, t } = useI18n()
  const copy = t.composer.appshot
  const [open, setOpen] = useState(false)
  const { app, detail } = appshotLabel(model.app, model.parts)
  const markers = [model.parts.text && copy.markerText, model.parts.url && copy.markerUrl].filter(Boolean) as string[]
  const hasUploadError = model.uploadState === 'error'

  return (
    <>
      <div className="group/attachment relative min-w-0 shrink-0" data-appshot-id={model.id}>
        <Popover onOpenChange={setOpen} open={open}>
          <PopoverTrigger asChild>
            <button
              aria-busy={model.uploadState === 'uploading' || undefined}
              aria-label={appshotChipLabel(copy, model, locale)}
              className={cn(
                pillButtonClass(hasUploadError),
                // One line, so it stands as tall as an image chip; the markers need the extra width.
                'max-w-72',
                surface === 'transcript' && 'rounded-lg border-(--ui-stroke-tertiary) bg-transparent shadow-none'
              )}
              data-kind="image"
              data-slot="composer-attachment"
              data-upload-error={hasUploadError ? '' : undefined}
              ref={triggerRef}
              type="button"
            >
              <PillThumb alt="" icon={ImageIcon} image={model.thumbnail} uploadState={model.uploadState} />
              <span className="flex min-w-0 items-center gap-1.5">
                <span className={cn(PILL_LABEL_CLASS, 'flex min-w-0 items-center gap-1')}>
                  <AppWindow aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate">
                    {app}
                    {detail && <span className="text-muted-foreground"> · {detail}</span>}
                  </span>
                </span>
                {markers.length > 0 && (
                  <span className="flex shrink-0 gap-1">
                    {markers.map(marker => (
                      <Badge key={marker} size="xs" variant="outline">
                        {marker}
                      </Badge>
                    ))}
                  </span>
                )}
              </span>
            </button>
          </PopoverTrigger>
          <AppshotDetail
            copy={copy}
            locale={locale}
            model={model}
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
        {onRemove && <PillRemoveButton label={copy.removeAppshot(model.app)} onClick={onRemove} />}
      </div>
      {lightbox}
    </>
  )
}

function PartRow({
  action,
  label,
  onRemove,
  removeLabel,
  value
}: {
  /** A control of the row's own, before its remove. */
  action?: ReactNode
  label: ReactNode
  onRemove?: () => void
  removeLabel?: string
  value?: ReactNode
}) {
  return (
    <li className="flex min-h-6 items-start gap-1 text-xs leading-6" data-slot="appshot-part">
      <span className="min-w-0 flex-1">
        <span className="text-foreground">{label}</span>
        {value && <span className="wrap-anywhere text-muted-foreground"> · {value}</span>}
      </span>
      {action}
      {onRemove && (
        <Button aria-label={removeLabel} onClick={onRemove} size="icon-xs" variant="ghost">
          <X />
        </Button>
      )}
    </li>
  )
}

function AppshotDetail({
  copy,
  locale,
  model,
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
  const [size, setSize] = useState<string>()
  const textId = useId()
  const contentRef = useRef<HTMLDivElement>(null)
  const { parts } = model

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

  return (
    <PopoverContent
      align="start"
      aria-label={copy.title(model.app)}
      className="flex max-h-(--radix-popover-content-available-height) flex-col gap-2 overflow-y-auto"
      data-appshot-id={model.id}
      // Radix's focus scope makes the content itself focusable (tabIndex -1).
      ref={contentRef}
      side={side}
    >
      {model.image && (
        <button
          aria-label={copy.openScreenshot}
          className="block cursor-pointer overflow-hidden rounded-md border border-(--ui-stroke-tertiary)"
          onClick={onOpenImage}
          type="button"
        >
          <img
            alt=""
            className="max-h-40 w-full object-contain"
            draggable={false}
            onLoad={event => {
              const { naturalHeight, naturalWidth } = event.currentTarget
              setSize(naturalWidth && naturalHeight ? `${naturalWidth}×${naturalHeight}` : undefined)
            }}
            src={model.image}
          />
        </button>
      )}
      <ul className="flex flex-col">
        <PartRow
          label={copy.screenshot}
          onRemove={onRemove}
          removeLabel={copy.removeAppshot(model.app)}
          value={model.imageIsFull ? size : undefined}
        />
        {parts.text ? (
          <PartRow
            action={
              // A disclosure named by what it shows; `aria-expanded` says which way it is.
              <Button
                aria-controls={textId}
                aria-expanded={textOpen}
                aria-label={copy.windowText}
                onClick={() => setTextOpen(value => !value)}
                size="icon-xs"
                variant="ghost"
              >
                <DisclosureCaret open={textOpen} />
              </Button>
            }
            label={copy.windowText}
            onRemove={removePart('text')}
            removeLabel={copy.removeWindowText}
            value={characters}
          />
        ) : (
          textFallback
        )}
        {parts.url && (
          <PartRow label={copy.url} onRemove={removePart('url')} removeLabel={copy.removeUrl} value={parts.url} />
        )}
        {parts.title && (
          <PartRow
            label={copy.windowTitle}
            onRemove={removePart('title')}
            removeLabel={copy.removeWindowTitle}
            value={parts.title}
          />
        )}
      </ul>
      {model.redactions > 0 && (
        <p className="text-xs text-muted-foreground" data-slot="appshot-redactions">
          {copy.secretsHidden(model.redactions, format(model.redactions))}
        </p>
      )}
      {parts.text && textOpen && (
        <div
          aria-label={copy.windowText}
          className="max-h-48 shrink-0 overflow-y-auto whitespace-pre-wrap wrap-anywhere border-t border-(--ui-stroke-tertiary) pt-2 text-xs text-muted-foreground"
          id={textId}
          role="region"
          tabIndex={0}
        >
          {parts.text}
        </div>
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
  const app = textTag?.read.context.app ?? (image.appshot?.part === 'image' ? image.appshot.app : undefined) ?? ''

  const model: AppshotModel = {
    id,
    app,
    parts: textTag ? appshotIncludedParts(textTag.read, textTag.removed) : NO_PARTS,
    thumbnail: image.thumbnailUrl || image.previewUrl,
    image: image.previewUrl || image.thumbnailUrl,
    imageIsFull: Boolean(image.previewUrl),
    uploadState: worstUploadState(image, text),
    redactions: textTag ? appshotRedactions(textTag.read, textTag.removed) : 0
  }

  // The chip and its detail go with it: focus goes back to where the person writes.
  const removeAll = onRemove
    ? () => {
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

/** A sent appshot's window read, read off disk once the chip mounts; never blocks the chip. */
function useSentAppshotRead(path: string): { failed: boolean; read?: AppshotText } {
  const [state, setState] = useState<{ failed: boolean; path: string; read?: AppshotText }>(() => {
    const cached = sentReads.get(path)

    return { failed: cached === null, path, read: cached ?? undefined }
  })

  useEffect(() => {
    if (sentReads.has(path)) {
      return
    }

    let alive = true

    void readDesktopFileText(path)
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
  }, [path])

  return state.path === path ? state : { failed: false }
}

/** A sent appshot (both refs of one capture), read-only. */
export function AppshotRefChip({ group }: { group: AppshotRefGroup }) {
  const { t } = useI18n()
  const copy = t.composer.appshot
  const textPath = useSessionFilePath(group.textPath)
  const { failed, read } = useSentAppshotRead(textPath)
  const { src, zoomSrc } = useDirectiveImageSource(group.imageSource)
  const { open: openText, openFailed } = useOpenMediaFile(textPath)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const { download, saving } = useImageDownload(zoomSrc ?? undefined)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const model: AppshotModel = {
    id: group.id,
    app: read?.context.app ?? appshotAppFromSlug(group.slug),
    parts: read ? appshotIncludedParts(read) : NO_PARTS,
    thumbnail: src ?? undefined,
    image: zoomSrc ?? src ?? undefined,
    imageIsFull: Boolean(zoomSrc),
    redactions: read ? appshotRedactions(read) : 0
  }

  // Without the read, the text is one action away: the file opens as any sent file does.
  const textFallback = failed ? (
    <PartRow
      action={
        <Button aria-label={copy.openWindowText} onClick={openText} size="icon-xs" variant="ghost">
          <ExternalLink />
        </Button>
      }
      label={copy.windowText}
      value={openFailed ? t.composer.previewUnavailable : undefined}
    />
  ) : null

  return (
    <AppshotChip
      lightbox={
        zoomSrc ? (
          <ImageLightbox
            alt={model.app}
            copy={t.desktop}
            onClick={download}
            onOpenChange={setLightboxOpen}
            open={lightboxOpen}
            returnFocus={() => triggerRef.current}
            saving={saving}
            src={zoomSrc}
          />
        ) : null
      }
      model={model}
      onOpenImage={() => setLightboxOpen(true)}
      surface="transcript"
      textFallback={textFallback}
      triggerRef={triggerRef}
    />
  )
}
