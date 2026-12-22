import { LARGE_PASTE_TITLE_PREVIEW_CHARS, pasteSizeLabel } from '@/app/chat/composer/large-paste'
import { formatRefValue } from '@/components/assistant-ui/directive-text'
import {
  appshotIncludedParts,
  type AppshotTextPart,
  type ComposerAppshot,
  formatAppshotWithout,
  hasAppshotParts
} from '@/lib/appshot'
import { contextPath } from '@/lib/chat-runtime'
import type { ComposerAttachment, ComposerAttachmentScope } from '@/store/composer'

type TextTag = Extract<ComposerAppshot, { part: 'text' }>

export interface AppshotPartRemoval {
  scope: Pick<ComposerAttachmentScope, '$attachments' | 'update'>
  /** The composer's remove: drops a chip and, for an appshot's text, its file. */
  onRemove: (id: string) => void
  /** Turns a saved path into the chip's detail, as attaching did. */
  cwd: string
  /** A rewrite that failed: the part is back and the person is told. */
  onError: (error: unknown) => void
}

const findPart = (attachments: readonly ComposerAttachment[], id: string, part: 'image' | 'text') =>
  attachments.find(attachment => attachment?.appshot?.id === id && attachment.appshot.part === part)

const textTag = (attachment: ComposerAttachment | undefined): TextTag | undefined =>
  attachment?.appshot?.part === 'text' ? attachment.appshot : undefined

const deleteFile = (path: string | undefined) => {
  if (path) {
    void window.hermesDesktop?.deletePastedText?.(path).catch(() => undefined)
  }
}

// One rewrite at a time per appshot: each runs against the newest removals, so quick
// successive removals end in a file without all of them.
const rewrites = new Map<string, Promise<void>>()

/**
 * Whether a removal is still rewriting one of these appshots' text files. Until it settles the
 * attachment still points at the old file, which has the removed part, so nothing may send it.
 */
export const appshotRewritePending = (attachments: readonly ComposerAttachment[]) =>
  attachments.some(attachment => attachment?.appshot?.part === 'text' && rewrites.has(attachment.appshot.id))

// The last rewrite settled: the text attachment is sendable again, pointing at whichever file it ended on.
function settleRewrite(scope: AppshotPartRemoval['scope'], appshotId: string) {
  const latest = findPart(scope.$attachments.get(), appshotId, 'text')

  if (latest?.uploadState === 'uploading') {
    scope.update({ ...latest, uploadState: undefined })
  }
}

/**
 * Remove one part of an appshot's window read. The chip shows the removal at once and the
 * text attachment waits as uploading (see `appshotRewritePending`); the text file is rewritten
 * without it, named after the same capture (and its app, unless that was removed), the chip
 * pointed at the new file and the old one deleted when this composer owns it. Removing the last
 * of text, URL and title removes the text attachment (and its file); the screenshot stays, still
 * named after its app.
 */
export function removeAppshotTextPart(appshotId: string, part: AppshotTextPart, options: AppshotPartRemoval) {
  const { scope, onRemove } = options
  const attachments = scope.$attachments.get()
  const text = findPart(attachments, appshotId, 'text')
  const tag = textTag(text)

  if (!text || !tag || tag.removed.includes(part)) {
    return Promise.resolve()
  }

  const removed = [...tag.removed, part]

  if (!hasAppshotParts(appshotIncludedParts(tag.read, removed))) {
    const image = findPart(attachments, appshotId, 'image')

    if (image?.appshot?.part === 'image') {
      scope.update({ ...image, appshot: { ...image.appshot, app: tag.read.context.app } })
    }

    onRemove(text.id)

    return Promise.resolve()
  }

  scope.update({ ...text, appshot: { ...tag, removed }, uploadState: 'uploading' })

  const next = (rewrites.get(appshotId) ?? Promise.resolve())
    .then(() => rewriteAppshotText(appshotId, part, options))
    .finally(() => {
      if (rewrites.get(appshotId) === next) {
        rewrites.delete(appshotId)
        settleRewrite(scope, appshotId)
      }
    })

  rewrites.set(appshotId, next)

  return next
}

async function rewriteAppshotText(appshotId: string, part: AppshotTextPart, { scope, cwd, onError }: AppshotPartRemoval) {
  const current = findPart(scope.$attachments.get(), appshotId, 'text')
  const tag = textTag(current)
  const save = window.hermesDesktop?.savePastedText

  if (!current || !tag || !save) {
    return
  }

  const content = formatAppshotWithout(tag.read, tag.removed)
  let savedPath: string

  try {
    savedPath = await save(content, appshotIncludedParts(tag.read, tag.removed).app, appshotId, tag.stamp)
  } catch (error) {
    const latest = findPart(scope.$attachments.get(), appshotId, 'text')
    const latestTag = textTag(latest)

    if (latest && latestTag) {
      scope.update({ ...latest, appshot: { ...latestTag, removed: latestTag.removed.filter(item => item !== part) } })
    }

    onError(error)

    return
  }

  const latest = findPart(scope.$attachments.get(), appshotId, 'text')
  const latestTag = textTag(latest)

  // Removed (or rewritten elsewhere) while saving: nothing points at the new file.
  if (!latest || !latestTag || latest.path !== current.path) {
    deleteFile(savedPath)

    return
  }

  // The new file is this composer's own, whoever held the old one. A staged copy of the old
  // file (`attachedSessionId`) is not the new file: submit stages the new one.
  scope.update({
    ...latest,
    appshot: { ...latestTag, owned: true },
    attachedSessionId: undefined,
    detail: contextPath(savedPath, cwd),
    label: `${latest.label.replace(/ \([^()]*\)$/, '')} (${pasteSizeLabel(content)})`,
    path: savedPath,
    refText: `@file:${formatRefValue(savedPath, 'file')}`,
    titlePreview: content.slice(0, LARGE_PASTE_TITLE_PREVIEW_CHARS)
  })

  // A queued or sent message may still send or show the old file.
  if (latestTag.owned) {
    deleteFile(current.path)
  }
}
