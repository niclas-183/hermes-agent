'use client'

import type { Unstable_DirectiveSegment } from '@assistant-ui/core'
import type { TextMessagePartComponent, TextMessagePartProps } from '@assistant-ui/react'
import { useStore } from '@nanostores/react'
import type { FC } from 'react'
import { Fragment, useMemo, useState } from 'react'

import { useSessionView } from '@/app/chat/session-view'
import { MediaPlaybackAttachment, OpenMediaFailedNote, useOpenMediaFile } from '@/components/chat/media-attachment'
import { ZoomableImage } from '@/components/chat/zoomable-image'
import { useSessionFile } from '@/hooks/use-session-file'
import { type DesktopFsSessionScope, readDesktopFileDataUrl } from '@/lib/desktop-fs'
import { extractEmbeddedImages } from '@/lib/embedded-images'
import { downscaleDataUrlForPreview, FALLBACK_PLACEHOLDER } from '@/lib/image-resize'
import { filePathFromMediaPath, isBlockedRemoteFileMediaPath, mediaKind, mediaName } from '@/lib/media'

import { DirectiveChip, hermesDirectiveFormatter, SessionRefChip, SlashChip } from './directive-text'
import { unwrapReferenceValue } from './reference-kinds'

/*
 * The sent-message renderer for directive text. It lives apart from the
 * directive formatter because it reads the session view (cwd, session id) to
 * open and play attachments, and `lib/` imports the formatter: keeping the two
 * in one module made the session stores import themselves.
 */

function safeEmbeddedImages(text: string) {
  try {
    return extractEmbeddedImages(text)
  } catch {
    return { cleanedText: text, images: [] as string[] }
  }
}

function safeDirectiveSegments(text: string): Unstable_DirectiveSegment[] {
  try {
    return [...hermesDirectiveFormatter.parse(text)]
  } catch {
    return [{ kind: 'text', text }]
  }
}

type MentionSegment = Extract<Unstable_DirectiveSegment, { kind: 'mention' }>

/** How a sent reference shows in the transcript. An attached picture, clip or
 *  recording is the thing itself, whichever ref kind carried it: the composer
 *  sends a picked image as `@image:`, but a file-picker image, a video or an
 *  audio clip arrives as `@file:`, and a chip naming it was a dead end. */
function mentionDisplay({ id, type }: { id: string; type: string }): 'chip' | 'image' | 'playback' {
  if (type === 'image') {
    return 'image'
  }

  // UNC / remote-host paths are never auto-read on render (silent SMB auth); they stay a chip.
  if (type !== 'file' || isBlockedRemoteFileMediaPath(id)) {
    return 'chip'
  }

  const kind = mediaKind(id)

  return kind === 'image' ? 'image' : kind === 'audio' || kind === 'video' ? 'playback' : 'chip'
}

/** Whether an attachment ref renders as a picture or player rather than a chip. A file-only turn
 *  puts its chips inside the bubble's edit button, so media refs keep the row under it instead. */
export function isMediaAttachmentRef(ref: string): boolean {
  const match = /^@(file|image):(.+)$/.exec(ref.trim())

  return Boolean(match) && mentionDisplay({ id: unwrapReferenceValue(match![2]), type: match![1] }) !== 'chip'
}

const ABSOLUTE_PATH_RE = /^(?:[a-z][a-z\d+.-]*:|\/|~|[a-z]:[\\/]|\\\\)/i

/** `file.attach` refs are workspace-relative when the file sits inside the
 *  session's cwd; resolve them there before reading or opening them. */
export function useSessionFilePath(path: string): string {
  const cwd = useStore(useSessionView().$cwd)

  if (!path || ABSOLUTE_PATH_RE.test(path) || !cwd) {
    return path
  }

  return `${cwd.replace(/[\\/]+$/, '')}/${path.replace(/^\.\//, '')}`
}

/**
 * Renders text containing Hermes directives (`@file:...`, `@image:...`) as
 * inline chips. Embedded MEDIA images render below as a thumbnail row.
 */
export function DirectiveContent({ text }: { text: string }) {
  const { cleanedText, images } = useMemo(() => safeEmbeddedImages(text ?? ''), [text])
  const segments = useMemo(() => safeDirectiveSegments(cleanedText), [cleanedText])

  // Media refs render as a block-level row (like embedded base64 images
  // below), not inline mid-text — otherwise a large thumbnail or player gets
  // wedged between words and breaks the text's line flow.
  const mediaSegments = useMemo(
    () =>
      segments.filter(
        (segment): segment is MentionSegment => segment.kind === 'mention' && mentionDisplay(segment) !== 'chip'
      ),
    [segments]
  )

  return (
    <span className="whitespace-pre-line" data-slot="aui_directive-text">
      {segments.map((segment, index) =>
        segment.kind === 'text' ? (
          <Fragment key={`t-${index}`}>{segment.text}</Fragment>
        ) : mentionDisplay(segment) !== 'chip' ? null : segment.type === 'session' ? (
          <SessionRefChip key={`m-${index}-${segment.id}`} label={segment.label} value={segment.id} />
        ) : segment.type === 'skill' ? (
          <SlashChip key={`m-${index}-${segment.id}`} kind="skill" label={segment.label} value={segment.id} />
        ) : segment.type === 'file' ? (
          <FileRefChip id={segment.id} key={`m-${index}-${segment.id}`} label={segment.label} />
        ) : (
          <DirectiveChip id={segment.id} key={`m-${index}-${segment.id}`} label={segment.label} type={segment.type} />
        )
      )}
      {(mediaSegments.length > 0 || images.length > 0) && (
        <span className="mt-2 flex flex-wrap gap-2" data-slot="aui_embedded-images">
          {mediaSegments.map((segment, index) =>
            mentionDisplay(segment) === 'image' ? (
              <DirectiveImage id={segment.id} key={`img-ref-${index}-${segment.id}`} label={segment.label} />
            ) : (
              <DirectivePlayback id={segment.id} key={`media-ref-${index}-${segment.id}`} />
            )
          )}
          {images.map((src, index) => (
            <ZoomableImage
              alt=""
              className="max-h-48 max-w-full rounded-lg border border-(--ui-stroke-tertiary) object-contain"
              draggable={false}
              key={`img-${index}`}
              slot="aui_embedded-image"
              src={src}
            />
          ))}
        </span>
      )}
    </span>
  )
}

const DirectivePlayback: FC<{ id: string }> = ({ id }) => <MediaPlaybackAttachment path={useSessionFilePath(id)} />

/** A sent file reference: clicking it opens the file (the system handler
 *  locally, a download from a remote gateway), like a MEDIA file link. */
const FileRefChip: FC<{ id: string; label: string; type?: string }> = ({ id, label, type = 'file' }) => {
  const path = useSessionFilePath(id)
  const { open, openFailed } = useOpenMediaFile(path)

  return (
    <>
      <DirectiveChip id={id} label={label} nested onClick={open} type={type} />
      {openFailed && <OpenMediaFailedNote name={label} />}
    </>
  )
}

/** assistant-ui adapter: same renderer, exposed as a TextMessagePartComponent. */
export const DirectiveText: TextMessagePartComponent = ({ text }: TextMessagePartProps) => (
  <DirectiveContent text={text ?? ''} />
)

interface PictureSources {
  src: string
  zoomSrc: string
}

/** Full resolution powers the click-to-zoom lightbox and Save; the inline <img> gets a bounded thumbnail so
 *  a turn full of screenshots does not hand Chromium multi-MB paint sources. */
async function readPicture(
  path: string,
  scope: DesktopFsSessionScope,
  isWanted: () => boolean
): Promise<PictureSources> {
  const url = await readDesktopFileDataUrl(filePathFromMediaPath(path), scope, { automatic: true })

  if (!url) {
    throw new Error('The picture came back empty')
  }

  // Decodes queue one at a time: a picture scrolled past must not hold up the ones on screen.
  const thumbnail = isWanted() ? await downscaleDataUrlForPreview(url) : null

  return { src: thumbnail && thumbnail !== FALLBACK_PLACEHOLDER ? thumbnail : url, zoomSrc: url }
}

/** An image ref's two sources: `src`, the bounded thumbnail painted inline, and
 *  `zoomSrc`, the full resolution the lightbox and download use. Keeping inline
 *  bounded is what lets the in-flight bubble render an `@image:<path>` ref without
 *  the multi-image paint freeze the 512px cap exists to prevent (#93204). `failed`
 *  while there is no picture to show for it (moved, pruned, out of reach, or a network
 *  share not read unasked); `gone` when its owner said there is no such file. */
export function useDirectiveImageSource(refId: string): {
  failed: boolean
  gone: boolean
  id: string
  src: string | null
  zoomSrc: string | null
} {
  const id = useSessionFilePath(refId)
  // `blob:` joins the direct-URL set: the object URL is already renderer-local
  // (the whole point of the OS-drop preview path), so painting it is free of
  // the IPC read the path branch would issue.
  const isUrl = /^(?:https?|data|blob):/i.test(id)
  // The picture of a message just sent: it stays until the gateway's own path for it has loaded.
  const [sentUrl] = useState(isUrl ? id : null)
  const { deferred, failure, value } = useSessionFile(isUrl ? '' : id, readPicture)
  const url = isUrl ? id : sentUrl

  return {
    failed: deferred || failure !== undefined,
    gone: failure === 'gone',
    id,
    src: value?.src ?? url,
    zoomSrc: value?.zoomSrc ?? url
  }
}

/** Image refs render as a thumbnail rather than a chip — matches how persisted
 * messages render after the backend embeds the data URL, so the UX is stable
 * across initial send and refresh. */
const DirectiveImage: FC<{ id: string; label: string }> = ({ id: refId, label }) => {
  const { failed, id, src, zoomSrc } = useDirectiveImageSource(refId)

  if (failed) {
    // The thumbnail's stand-in: an image ref's path is usually a gateway cache path, so name the file.
    return <FileRefChip id={id} label={mediaName(id)} type="image" />
  }

  if (!src) {
    return (
      <span
        aria-hidden
        className="inline-block size-12 shrink-0 animate-pulse rounded-md bg-[color-mix(in_srgb,currentColor_8%,transparent)]"
      />
    )
  }

  return (
    <ZoomableImage
      alt={label}
      className="max-h-48 max-w-full rounded-lg border border-(--ui-stroke-tertiary) object-contain"
      draggable={false}
      slot="aui_directive-image"
      src={src}
      zoomSrc={zoomSrc ?? undefined}
    />
  )
}
