import { useStore } from '@nanostores/react'

import { useSessionView } from '@/app/chat/session-view'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { groupComposerAttachments } from '@/lib/appshot'
import { AudioLines, FileText, FolderOpen, ImageIcon, Link, Play, Terminal } from '@/lib/icons'
import { normalizeOrLocalPreviewTarget } from '@/lib/local-preview'
import { cn } from '@/lib/utils'
import type { ComposerAttachment } from '@/store/composer'
import { notifyError } from '@/store/notifications'
import { openPreview } from '@/store/preview'

import { ComposerAppshotChip } from './appshot-chip'
import {
  PILL_DETAIL_CLASS,
  PILL_LABEL_CLASS,
  pillButtonClass,
  PillRemoveButton,
  PillThumb,
  useAttachmentImageLightbox
} from './attachment-pill'

export function AttachmentList({
  attachments,
  onRemove,
  portal = false
}: {
  attachments: ComposerAttachment[]
  onRemove?: (id: string) => void
  /** The redesign's chip: filename + extension only; size/type only when the upload failed. */
  portal?: boolean
}) {
  return (
    <div
      className="flex max-w-full flex-shrink-0 flex-wrap items-end gap-1.5 px-1 pt-1 overflow-hidden"
      data-slot="composer-attachments"
    >
      {groupComposerAttachments(attachments).map(item =>
        item.kind === 'appshot' ? (
          <ComposerAppshotChip
            image={item.image}
            key={`appshot:${item.id}`}
            onRemove={onRemove}
            text={item.text}
          />
        ) : (
          <AttachmentPill
            attachment={item.attachment}
            key={item.attachment.occurrenceId ? `occ:${item.attachment.occurrenceId}` : item.attachment.id}
            onRemove={onRemove}
            portal={portal}
          />
        )
      )}
    </div>
  )
}

/** Redesign chips name the file and its extension; classic keeps the label as authored. */
function attachmentDisplayLabel(label: string, portal: boolean): string {
  return portal ? (label.split(/[\\/]/).pop() ?? label) : label
}

/** Size/type is diagnostic on the redesign: only an upload error earns the second line. */
function attachmentDisplayDetail(detail: string | undefined, portal: boolean, hasUploadError: boolean): string | undefined {
  return portal && !hasUploadError ? undefined : detail
}

const KIND_ICONS = {
  audio: AudioLines,
  file: FileText,
  folder: FolderOpen,
  image: ImageIcon,
  terminal: Terminal,
  url: Link,
  video: Play
} as const

function AttachmentPill({
  attachment,
  onRemove,
  portal = false
}: {
  attachment: ComposerAttachment
  onRemove?: (id: string) => void
  portal?: boolean
}) {
  const { t } = useI18n()
  const c = t.composer

  // The tile's cwd when this pill lives in a tile composer, not the primary's:
  // a relative attachment path has to resolve against its own session's root.
  const cwd = useStore(useSessionView().$cwd)
  const isUploading = attachment.uploadState === 'uploading'
  const hasUploadError = attachment.uploadState === 'error'

  const canPreview = attachment.kind !== 'folder' && attachment.kind !== 'terminal' && !isUploading

  const detail = attachment.detail && attachment.detail !== attachment.label ? attachment.detail : undefined
  const shownLabel = attachmentDisplayLabel(attachment.label, portal)
  const shownDetail = attachmentDisplayDetail(detail, portal, hasUploadError)
  const lightbox = useAttachmentImageLightbox(attachment.kind === 'image' ? attachment : undefined)

  async function openAttachment() {
    if (!canPreview) {
      return
    }

    if (attachment.kind === 'image') {
      await lightbox.open()

      return
    }

    const rawTarget =
      attachment.path ||
      attachment.detail ||
      attachment.refText?.replace(/^@(file|image|url):/, '') ||
      attachment.label ||
      ''

    const target = rawTarget.replace(/^`|`$/g, '')

    if (!target) {
      return
    }

    try {
      const preview = await normalizeOrLocalPreviewTarget(target, cwd || undefined)

      if (!preview) {
        throw new Error(c.couldNotPreview(attachment.label))
      }

      openPreview(preview)
    } catch (error) {
      notifyError(error, c.previewUnavailable)
    }
  }

  return (
    <>
      <Tip label={attachment.path || attachment.detail || attachment.label}>
        <div className="group/attachment relative min-w-0 shrink-0" data-appshot-id={attachment.appshot?.id}>
          <button
            aria-busy={isUploading || undefined}
            aria-label={canPreview ? c.previewLabel(attachment.label) : attachment.label}
            className={pillButtonClass(hasUploadError)}
            data-kind={attachment.kind}
            data-slot="composer-attachment"
            data-upload-error={hasUploadError ? '' : undefined}
            disabled={!canPreview}
            onClick={() => void openAttachment()}
            type="button"
          >
            <PillThumb
              alt={attachment.label}
              icon={KIND_ICONS[attachment.kind]}
              image={attachment.kind === 'image' ? attachment.thumbnailUrl || attachment.previewUrl : undefined}
              uploadState={attachment.uploadState}
            />
            <span className="min-w-0">
              <span className={PILL_LABEL_CLASS}>{shownLabel}</span>
              {shownDetail && (
                <span
                  className={cn(PILL_DETAIL_CLASS, hasUploadError ? 'text-destructive/80' : 'text-muted-foreground/65')}
                >
                  {shownDetail}
                </span>
              )}
            </span>
          </button>
          {onRemove && (
            <PillRemoveButton label={c.removeAttachment(attachment.label)} onClick={() => onRemove(attachment.id)} />
          )}
        </div>
      </Tip>
      {lightbox.lightbox}
    </>
  )
}
