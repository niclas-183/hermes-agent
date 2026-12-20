// @vitest-environment jsdom
import { useStore } from '@nanostores/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n/context'
import type { AppshotText } from '@/lib/appshot-context'
import { parseAppshotText } from '@/lib/appshot-context'
import { type ComposerAttachment, createComposerAttachmentScope } from '@/store/composer'

import { AppshotRefChip } from './appshot-chip'
import { AttachmentList } from './attachments'
import { type FocusDetail, onComposerFocusRequest } from './focus'
import { ComposerScopeProvider, MAIN_COMPOSER_SCOPE } from './scope'

const ID = '0a1b2c3d'
const THUMB = 'data:image/png;base64,dGh1bWI='
const OLD_PATH = `/home/me/.hermes/composer-pastes/helium_appshot_${ID}_1.txt`
const NEW_PATH = `/home/me/.hermes/composer-pastes/helium_appshot_${ID}_2.txt`

const read: AppshotText = {
  context: { app: 'Helium', process: 'helium.exe', title: 'YouTube - Helium', url: 'www.youtube.com/watch?v=abc' },
  text: 'x'.repeat(12_400),
  truncated: false
}

const image: ComposerAttachment = {
  appshot: { id: ID, part: 'image' },
  id: `image:/tmp/appshot_${ID}_abcdef.png`,
  kind: 'image',
  label: `appshot_${ID}_abcdef.png`,
  path: `/tmp/appshot_${ID}_abcdef.png`,
  thumbnailUrl: THUMB
}

const text: ComposerAttachment = {
  // A fresh capture: this composer wrote the file.
  appshot: { id: ID, part: 'text', read, removed: [], owned: true },
  id: `file:${OLD_PATH}`,
  kind: 'file',
  label: 'Helium window text (12.1 KB)',
  path: OLD_PATH,
  refText: `@file:${OLD_PATH}`
}

const notes: ComposerAttachment = { id: 'file:notes.md', kind: 'file', label: 'notes.md', path: 'notes.md' }

function wrap(ui: ReactNode, attachments = createComposerAttachmentScope()) {
  return (
    <I18nProvider configClient={{ getConfig: async () => ({}), saveConfig: async () => ({ ok: true }) }}>
      <ComposerScopeProvider value={{ ...MAIN_COMPOSER_SCOPE, attachments }}>{ui}</ComposerScopeProvider>
    </I18nProvider>
  )
}

/** The composer's list over a live scope, removing through `onRemove` the way the composer does. */
async function renderComposer(initial: ComposerAttachment[]) {
  const scope = createComposerAttachmentScope()
  initial.forEach(attachment => scope.add(attachment))
  const onRemove = vi.fn((id: string) => void scope.remove(id))

  const List = () => <AttachmentList attachments={useStore(scope.$attachments)} onRemove={onRemove} portal />

  const view = await act(async () => render(wrap(<List />, scope)))

  return { onRemove, scope, view }
}

const chip = () => screen.getByRole('button', { name: /^Appshot from Helium/ })

async function openDetail() {
  await act(async () => {
    fireEvent.click(chip())
  })

  return screen.findByRole('dialog', { name: 'Appshot from Helium' })
}

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'hermesDesktop')
  vi.restoreAllMocks()
})

describe('composer appshot chip', () => {
  it('shows a screenshot and its window text as one chip, and other attachments as their own', async () => {
    const { container } = (await renderComposer([notes, image, text])).view

    expect(container.querySelectorAll('[data-slot="composer-attachment"]')).toHaveLength(2)
    expect(container.querySelector(`[data-appshot-id="${ID}"]`)).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Preview notes.md' })).toBeDefined()
    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text, URL, and window title')
    expect(chip().textContent).toContain('Helium · youtube.com')
    expect(within(chip()).getByText('Text')).toBeDefined()
    expect(within(chip()).getByText('URL')).toBeDefined()
    expect(screen.queryByText(/window text \(/)).toBeNull()
  })

  it('stays an ordinary image chip until its window text arrives', async () => {
    await renderComposer([image])

    expect(screen.queryByRole('button', { name: /^Appshot/ })).toBeNull()
    expect(screen.getByRole('button', { name: /^Preview appshot_0a1b2c3d_abcdef\.png/ })).toBeDefined()
  })

  it('opens its detail from the keyboard: a labelled dialog listing each part with its size', async () => {
    await renderComposer([image, text])
    chip().focus()

    // A button: Enter and Space activate it natively; the click is what they dispatch.
    expect(chip().tagName).toBe('BUTTON')
    expect(chip().getAttribute('aria-haspopup')).toBe('dialog')
    const dialog = await openDetail()

    expect(chip().getAttribute('aria-expanded')).toBe('true')
    const rows = within(dialog)
      .getAllByRole('listitem')
      .map(row => row.textContent)
    expect(rows).toEqual([
      'Screenshot',
      'Window text · 12,400 characters',
      'URL · www.youtube.com/watch?v=abc',
      'Window title · YouTube - Helium'
    ])

    const toggle = within(dialog).getByRole('button', { name: 'Window text' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(within(dialog).getByRole('region', { name: 'Window text' }).textContent).toBe(read.text)
    expect(within(dialog).queryByText(/hidden/)).toBeNull()

    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(chip().ownerDocument.activeElement).toBe(chip())
  })

  it('removes the whole appshot, screenshot and text, from its X or the screenshot row', async () => {
    const first = await renderComposer([image, text, notes])
    fireEvent.click(screen.getByRole('button', { name: 'Remove Helium appshot' }))

    expect(first.onRemove.mock.calls.map(([id]) => id)).toEqual([image.id, text.id])
    expect(first.scope.$attachments.get()).toEqual([notes])
    cleanup()

    const second = await renderComposer([image, text])
    const dialog = await openDetail()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Helium appshot' }))

    expect(second.onRemove.mock.calls.map(([id]) => id)).toEqual([image.id, text.id])
  })

  it('removes one part by rewriting the text file under the same appshot id and deleting the old one', async () => {
    const savePastedText = vi.fn(async (_text: string, _name?: string, _id?: string) => NEW_PATH)
    const deletePastedText = vi.fn(async (_path: string) => true)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { deletePastedText, savePastedText } })
    const { scope } = await renderComposer([image, text])
    const dialog = await openDetail()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove URL' }))
    })

    await waitFor(() => expect(deletePastedText).toHaveBeenCalledOnce())
    const [content, app, id] = savePastedText.mock.calls[0]!
    expect([app, id]).toEqual(['Helium', ID])
    expect(parseAppshotText(content)).toEqual({ ...read, context: { app: 'Helium', process: 'helium.exe', title: 'YouTube - Helium' } })
    expect(deletePastedText).toHaveBeenCalledWith(OLD_PATH)

    const swapped = scope.$attachments.get().find(attachment => attachment.appshot?.part === 'text')!
    expect(swapped).toMatchObject({ path: NEW_PATH, refText: `@file:${NEW_PATH}` })
    expect(swapped.appshot).toMatchObject({ removed: ['url'] })
    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text and window title')
    expect(chip().textContent).toContain('Helium · YouTube - Helium')
  })

  it('says how many secrets main hid, counting only the parts still included', async () => {
    const savePastedText = vi.fn(async (_text: string, _name?: string, _id?: string) => NEW_PATH)
    const deletePastedText = vi.fn(async (_path: string) => true)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { deletePastedText, savePastedText } })
    const redacted: AppshotText = {
      context: { ...read.context, url: 'example.com/r?token=«redacted:query:token»' },
      text: 'key «redacted:api-key» and «redacted:jwt»',
      truncated: false,
      redactions: 3
    }
    await renderComposer([image, { ...text, appshot: { id: ID, part: 'text', read: redacted, removed: [], owned: true } }])
    const dialog = await openDetail()

    expect(within(dialog).getByText('3 secrets hidden')).toBeDefined()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove URL' }))
    })

    await waitFor(() => expect(within(dialog).getByText('2 secrets hidden')).toBeDefined())
    expect(parseAppshotText(savePastedText.mock.calls[0]![0])?.redactions).toBe(2)
  })

  it('drops the text attachment and its file once text, URL and title are all gone, keeping the app on the chip', async () => {
    const savePastedText = vi.fn(async (_text: string, _name?: string, _id?: string) => NEW_PATH)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { savePastedText } })
    const onlyTitle: ComposerAttachment = {
      ...text,
      appshot: { id: ID, part: 'text', read: { ...read, text: '', context: { ...read.context, url: undefined } }, removed: [] }
    }
    const { onRemove, scope } = await renderComposer([image, onlyTitle])
    const dialog = await openDetail()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove window title' }))
    })

    expect(onRemove).toHaveBeenCalledExactlyOnceWith(onlyTitle.id)
    expect(savePastedText).not.toHaveBeenCalled()
    expect(scope.$attachments.get()).toEqual([{ ...image, appshot: { id: ID, part: 'image', app: 'Helium' } }])
    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium')
  })

  it('puts a part back and says so when its rewrite fails', async () => {
    const savePastedText = vi.fn(async () => {
      throw new Error('disk full')
    })
    const deletePastedText = vi.fn(async (_path: string) => true)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { deletePastedText, savePastedText } })
    const { scope } = await renderComposer([image, text])
    const dialog = await openDetail()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove window text' }))
    })

    await waitFor(() =>
      expect(scope.$attachments.get().find(attachment => attachment.appshot?.part === 'text')?.appshot).toMatchObject({
        removed: []
      })
    )
    expect(scope.$attachments.get().find(attachment => attachment.appshot?.part === 'text')?.path).toBe(OLD_PATH)
    expect(deletePastedText).not.toHaveBeenCalled()
  })
})

describe('composer appshot chip upload state', () => {
  type UploadState = ComposerAttachment['uploadState']

  // The pill's busy flag, error flag and the spinner or alert over its thumbnail.
  const uploadStateShown = (pill: HTMLElement) => ({
    busy: pill.getAttribute('aria-busy'),
    error: pill.hasAttribute('data-upload-error'),
    overlay: pill.querySelector('span')!.querySelector(':scope > span')?.outerHTML ?? null
  })

  // What an ordinary image chip shows for a state: the contract the appshot chip follows.
  async function imageChipShows(uploadState: UploadState) {
    const { view } = await renderComposer([{ ...image, appshot: undefined, uploadState }])
    const shown = uploadStateShown(view.container.querySelector<HTMLElement>('[data-slot="composer-attachment"]')!)
    cleanup()

    return shown
  }

  async function appshotChipShows(imageState: UploadState, textState: UploadState) {
    await renderComposer([{ ...image, uploadState: imageState }, { ...text, uploadState: textState }])
    const shown = uploadStateShown(chip())
    cleanup()

    return shown
  }

  it.each<[UploadState, UploadState, UploadState]>([
    [undefined, undefined, undefined],
    ['uploading', undefined, 'uploading'],
    [undefined, 'uploading', 'uploading'],
    [undefined, 'error', 'error'],
    ['error', 'uploading', 'error'],
    ['uploading', 'error', 'error']
  ])('image %s and text %s show as an image chip shows %s', async (imageState, textState, worst) => {
    const expected = await imageChipShows(worst)
    expect(expected.overlay === null).toBe(worst === undefined)

    expect(await appshotChipShows(imageState, textState)).toEqual(expected)
  })

  it('shows its text as uploading while a removal rewrites the file', async () => {
    let finish!: (path: string) => void
    const savePastedText = vi.fn(() => new Promise<string>(resolve => (finish = resolve)))
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { deletePastedText: vi.fn(async () => true), savePastedText } })
    await renderComposer([image, text])
    const dialog = await openDetail()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove URL' }))
    })
    expect(chip().getAttribute('aria-busy')).toBe('true')

    await act(async () => finish(NEW_PATH))
    await waitFor(() => expect(chip().hasAttribute('aria-busy')).toBe(false))
  })
})

describe('composer appshot chip focus after a removal', () => {
  it('keeps focus in the detail when a part row goes', async () => {
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { deletePastedText: vi.fn(async () => true), savePastedText: vi.fn(async () => NEW_PATH) }
    })
    await renderComposer([image, text])
    const dialog = await openDetail()
    const remove = within(dialog).getByRole('button', { name: 'Remove URL' })
    remove.focus()

    await act(async () => {
      fireEvent.click(remove)
    })

    expect(within(dialog).queryByRole('button', { name: 'Remove URL' })).toBeNull()
    expect(dialog.ownerDocument.activeElement).toBe(dialog)
  })

  it('sends focus to the composer input when the whole appshot goes, from its detail or its X', async () => {
    const requests: FocusDetail[] = []
    const off = onComposerFocusRequest(detail => requests.push(detail))

    try {
      await renderComposer([image, text])
      const dialog = await openDetail()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Helium appshot' }))

      await waitFor(() => expect(requests.map(request => request.target)).toEqual([MAIN_COMPOSER_SCOPE.target]))
      expect(screen.queryByRole('dialog')).toBeNull()
      cleanup()

      await renderComposer([image, text])
      fireEvent.click(screen.getByRole('button', { name: 'Remove Helium appshot' }))

      await waitFor(() => expect(requests).toHaveLength(2))
      expect(requests[1]!.target).toBe(MAIN_COMPOSER_SCOPE.target)
    } finally {
      off()
    }
  })
})

describe('sent appshot chip', () => {
  const group = {
    id: ID,
    imageRef: `@image:/tmp/appshot_${ID}_abcdef.png`,
    imageSource: `/tmp/appshot_${ID}_abcdef.png`,
    slug: 'helium',
    textPath: OLD_PATH,
    textRef: `@file:${OLD_PATH}`
  }

  it('names the app from the file until the text is read, then shows the read, without remove controls', async () => {
    let answer!: (value: { path: string; text: string }) => void
    const readFileText = vi.fn(() => new Promise(resolve => (answer = resolve)))
    const readFileDataUrl = vi.fn(async () => THUMB)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { readFileDataUrl, readFileText } })

    await act(async () => {
      render(wrap(<AppshotRefChip group={group} />))
    })

    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium')
    expect(readFileText).toHaveBeenCalledWith(OLD_PATH)

    const { formatAppshotText } = await import('@/lib/appshot-context')
    await act(async () => answer({ path: OLD_PATH, text: formatAppshotText(read) }))

    await waitFor(() =>
      expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text, URL, and window title')
    )
    const dialog = await openDetail()
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(4)
    expect(within(dialog).queryByRole('button', { name: /^Remove/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
  })

  it('reads the redaction count back from the sent file', async () => {
    const { formatAppshotText } = await import('@/lib/appshot-context')
    const readFileText = vi.fn(async () => ({ path: NEW_PATH, text: formatAppshotText({ ...read, redactions: 1 }) }))
    const readFileDataUrl = vi.fn(async () => THUMB)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { readFileDataUrl, readFileText } })

    await act(async () => {
      render(wrap(<AppshotRefChip group={{ ...group, textPath: NEW_PATH, textRef: `@file:${NEW_PATH}` }} />))
    })

    await waitFor(() => expect(chip().getAttribute('aria-label')).toContain('includes'))
    expect(within(await openDetail()).getByText('1 secret hidden')).toBeDefined()
  })
})
