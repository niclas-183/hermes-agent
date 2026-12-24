/**
 * One appshot = a window screenshot plus, optionally, that window's text read
 * (`appshot-context.ts`). Transport keeps them two attachments (the image, and
 * the text as an `@file:` ref); this module is what lets the UI show them as
 * one chip:
 *
 * - an id (8 lower-case hex chars) and a local-time stamp per capture gesture;
 * - file names that carry both, so a sent message can be grouped again from its
 *   refs alone: `appshot_<stamp>_<id>_<hex6>.png` (main appends the hex to the
 *   name the renderer passes; never the app) and
 *   `appshot_[<app-slug>_]<stamp>_<id>[-<n>].txt` (`electron/composer-paste.ts`).
 *   A text uploaded as bytes keeps its name, `-<n>` added when it is taken; the
 *   HTTP image upload of a server-owned (canonical) queue, local or remote, puts
 *   `dashboard_<date>_<time>_<hex8>_` before the picture's. The legacy
 *   `image.attach_bytes` stores `upload_<random>` instead: that name is lost, so
 *   such a picture is paired only when no other could be meant;
 * - grouping a composer's attachments (by their in-memory tag) and a sent
 *   message's refs (by those names); a sent text without its picture is still an
 *   appshot, any other unmatched file stays its own chip;
 * - the chip label and the list of parts a read still includes.
 */
import { unwrapReferenceValue } from '@/components/assistant-ui/reference-kinds'
import type { ComposerAttachment } from '@/store/composer'

import { countRedactionSentinels } from '../../electron/redact-secrets'

import { type AppshotText, formatAppshotText } from './appshot-context'

/** A part of the window read the person can remove. Removing the app takes it out of the file only: the chip still names it. */
export type AppshotTextPart = 'app' | 'text' | 'title' | 'url' | 'links'

/** The in-memory tag on an appshot's composer attachments. */
export type ComposerAppshot =
  | {
      id: string
      part: 'image'
      /**
       * The app the chip names until the text says it, or when that says nothing: from main's capture
       * (Windows). A label only: never part of what the model reads.
       */
      app?: string
      /** Why it came without its window text, as the person was told: kept for whoever missed the notice. */
      textMissing?: string
    }
  | {
      id: string
      /** When it was captured (`appshotStamp`), as its files are named: a rewrite keeps it. */
      stamp: string
      part: 'text'
      /** The read as captured; `removed` says what the saved file leaves out. */
      read: AppshotText
      removed: readonly AppshotTextPart[]
      /**
       * This composer wrote the file and nothing else holds it, so removing the chip deletes it.
       * Never set on a copy that was queued, sent or loaded back into a composer: that file may
       * still be a queued message's or a sent message's.
       */
      owned?: true
    }

const APPSHOT_ID_RE = /^[0-9a-f]{8}$/
// A gateway prefix or `-<n>` per upload: a picture re-sent from history (Retry, an edit) carries
// the gateway's name and gets another prefix, a text re-sent under a taken name another `-<n>`.
const IMAGE_NAME_RE =
  /^(?:dashboard_\d{8}_\d{6}_[0-9a-f]{8}_)*appshot_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_([0-9a-f]{8})_[0-9a-f]{6}(?:-\d+)*\.png$/
const TEXT_NAME_RE = /^appshot_(?:([a-z0-9-]+)_)?\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_([0-9a-f]{8})(?:-\d+)*\.txt$/

// The whole name the legacy `image.attach_bytes` gives a picture (tui_gateway/prompt_attachments.py, `mkstemp`).
const LEGACY_UPLOAD_NAME_RE = /^upload_[a-z0-9_]{8}\.png$/

// The second name a gateway gives every picture it keeps, `river-apple-stone.png`: three to eight words
// (gateway/session_ingress_media.py, `_short_names`). It says nothing about what the picture is.
const SHORT_MEDIA_PATH_RE = /[\\/]cache[\\/]documents[\\/]files[\\/][a-z]+(?:-[a-z]+){2,7}(?:\.[a-zA-Z0-9]{1,16})?$/

export const isAppshotId = (value: unknown): value is string => typeof value === 'string' && APPSHOT_ID_RE.test(value)

export function newAppshotId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4))

  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

/** A capture's local time as its files are named: `YYYY-MM-DD_HH-mm-ss`. */
export function appshotStamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0')
  const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-')

  return `${day}_${[date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join('-')}`
}

/** The name the renderer hands `saveImageBuffer`; main makes it `appshot_<stamp>_<id>_<hex6>.png`. */
export const appshotImageFileName = ({ id, stamp }: { id: string; stamp: string }) => `appshot_${stamp}_${id}.png`

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path

/** Which appshot a saved file belongs to, read from its name alone. */
export function appshotIdFromPath(path: string): { id: string; part: 'image' | 'text'; slug?: string } | null {
  const name = baseName(path)
  const image = IMAGE_NAME_RE.exec(name)

  if (image) {
    return { id: image[1]!, part: 'image' }
  }

  const text = TEXT_NAME_RE.exec(name)

  return text ? { id: text[2]!, part: 'text', ...(text[1] ? { slug: text[1] } : {}) } : null
}

// ---------------------------------------------------------------------------
// Parts and labels
// ---------------------------------------------------------------------------

/** What a read still includes. */
export interface AppshotIncludedParts {
  app?: string
  text?: string
  title?: string
  url?: string
  links?: AppshotText['links']
}

/**
 * What a read still includes, given what the person removed. Empty values count as absent. With the
 * last of text, links, title and URL removed the app's name goes too: alone it is no reason to say anything.
 */
export function appshotIncludedParts(
  read: AppshotText,
  removed: readonly AppshotTextPart[] = []
): AppshotIncludedParts {
  const keep = (part: AppshotTextPart, value: string | undefined) =>
    !removed.includes(part) && value?.trim() ? value : undefined

  const parts = {
    text: keep('text', read.text),
    ...(!removed.includes('links') && read.links?.length ? { links: read.links } : {}),
    title: keep('title', read.context.title),
    url: keep('url', read.context.url)
  }

  return { ...parts, app: removed.length && !hasAppshotParts(parts) ? undefined : keep('app', read.context.app) }
}

/** Whether a read still says more than the app. */
export const hasAppshotParts = (parts: AppshotIncludedParts) => Boolean(parts.text || parts.title || parts.url || parts.links)

/** Whether the model reads anything beside the picture, be it only the app's name (all a password manager gives). */
export const carriesAppshotRead = (parts: AppshotIncludedParts) => Boolean(parts.app) || hasAppshotParts(parts)

/** Whether an attachment is an appshot's text that holds nothing of the window: it only explains the picture to the agent. */
export const isBareAppshotText = (appshot: ComposerAppshot | undefined) =>
  appshot?.part === 'text' && !carriesAppshotRead(appshotIncludedParts(appshot.read, appshot.removed))

/**
 * How many redacted values the parts a read still includes hold. Main counted them over the
 * whole read; once a part is removed, its sentinels no longer count (never more than main's).
 */
export function appshotRedactions(read: AppshotText, removed: readonly AppshotTextPart[] = []): number {
  const total = read.redactions ?? 0

  if (!total || removed.length === 0) {
    return total
  }

  const { app = '', text = '', title = '', url = '', links = [] } = appshotIncludedParts(read, removed)

  return Math.min(total, countRedactionSentinels([app, title, url, text,
    ...links.flatMap(link => [link.name, link.url])].join('\n')))
}

/** The file content for a read without the removed parts. */
export function formatAppshotWithout(read: AppshotText, removed: readonly AppshotTextPart[]): string {
  const parts = appshotIncludedParts(read, removed)

  return formatAppshotText(
    {
      context: {
        ...(parts.app ? { app: parts.app } : {}),
        title: parts.title ?? '',
        ...(parts.url ? { url: parts.url } : {})
      },
      text: parts.text ?? '',
      infoOnly: read.infoOnly,
      links: parts.links,
      truncated: Boolean(parts.text) && read.truncated,
      redactions: appshotRedactions(read, removed)
    },
    { textRemoved: removed.includes('text') }
  )
}

/** A URL's host without `www.`; the omnibox often drops the scheme, so one is assumed. */
export function appshotUrlHost(url: string): string | undefined {
  const value = url.trim()

  if (!value) {
    return undefined
  }

  let host: string

  try {
    host = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`).hostname
  } catch {
    host = value.split(/[/?#]/, 1)[0] ?? ''
  }

  return host.replace(/^www\./i, '') || undefined
}

/**
 * What a window title says beyond the app's name: windows title themselves "notes.txt - Notepad", or
 * just "Notepad". Only a name set off by a spaced separator goes, at each end: "Notepad++" is no "Notepad".
 */
function titleBeyondApp(title: string, app: string): string | undefined {
  const name = app.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const mark = '[-–—|·•]'
  const suffix = new RegExp(`(?:^|\\s+)${mark}\\s+${name}$`, 'iu')
  const prefix = new RegExp(`^${name}(?:\\s+${mark}(?:\\s+|$)|$)`, 'iu')

  return title.trim().replace(suffix, '').replace(prefix, '') || undefined
}

/** The chip's two label halves: the app, then the URL's host, else what the window title adds to the app. */
export function appshotLabel(app: string, parts?: Partial<Pick<AppshotIncludedParts, 'title' | 'url'>>) {
  return { app, detail: (parts?.url && appshotUrlHost(parts.url)) || titleBeyondApp(parts?.title ?? '', app) }
}

/** An app name for a sent appshot whose text was not read yet: its file-name slug, words capitalised. */
export const appshotAppFromSlug = (slug: string) =>
  slug
    .split('-')
    .filter(Boolean)
    .map(word => word[0]!.toUpperCase() + word.slice(1))
    .join(' ')

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

export type ComposerAttachmentItem =
  | { kind: 'attachment'; attachment: ComposerAttachment }
  | { kind: 'appshot'; id: string; image: ComposerAttachment; text?: ComposerAttachment }

const tagOf = (attachment: ComposerAttachment, part: 'image' | 'text') =>
  attachment.appshot?.part === part ? attachment.appshot : undefined

/**
 * A composer's chips. An appshot is one item, in its image's place, from its first
 * render: with its text part once that arrives, the picture alone until then (or
 * for good). A text part whose image is gone stays its own chip.
 */
export function groupComposerAttachments(attachments: readonly ComposerAttachment[]): ComposerAttachmentItem[] {
  const texts = new Map<string, ComposerAttachment>()

  for (const attachment of attachments) {
    const tag = attachment && tagOf(attachment, 'text')

    if (tag && !texts.has(tag.id)) {
      texts.set(tag.id, attachment)
    }
  }

  const grouped = new Set<ComposerAttachment>()
  const items: ComposerAttachmentItem[] = []

  for (const attachment of attachments) {
    if (!attachment || grouped.has(attachment)) {
      continue
    }

    const tag = tagOf(attachment, 'image')

    if (tag) {
      const text = texts.get(tag.id)
      items.push({ kind: 'appshot', id: tag.id, image: attachment, ...(text ? { text } : {}) })

      if (text) {
        grouped.add(text)
      }

      continue
    }

    items.push({ kind: 'attachment', attachment })
  }

  return items.filter(item => item.kind === 'appshot' || !grouped.has(item.attachment))
}

export interface AppshotRefGroup {
  id: string
  /** Where the screenshot loads from: its path, or the optimistic bubble's object URL. None when the message names no picture. */
  imageSource?: string
  imageRef?: string
  /** No picture is known to be its own, but one beside it may be: a gateway renamed it. */
  pictureUnidentified?: true
  textPath: string
  textRef: string
  /** The app as its file name spells it (`microsoft-word`); none when the file was saved without one. */
  slug?: string
}

const MARKDOWN_IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/
const PATH_REF_RE = /^@(image|file):(.+)$/s

function decodedAlt(alt: string): string {
  try {
    return decodeURIComponent(alt)
  } catch {
    return alt
  }
}

/** A sent ref's file name and where it loads from, for the two shapes an appshot's refs take. */
function refFile(ref: string): { kind: 'file' | 'image'; name: string; source: string } | null {
  const trimmed = ref.trim()
  const markdown = MARKDOWN_IMAGE_RE.exec(trimmed)

  if (markdown) {
    return { kind: 'image', name: decodedAlt(markdown[1]!), source: markdown[2]! }
  }

  const match = PATH_REF_RE.exec(trimmed)

  if (!match) {
    return null
  }

  const path = unwrapReferenceValue(match[2]!)

  return { kind: match[1] as 'file' | 'image', name: baseName(path), source: path }
}

/**
 * A sent message's refs: each appshot's text file becomes one group, with its
 * screenshot when that is there (matched by the id in their names); every other
 * ref, a lone screenshot included, stays as it was, in order.
 */
export function groupAppshotRefs(refs: readonly string[]): { appshots: AppshotRefGroup[]; rest: string[] } {
  const images = new Map<string, { ref: string; source: string }>()
  const texts = new Map<string, { ref: string; path: string; slug?: string }>()
  const renamed: Array<{ ref: string; source: string }> = []
  let hasShortName = false

  for (const ref of refs) {
    const file = refFile(ref)
    const owner = file && appshotIdFromPath(file.name)

    if (file?.kind === 'image' && LEGACY_UPLOAD_NAME_RE.test(file.name)) {
      renamed.push({ ref, source: file.source })
    }

    hasShortName ||= file?.kind === 'image' && SHORT_MEDIA_PATH_RE.test(file.source)

    if (!file || !owner) {
      continue
    }

    if (owner.part === 'image' && file.kind === 'image' && !images.has(owner.id)) {
      images.set(owner.id, { ref, source: file.source })
    } else if (owner.part === 'text' && file.kind === 'file' && !texts.has(owner.id)) {
      texts.set(owner.id, { ref, path: file.source, slug: owner.slug })
    }
  }

  const lone = [...texts.keys()].filter(id => !images.has(id))

  if (lone.length === 1 && renamed.length === 1 && !hasShortName) {
    images.set(lone[0]!, renamed[0]!)
  }

  const appshots: AppshotRefGroup[] = []
  const used = new Set<string>()

  // In the pictures' order, then the texts without one.
  for (const id of new Set([...images.keys(), ...texts.keys()])) {
    const image = images.get(id)
    const text = texts.get(id)

    if (!text) {
      continue
    }

    appshots.push({
      id,
      ...(image && { imageRef: image.ref, imageSource: image.source }),
      ...(!image && (renamed.length > 0 || hasShortName) && { pictureUnidentified: true as const }),
      slug: text.slug,
      textPath: text.path,
      textRef: text.ref
    })
    used.add(text.ref)

    if (image) {
      used.add(image.ref)
    }
  }

  return { appshots, rest: refs.filter(ref => !used.has(ref)) }
}
