import { type ComponentType, type ReactNode, useState } from 'react'

import { ImageLightbox } from '@/components/chat/zoomable-image'
import { Codicon } from '@/components/ui/codicon'
import { useImageDownload } from '@/hooks/use-image-download'
import { useI18n } from '@/i18n'
import { readDesktopFileDataUrlLocalFirst } from '@/lib/desktop-fs'
import { AlertCircle, Loader2 } from '@/lib/icons'
import { cn } from '@/lib/utils'
import type { ComposerAttachment } from '@/store/composer'
import { notifyError } from '@/store/notifications'

/*
 * The pieces of a composer attachment chip, shared by the file/image chip
 * (`attachments.tsx`) and the appshot chip (`appshot-chip.tsx`) so both are one
 * look: the redesign repaints them through `data-slot="composer-attachment"`.
 */

export const pillButtonClass = (hasUploadError = false) =>
  cn(
    'flex max-w-56 items-center gap-2 rounded-2xl border bg-background/50 px-2 py-1.5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] transition-colors disabled:cursor-default',
    hasUploadError
      ? 'border-destructive/45 hover:border-destructive/60'
      : 'border-border/60 hover:border-primary/35 hover:bg-accent/45'
  )

export const PILL_LABEL_CLASS = 'block truncate text-[0.72rem] font-medium leading-4 text-foreground/90'

export const PILL_DETAIL_CLASS = 'block truncate text-[0.62rem] leading-3.5'

/** The pill's square: the image itself when one is cached, else the kind's icon, under the upload state. */
export function PillThumb({
  alt,
  box = 'size-8',
  icon: Icon,
  image,
  onImageError,
  uploadState
}: {
  alt: string
  /** Its box and corners, replacing the square (the appshot chip's wide thumbnails). */
  box?: string
  icon: ComponentType<{ className?: string }>
  image?: string
  /** The image could not be shown: the caller drops it for the icon. */
  onImageError?: () => void
  uploadState?: ComposerAttachment['uploadState']
}) {
  return (
    <span
      className={cn(
        'relative grid shrink-0 place-items-center overflow-hidden rounded-lg border border-border/55 bg-muted/35 text-muted-foreground',
        box
      )}
      data-slot="attachment-thumb"
    >
      {image ? (
        <img alt={alt} className="size-full object-cover" draggable={false} onError={onImageError} src={image} />
      ) : (
        <Icon className="size-3.5" />
      )}
      {uploadState === 'uploading' && (
        <span className="absolute inset-0 grid place-items-center bg-background/60 backdrop-blur-[1px]">
          <Loader2 className="size-3.5 animate-spin text-foreground/75" />
        </span>
      )}
      {uploadState === 'error' && (
        <span className="absolute inset-0 grid place-items-center bg-destructive/15">
          <AlertCircle className="size-3.5 text-destructive" />
        </span>
      )}
    </span>
  )
}

/** The corner remove badge; it shows on the chip's hover or its own focus. */
export function PillRemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      aria-label={label}
      className="absolute -right-1 -top-1 grid size-3.5 place-items-center rounded-full border border-border/70 bg-background text-muted-foreground opacity-0 shadow-xs transition hover:bg-accent hover:text-foreground group-hover/attachment:opacity-100 focus-visible:opacity-100"
      data-slot="composer-attachment-remove"
      onClick={onClick}
      type="button"
    >
      <Codicon name="close" size="0.625rem" />
    </button>
  )
}

/**
 * Full-size viewing for an image chip. Keeps full image bytes out of composer state:
 * a chip reads its path only when opened; `previewUrl` remains a compatibility fallback
 * for older drafts. `open` resolves false when nothing could be shown (already reported).
 */
export function useAttachmentImageLightbox(
  attachment: ComposerAttachment | undefined,
  returnFocus?: () => HTMLElement | null
): {
  lightbox: ReactNode
  open: () => Promise<boolean>
} {
  const { t } = useI18n()
  const c = t.composer
  const [loadedImageSrc, setLoadedImageSrc] = useState<string>()
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const isImage = attachment?.kind === 'image' && attachment.uploadState !== 'uploading'
  const lightboxSrc = isImage ? attachment.previewUrl || loadedImageSrc : undefined
  const { download, saving } = useImageDownload(lightboxSrc)

  async function open(): Promise<boolean> {
    if (!attachment || !isImage) {
      return false
    }

    try {
      let source = lightboxSrc || ''

      // Upload may replace `path` with a gateway-side staged path while
      // `detail` still carries the original host path. If submit then fails,
      // keep the surviving chip previewable across split-filesystem setups.
      if (!source) {
        const paths = [attachment.path, attachment.detail].filter(
          (path, index, candidates): path is string => Boolean(path) && candidates.indexOf(path) === index
        )

        let lastError: unknown

        for (const path of paths) {
          try {
            source = await readDesktopFileDataUrlLocalFirst(path)

            if (source) {
              break
            }
          } catch (error) {
            lastError = error
          }
        }

        if (!source && lastError) {
          throw lastError
        }
      }

      if (!source) {
        throw new Error(c.couldNotPreview(attachment.label))
      }

      setLoadedImageSrc(source)
      setLightboxOpen(true)

      return true
    } catch (error) {
      notifyError(error, c.previewUnavailable)

      return false
    }
  }

  const lightbox = lightboxSrc ? (
    <ImageLightbox
      alt={attachment?.label ?? ''}
      copy={t.desktop}
      onClick={download}
      onOpenChange={next => {
        setLightboxOpen(next)

        if (!next && !attachment?.previewUrl) {
          setLoadedImageSrc(undefined)
        }
      }}
      open={lightboxOpen}
      returnFocus={returnFocus}
      saving={saving}
      src={lightboxSrc}
    />
  ) : null

  return { lightbox, open }
}
