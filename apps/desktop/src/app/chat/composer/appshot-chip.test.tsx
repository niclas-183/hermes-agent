// @vitest-environment jsdom
import { useStore } from '@nanostores/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { Profiler, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { setApiRequestConnection, setSessionOwnerResolver } from '@/api/client'
import { PRIMARY_SESSION_VIEW, SessionViewProvider } from '@/app/chat/session-view'
import { SETTINGS_ROUTE } from '@/app/routes'
import { DirectiveContent } from '@/components/assistant-ui/directive-content'
import { I18nProvider } from '@/i18n/context'
import { formatAppshotWithout, groupAppshotRefs } from '@/lib/appshot'
import type { AppshotText } from '@/lib/appshot-context'
import { BARE_APPSHOT, formatAppshotText, parseAppshotText } from '@/lib/appshot-context'
import { toChatMessages } from '@/lib/chat-messages'
import { type ComposerAttachment, createComposerAttachmentScope } from '@/store/composer'
import { setPortalDensity } from '@/store/portal-density'
import { $routeRequest } from '@/store/recovery-requests'
import { $gatewayState, $sessions, setConnection } from '@/store/session'
import { resetTips } from '@/store/tips'

import { AppshotRefChip } from './appshot-chip'
import { fadeInAppshot, holdAppshot } from './appshot-motion'
import { $appshotEntries, $readingAppshots, setAppshotReading } from './appshot-presence'
import { AttachmentList } from './attachments'
import { type FocusDetail, onComposerFocusRequest } from './focus'
import { type ComposerScope, ComposerScopeProvider, MAIN_COMPOSER_SCOPE } from './scope'

const ID = '0a1b2c3d'
const STAMP = '2026-12-22_11-12-28'
const THUMB = 'data:image/png;base64,dGh1bWI='
const OLD_PATH = `/home/me/.hermes/composer-pastes/appshot_helium_${STAMP}_${ID}.txt`
const NEW_PATH = `/home/me/.hermes/composer-pastes/appshot_helium_${STAMP}_${ID}-2.txt`

const read: AppshotText = {
  context: { app: 'Helium', process: 'helium.exe', title: 'YouTube - Helium', url: 'www.youtube.com/watch?v=abc' },
  text: 'x'.repeat(12_400),
  truncated: false
}

const image: ComposerAttachment = {
  appshot: { id: ID, part: 'image' },
  id: `image:/tmp/appshot_${STAMP}_${ID}_abcdef.png`,
  kind: 'image',
  label: `appshot_${STAMP}_${ID}_abcdef.png`,
  path: `/tmp/appshot_${STAMP}_${ID}_abcdef.png`,
  thumbnailUrl: THUMB
}

const text: ComposerAttachment = {
  // A fresh capture: this composer wrote the file.
  appshot: { id: ID, stamp: STAMP, part: 'text', read, removed: [], owned: true },
  id: `file:${OLD_PATH}`,
  kind: 'file',
  label: 'Helium window text (12.1 KB)',
  path: OLD_PATH,
  refText: `@file:${OLD_PATH}`
}

const notes: ComposerAttachment = { id: 'file:notes.md', kind: 'file', label: 'notes.md', path: 'notes.md' }

function wrap(ui: ReactNode, attachments = createComposerAttachmentScope(), locale = 'en') {
  return (
    <I18nProvider
      configClient={{ getConfig: async () => ({ display: { language: locale } }), saveConfig: async () => ({ ok: true }) }}
      initialLocale={locale}
    >
      <ComposerScopeProvider value={{ ...MAIN_COMPOSER_SCOPE, attachments }}>{ui}</ComposerScopeProvider>
    </I18nProvider>
  )
}

/** The composer's list over a live scope, removing through `onRemove` the way the composer does. */
async function renderComposer(initial: ComposerAttachment[], locale = 'en') {
  const scope = createComposerAttachmentScope()
  initial.forEach(attachment => scope.add(attachment))
  const onRemove = vi.fn((id: string) => void scope.remove(id))

  const List = () => <AttachmentList attachments={useStore(scope.$attachments)} onRemove={onRemove} portal />

  const view = await act(async () => render(wrap(<List />, scope, locale)))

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
  setPortalDensity('comfortable')
  resetTips()
  $appshotEntries.set({})
  $readingAppshots.set({})
  setConnection(null)
})

describe('composer appshot chip', () => {
  it('shows a screenshot and its window text as one chip, and other attachments as their own', async () => {
    const { container } = (await renderComposer([notes, image, text])).view

    expect(container.querySelectorAll('[data-slot="composer-attachment"]')).toHaveLength(2)
    expect(container.querySelector(`[data-appshot-id="${ID}"]`)).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Preview notes.md' })).toBeDefined()
    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text, URL, and window title')
    expect(chip().textContent).toContain('Helium · youtube.com')
    expect(chip().textContent).toContain('12,400 characters')
    expect(screen.queryByText(/window text \(/)).toBeNull()
  })

  it('is the appshot chip from the first, before its window text: never a file chip named for the file', async () => {
    const { view } = await renderComposer([pictureOnly])

    expect(chip().textContent).toContain('Screenshot only')
    expect(screen.queryByRole('button', { name: /^Preview/ })).toBeNull()
    cleanup()

    // No app to name (macOS, or a sign-in window's name withheld): the picture alone, still no file name.
    await renderComposer([image])
    const bare = screen.getByRole('button', { name: 'Screenshot only' })
    expect(bare.closest(`[data-appshot-id="${ID}"]`)).not.toBeNull()
    expect(bare.textContent).toBe('Screenshot only')
    expect(view.container.textContent).not.toContain('appshot_')
    expect(screen.getByRole('button', { name: 'Remove: Screenshot only' })).toBeDefined()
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
      'App · Helium',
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
    expect(parseAppshotText(content)).toEqual({ ...read, context: { app: 'Helium', title: 'YouTube - Helium' } })
    expect(deletePastedText).toHaveBeenCalledWith(OLD_PATH)

    const swapped = scope.$attachments.get().find(attachment => attachment.appshot?.part === 'text')!
    expect(swapped).toMatchObject({ path: NEW_PATH, refText: `@file:${NEW_PATH}` })
    expect(swapped.appshot).toMatchObject({ removed: ['url'] })
    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text and window title')
    // The label drops the app the title repeats; the detail's row, like the file, keeps the title whole.
    expect(within(chip()).getByText('Helium · YouTube')).toBeDefined()
    expect(within(dialog).getByText('Window title').closest('li')!.textContent).toBe('Window title · YouTube - Helium')
  })

  it('leads its detail with the app by name on one line, its exe only in that row’s tooltip, and removes it from the file alone', async () => {
    const savePastedText = vi.fn(async (_text: string, _name?: string, _id?: string) => NEW_PATH)
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { deletePastedText: vi.fn(async () => true), savePastedText }
    })
    await renderComposer(appshot({ ...read, context: { ...read.context, process: 'chrome.exe' } }))
    const dialog = await openDetail()
    const appRow = within(dialog).getAllByRole('listitem')[0]!
    const line = within(appRow).getByText('App').parentElement!

    expect(appRow.textContent).toBe('App · Helium')
    expect(line.classList.contains('truncate')).toBe(true)
    expect(within(dialog).queryByText('chrome.exe')).toBeNull()

    fireEvent.pointerMove(line, { pointerType: 'mouse' })
    const tip = await screen.findByRole('tooltip')
    expect([...tip.querySelectorAll('bdi')].map(node => node.textContent)).toEqual(['Helium', 'chrome.exe'])
    fireEvent.pointerLeave(line, { pointerType: 'mouse' })

    // One place for the exe: the window title's tooltip no longer repeats it.
    const titleLine = within(dialog).getByText('Window title').parentElement!
    fireEvent.pointerMove(titleLine, { pointerType: 'mouse' })
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe('YouTube - Helium'))

    const remove = within(appRow).getByRole('button', { name: 'Remove app name' })
    remove.focus()
    await act(async () => {
      fireEvent.click(remove)
    })

    await waitFor(() => expect(savePastedText).toHaveBeenCalledOnce())
    const [content, name] = savePastedText.mock.calls[0]!
    expect(content).not.toMatch(/^App:|chrome\.exe/m)
    expect(parseAppshotText(content)).toEqual({ ...read, context: { title: 'YouTube - Helium', url: 'www.youtube.com/watch?v=abc' } })
    // Neither does its name say the app: history and the gateway see the name too.
    expect(name).toBeUndefined()
    expect(within(dialog).queryByText('App')).toBeNull()
    expect(dialog.ownerDocument.activeElement).toBe(dialog)
    // The chip still names the app for the person.
    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text, URL, and window title')
    expect(chip().textContent).toContain('Helium · youtube.com')
  })

  it('lists no App row for the picture alone: the app on its tag names the chip, and the model reads none of it', async () => {
    await renderComposer([pictureOnly])
    const dialog = await openDetail()

    expect(within(dialog).getAllByRole('listitem').map(row => row.textContent)).toEqual(['Screenshot'])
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
    await renderComposer([image, { ...text, appshot: { id: ID, stamp: STAMP, part: 'text', read: redacted, removed: [], owned: true } }])
    const dialog = await openDetail()

    expect(within(dialog).getByText('3 secrets hidden')).toBeDefined()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove URL' }))
    })

    await waitFor(() => expect(within(dialog).getByText('2 secrets hidden')).toBeDefined())
    expect(parseAppshotText(savePastedText.mock.calls[0]![0])?.redactions).toBe(2)
  })

  it('keeps its links behind a disclosure: "Links · N", opened in place and closed again, still removable', async () => {
    const savePastedText = vi.fn(async (_text: string, _name?: string, _id?: string) => NEW_PATH)
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { deletePastedText: vi.fn(async () => true), savePastedText }
    })
    const withLinks = [...links, { name: '', url: 'https://linear.app/changelog' }]
    await renderComposer(appshot({ ...read, links: withLinks }))
    const dialog = await openDetail()
    const linksRow = within(dialog).getByText('Links').closest('li')!

    expect(linksRow.textContent).toBe('Links · 4')
    expect(within(dialog).queryByRole('region', { name: 'Links' })).toBeNull()
    expect(within(dialog).queryByText(/linear\.app\/docs/)).toBeNull()

    // A native button: Enter and Space dispatch exactly this click (the existing Window text toggle relies on it).
    const toggle = within(dialog).getByRole('button', { name: 'Links' })
    expect(toggle.tagName).toBe('BUTTON')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    toggle.focus()
    fireEvent.click(toggle)

    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(dialog.ownerDocument.activeElement).toBe(toggle)
    const region = within(dialog).getByRole('region', { name: 'Links' })
    expect(toggle.getAttribute('aria-controls')).toBe(region.id)
    // In place: under the Links row, not after the list.
    expect(linksRow.contains(region)).toBe(true)
    // One line each: the name, then where it goes without the scheme; a nameless link is its target alone.
    expect(within(region).getAllByRole('listitem').map(line => line.textContent)).toEqual([
      'Pricinglinear.app/pricing',
      'Docslinear.app/docs',
      'Bloglinear.app/blog',
      'linear.app/changelog'
    ])
    expect(within(region).queryByRole('link')).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(within(dialog).queryByRole('region', { name: 'Links' })).toBeNull()
    expect(dialog.ownerDocument.activeElement).toBe(toggle)

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove: Links' }))
    })

    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'Links' })).toBeNull())
    expect(parseAppshotText(savePastedText.mock.calls[0]![0])?.links).toBeUndefined()
  })

  it('shows each row on one line, the URL without its scheme, and no line of its own for the process', async () => {
    await renderComposer(appshot({ ...read, context: { ...read.context, url: 'https://www.youtube.com/watch?v=abc' } }))
    const dialog = await openDetail()

    expect(within(dialog).getByText('URL').closest('li')!.textContent).toBe('URL · www.youtube.com/watch?v=abc')
    expect(within(dialog).queryByText('helium.exe')).toBeNull()
  })

  it('ends with the hidden-secrets line only when there are any, a link path token not among them', async () => {
    const pathTokenOnly: AppshotText = {
      ...read,
      links: [{ name: 'Reset', url: 'https://example.test/reset/«redacted:path-token»' }],
      redactions: 0
    }
    const footer = (dialog: HTMLElement) => dialog.querySelector('[data-slot="appshot-redactions"]')

    await renderComposer(appshot(pathTokenOnly))
    expect(footer(await openDetail())).toBeNull()
    cleanup()

    await renderComposer(appshot({ ...pathTokenOnly, text: 'key «redacted:api-key»', redactions: 1 }))
    const dialog = await openDetail()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Links' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Window text' }))

    expect(footer(dialog)?.textContent).toBe('1 secret hidden')
    // Last (bar the popover's arrow), under both open regions.
    const children = [...dialog.children].filter(child => !child.querySelector('[data-slot="popover-arrow"]'))
    expect(children.at(-1)).toBe(footer(dialog))
    expect(children.at(-2)!.contains(within(dialog).getByRole('region', { name: 'Links' }))).toBe(true)
  })

  it('is the picture alone once text, URL and title are all gone, still named for its app: the file left says nothing of the window', async () => {
    const savePastedText = vi.fn(async (_text: string, _name?: string, _id?: string) => NEW_PATH)
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { deletePastedText: vi.fn(async () => true), savePastedText }
    })
    const onlyTitle: ComposerAttachment = {
      ...text,
      appshot: { id: ID, stamp: STAMP, part: 'text', read: { ...read, text: '', context: { ...read.context, url: undefined } }, removed: [] }
    }
    const { onRemove, scope } = await renderComposer([image, onlyTitle])
    const dialog = await openDetail()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove window title' }))
    })

    await waitFor(() => expect(scope.$attachments.get()[1]!.path).toBe(NEW_PATH))
    expect(savePastedText).toHaveBeenCalledExactlyOnceWith(formatAppshotText(BARE_APPSHOT), undefined, ID, STAMP)
    expect(onRemove).not.toHaveBeenCalled()
    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium')
    expect(chip().textContent).toBe('HeliumScreenshot only')
    expect(extrasMark(chip())).toBeNull()
    expect(within(dialog).getAllByRole('listitem').map(row => row.textContent)).toEqual(['Screenshot'])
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

describe('composer appshot chip while it is captured', () => {
  const root = (view: { container: HTMLElement }) =>
    view.container.querySelector<HTMLElement>(`[data-slot="composer-attachments"] [data-appshot-id="${ID}"]`)!

  it('is held with no visible entry from its first render, its layout kept, and shows when released', async () => {
    holdAppshot(ID)
    const { view } = await renderComposer([pictureOnly])

    const held = root(view)
    expect(held.hasAttribute('data-appshot-held')).toBe(true)
    expect(held.classList.contains('opacity-0')).toBe(true)
    expect(held.getAttribute('aria-hidden')).toBe('true')
    expect(held.hasAttribute('inert')).toBe(true)
    // Out of the accessibility tree, but laid out: its thumbnail is still there to be measured.
    expect(screen.queryByRole('button', { name: /^Appshot from Helium/ })).toBeNull()
    expect(held.hidden).toBe(false)
    expect(held.querySelector('[data-slot="appshot-thumb"] img')?.getAttribute('src')).toBe(THUMB)

    act(() => fadeInAppshot(ID))

    expect(root(view)).toBe(held)
    expect(held.hasAttribute('data-appshot-held')).toBe(false)
    expect(held.classList.contains('opacity-0')).toBe(false)
    expect(held.hasAttribute('aria-hidden')).toBe(false)
    expect(held.hasAttribute('inert')).toBe(false)
    expect(chip()).toBeDefined()
  })

  it('says the window text is being read, without a +, and turns into the picture alone when the read ends without text', async () => {
    setAppshotReading(ID, true)
    await renderComposer([pictureOnly])

    expect(summaryLine(within(chip()).getByText('Reading window text…'))).toBe('Reading window text…')
    expect(extrasMark(chip())).toBeNull()
    expect(chip().getAttribute('aria-busy')).toBe('true')

    act(() => setAppshotReading(ID, false))

    expect(within(chip()).queryByText('Reading window text…')).toBeNull()
    expect(within(chip()).getByText('Screenshot only')).toBeDefined()
    expect(chip().hasAttribute('aria-busy')).toBe(false)
  })

  it('takes its window text in place once revealed: the same chip and picture, a new label and a +', async () => {
    setAppshotReading(ID, true)
    const { scope, view } = await renderComposer([pictureOnly])
    const before = root(view)
    const button = chip()
    const picture = before.querySelector('[data-slot="appshot-thumb"] img')

    await act(async () => {
      scope.add(text)
      setAppshotReading(ID, false)
    })

    expect(root(view)).toBe(before)
    expect(chip()).toBe(button)
    expect(before.querySelector('[data-slot="appshot-thumb"] img')).toBe(picture)
    expect(within(button).getByText('Helium · youtube.com')).toBeDefined()
    expect(summaryLine(within(button).getByText('Window text'))).toBe('Window text · 12,400 characters')
    expect(extrasMark(button)).not.toBeNull()
  })
})

describe('composer appshot chip upload state', () => {
  type UploadState = ComposerAttachment['uploadState']

  // The pill's busy flag, error flag and the spinner or alert over its thumbnail.
  const uploadStateShown = (pill: HTMLElement) => ({
    busy: pill.getAttribute('aria-busy'),
    error: pill.hasAttribute('data-upload-error'),
    overlay: pill.querySelector('[data-slot="attachment-thumb"] > span')?.outerHTML ?? null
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
    imageRef: `@image:/tmp/appshot_${STAMP}_${ID}_abcdef.png`,
    imageSource: `/tmp/appshot_${STAMP}_${ID}_abcdef.png`,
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
    expect(readFileText).toHaveBeenCalledWith(OLD_PATH, { automatic: true })

    const { formatAppshotText } = await import('@/lib/appshot-context')
    await act(async () => answer({ path: OLD_PATH, text: formatAppshotText(read) }))

    await waitFor(() =>
      expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text, URL, and window title')
    )
    const dialog = await openDetail()
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(5)
    expect(within(dialog).getAllByRole('listitem')[0]!.textContent).toBe('App · Helium')
    expect(within(dialog).queryByRole('button', { name: /^Remove/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
  })

  it('shows the app read-only from the sent file, and none once it was removed', async () => {
    const sentPath = `/home/me/.hermes/composer-pastes/appshot_helium_${STAMP}_${ID}-3.txt`
    const removedPath = `/home/me/.hermes/composer-pastes/appshot_${STAMP}_${ID}-4.txt`
    const files: Record<string, string> = {
      [sentPath]: formatAppshotWithout(read, []),
      [removedPath]: formatAppshotWithout(read, ['app'])
    }
    const readFileText = vi.fn(async (path: string) => ({ path, text: files[path]! }))
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { readFileDataUrl: vi.fn(async () => THUMB), readFileText }
    })

    await act(async () => {
      render(wrap(<AppshotRefChip group={{ ...group, textPath: sentPath, textRef: `@file:${sentPath}` }} />))
    })
    await waitFor(() => expect(chip().getAttribute('aria-label')).toContain('includes'))
    const sent = await openDetail()
    const appRow = within(sent).getAllByRole('listitem')[0]!
    expect(appRow.textContent).toBe('App · Helium')
    expect(within(appRow).queryByRole('button')).toBeNull()
    fireEvent.pointerMove(within(appRow).getByText('App').parentElement!, { pointerType: 'mouse' })
    expect([...(await screen.findByRole('tooltip')).querySelectorAll('bdi')].map(node => node.textContent)).toEqual(['Helium'])
    cleanup()

    await act(async () => {
      render(wrap(<AppshotRefChip group={{ ...group, slug: undefined, textPath: removedPath, textRef: `@file:${removedPath}` }} />))
    })
    // Neither the file nor its name says the app: a screenshot, where it was, and what came with it.
    const nameless = await screen.findByRole('button', {
      name: 'Screenshot · Includes window text, the address, and the window title'
    })
    expect(within(nameless).getByText('Screenshot · youtube.com')).toBeDefined()
    expect(nameless.textContent).not.toContain('Screenshot only')
    expect(summaryLine(within(nameless).getByText('Window text'))).toBe('Window text · 12,400 characters')
    fireEvent.click(nameless)
    const detail = await screen.findByRole('dialog', { name: 'Screenshot' })
    expect(within(detail).getAllByRole('listitem').map(row => row.textContent)).not.toContain('App · Helium')
  })

  it('without an app is a screenshot, never the "only" one: while its text is read, and when that fails', async () => {
    let fail!: (error: Error) => void
    const textPath = `/home/me/.hermes/composer-pastes/appshot_${STAMP}_${ID}-5.txt`
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: {
        readFileDataUrl: vi.fn(async () => THUMB),
        readFileText: vi.fn(() => new Promise((_resolve, reject) => (fail = reject)))
      }
    })

    await act(async () => {
      render(wrap(<AppshotRefChip group={{ ...group, slug: undefined, textPath, textRef: `@file:${textPath}` }} />))
    })
    expect(screen.getByRole('button', { name: 'Screenshot' }).textContent).toBe('Screenshot')

    await act(async () => fail(new Error('gone')))
    const sent = screen.getByRole('button', { name: 'Screenshot' })
    expect(sent.textContent).toBe('Screenshot')

    // The text it could not read is one action away, and the picture opens under the same name.
    fireEvent.click(sent)
    const detail = await screen.findByRole('dialog', { name: 'Screenshot' })
    expect(within(detail).getByRole('button', { name: 'Open window text' })).toBeDefined()
    fireEvent.click(within(detail).getByRole('button', { name: 'Open screenshot' }))
    expect(await screen.findByRole('img', { name: 'Screenshot' })).toBeDefined()
    expect(screen.queryByText('Screenshot only')).toBeNull()
  })

  describe('with a text file that only explains it', () => {
    const file = (name: number) => `/home/me/.hermes/composer-pastes/appshot_${STAMP}_${ID}-${name}.txt`
    const bare = (textPath: string) => ({ ...group, slug: undefined, textPath, textRef: `@file:${textPath}` })

    it.each(['comfortable', 'compact'] as const)('claims nothing until that is read, then says it is the screenshot only (%s)', async density => {
      setPortalDensity(density)
      const answer = Promise.withResolvers<{ path: string; text: string }>()
      Object.defineProperty(window, 'hermesDesktop', {
        configurable: true,
        value: { readFileDataUrl: vi.fn(async () => THUMB), readFileText: vi.fn(() => answer.promise) }
      })
      const textPath = file(density === 'compact' ? 21 : 22)
      await act(async () => render(wrap(<AppshotRefChip group={bare(textPath)} />)))
      expect(screen.getByRole('button', { name: 'Screenshot' }).textContent).toBe('Screenshot')

      await act(async () => answer.resolve({ path: textPath, text: formatAppshotText(BARE_APPSHOT) }))
      const sent = screen.getByRole('button', { name: 'Screenshot only' })
      expect(sent.textContent).toBe('Screenshot only')
      expect(extrasMark(sent)).toBeNull()

      fireEvent.click(sent)
      const detail = await screen.findByRole('dialog', { name: 'Screenshot only' })
      expect(within(detail).getAllByRole('listitem').map(row => row.textContent)).toEqual(['Screenshot'])
      expect(detail.textContent).not.toContain('The user captured')
    })

    it('says that its picture is not available, once that is known, over anything about what came with it', async () => {
      Object.defineProperty(window, 'hermesDesktop', {
        configurable: true,
        value: {
          readFileDataUrl: vi.fn(async () => THUMB),
          readFileText: vi.fn(async (path: string) => ({ path, text: formatAppshotText(BARE_APPSHOT) }))
        }
      })
      const { imageRef: _ref, imageSource: _source, ...gone } = bare(file(23))
      await act(async () => render(wrap(<AppshotRefChip group={gone} />)))

      const sent = await screen.findByRole('button', { name: 'Screenshot · Picture not available' })
      expect(sent.textContent).toBe('ScreenshotPicture not available')
      expect(screen.queryByText('Screenshot only')).toBeNull()
    })
  })

  it('names the app by the file, but never says "Screenshot only" of a text it could not read', async () => {
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: {
        readFileDataUrl: vi.fn(async () => THUMB),
        readFileText: vi.fn(async () => {
          throw new Error('gone')
        })
      }
    })
    const textPath = `${OLD_PATH.slice(0, -4)}-24.txt`
    await act(async () => render(wrap(<AppshotRefChip group={{ ...group, textPath, textRef: `@file:${textPath}` }} />)))

    expect(chip().textContent).toBe('Helium')
  })

  it('never reads a network share on render: its text and picture stay one action away', async () => {
    const share = String.raw`\\files.example\share\appshot_helium_${STAMP}_${ID}`
    const readFileText = vi.fn(async () => ({ path: '', text: '' }))
    const readFileDataUrl = vi.fn(async () => THUMB)
    const openExternal = vi.fn(async () => undefined)
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { openExternal, readFileDataUrl, readFileText }
    })

    await act(async () => {
      render(wrap(<AppshotRefChip group={{ ...group, imageSource: `${share}.png`, textPath: `${share}.txt` }} />))
    })

    const detail = await openDetail()
    expect(openExternal).not.toHaveBeenCalled()

    // Only the person's click reaches the share, each half through the system's own opener.
    fireEvent.click(within(detail).getByRole('button', { name: 'Open screenshot' }))
    expect(openExternal).toHaveBeenLastCalledWith(`${share}.png`)
    fireEvent.click(within(detail).getByRole('button', { name: 'Open window text' }))
    expect(openExternal).toHaveBeenLastCalledWith(`${share}.txt`)
    expect(openExternal).toHaveBeenCalledTimes(2)
    expect(readFileText).not.toHaveBeenCalled()
    expect(readFileDataUrl).not.toHaveBeenCalled()
    // Unasked is not unavailable: the picture may well be there.
    expect(screen.queryByText(/Picture not available/)).toBeNull()
  })

  describe('without its picture', () => {
    const textOnly = { id: ID, slug: 'helium', textPath: `${OLD_PATH.slice(0, -4)}-7.txt`, textRef: `@file:${OLD_PATH}` }

    const stubFiles = (readFileDataUrl: (path: string) => Promise<unknown>) =>
      Object.defineProperty(window, 'hermesDesktop', {
        configurable: true,
        value: {
          readFileDataUrl: vi.fn(readFileDataUrl),
          readFileText: vi.fn(async (path: string) => ({ path, text: formatAppshotWithout(read, []) }))
        }
      })

    const READ_LABEL = 'Appshot from Helium, includes text, URL, and window title'
    const LABEL = `${READ_LABEL} · Picture not available`

    // How main answers for a file that is not on this computer.
    const missing = { error: 'ENOENT', message: 'File does not exist.', ok: false }
    const onThisComputer = () => setConnection({ connectionId: 'local', mode: 'local', profile: 'default' } as never)

    it('is still the appshot, and says so quietly', async () => {
      stubFiles(async () => THUMB)
      const { container } = await act(async () => render(wrap(<AppshotRefChip group={textOnly} />)))

      await waitFor(() => expect(chip().getAttribute('aria-label')).toBe(LABEL))
      expect(within(chip()).getByText('Helium · youtube.com')).toBeDefined()
      expect(summaryLine(within(chip()).getByText('Window text'))).toBe('Window text · 12,400 characters')
      expect(container.querySelector('img')).toBeNull()

      const detail = await openDetail()
      expect(within(detail).getAllByRole('listitem').map(row => row.textContent)).toContain('Screenshot · Picture not available')
      // Nothing to open: no path is known.
      expect(within(detail).queryByRole('button', { name: 'Open screenshot' })).toBeNull()
      expect(detail.querySelector('img')).toBeNull()
    })

    it('says the same of a picture that is gone, and keeps it one action away', async () => {
      onThisComputer()
      stubFiles(async () => missing)
      await act(async () => render(wrap(<AppshotRefChip group={{ ...group, textPath: textOnly.textPath }} />)))
      await waitFor(() => expect(chip().getAttribute('aria-label')).toBe(LABEL))
      expect(within(await openDetail()).getByRole('button', { name: 'Open screenshot' })).toBeDefined()
    })

    it('makes no claim about a picture that could not be read, or shown: it stays one action away', async () => {
      onThisComputer()
      stubFiles(async () => {
        throw new Error('File preview failed: file is too large.')
      })
      await act(async () => render(wrap(<AppshotRefChip group={{ ...group, textPath: textOnly.textPath }} />)))
      await waitFor(() => expect(chip().getAttribute('aria-label')).toBe(READ_LABEL))
      expect(within(await openDetail()).getByRole('button', { name: 'Open screenshot' })).toBeDefined()
      expect(screen.queryByText(/Picture not available/)).toBeNull()
      cleanup()

      stubFiles(async () => THUMB)
      const { container } = await act(async () =>
        render(wrap(<AppshotRefChip group={{ ...group, textPath: textOnly.textPath }} />))
      )
      await waitFor(() => expect(container.querySelector('img')).not.toBeNull())
      fireEvent.error(container.querySelector('img')!)
      await waitFor(() => expect(container.querySelector('img')).toBeNull())
      expect(chip().getAttribute('aria-label')).toBe(READ_LABEL)
      expect(within(await openDetail()).getByRole('button', { name: 'Open screenshot' })).toBeDefined()
      expect(screen.queryByText(/Picture not available/)).toBeNull()
    })

    it('shows the picture once the message names one that loads', async () => {
      onThisComputer()
      stubFiles(async path => (path.startsWith('/pc/') ? missing : THUMB))
      const sent = { ...group, imageSource: `/pc/appshot_${STAMP}_${ID}_abcdef.png`, textPath: textOnly.textPath }
      const { container, rerender } = await act(async () => render(wrap(<AppshotRefChip group={sent} />)))
      await waitFor(() => expect(chip().getAttribute('aria-label')).toBe(LABEL))

      await act(async () => rerender(wrap(<AppshotRefChip group={{ ...sent, imageSource: group.imageSource }} />)))
      await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(THUMB))
      expect(chip().getAttribute('aria-label')).not.toContain('Picture not available')
    })

    it('says so once its text settled, in the reader’s language, not in a flash before', async () => {
      let fail!: (error: Error) => void
      Object.defineProperty(window, 'hermesDesktop', {
        configurable: true,
        value: {
          readFileDataUrl: vi.fn(async () => THUMB),
          readFileText: vi.fn(() => new Promise((_resolve, reject) => (fail = reject)))
        }
      })
      const pending = { ...textOnly, textPath: `${OLD_PATH.slice(0, -4)}-8.txt` }
      await act(async () => render(wrap(<AppshotRefChip group={pending} />, undefined, 'de')))
      expect(screen.getByRole('button').textContent).toBe('Helium')

      await act(async () => fail(new Error('gone')))
      expect(within(screen.getByRole('button')).getByText('Bild nicht verfügbar')).toBeDefined()
    })

    it('claims nothing about a picture that may be one of those beside it', async () => {
      stubFiles(async () => THUMB)
      const { container } = await act(async () => render(wrap(<AppshotRefChip group={{ ...textOnly, pictureUnidentified: true }} />)))

      await waitFor(() => expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text, URL, and window title'))
      expect(container.querySelector('img')).toBeNull()
      const detail = await openDetail()
      expect(within(detail).getAllByRole('listitem').map(row => row.textContent)).toContain('Screenshot')
      expect(screen.queryByText(/Picture not available/)).toBeNull()
    })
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

describe('a sent appshot loads from the gateway that owns its chat', () => {
  const HOME = '/srv/agent/.hermes'
  const REMOTE = { connectionId: 'box-a', mode: 'remote', profile: 'default' } as never
  const LOCAL = { connectionId: 'local', mode: 'local', profile: 'default' } as never
  const GONE = '404: {"detail":"File not found"}'
  const FULL = 'Appshot from Helium, includes text, URL, and window title'
  let serial = 0

  /** One appshot as its gateway stores it; a new id each time, for the read cache outlives a test. */
  function stored() {
    serial += 1
    const id = (0xa0000000 + serial).toString(16)
    const picture = `${HOME}/cache/documents/native-inputs/ab/dashboard_20261222_111240_c6fc49b7_appshot_${STAMP}_${id}_abcdef.png`
    const textPath = `.hermes/attachments/appshot_helium_${STAMP}_${id}.txt`
    const block = `--- Attached Context ---\n\n📄 @file:${textPath} (62 tokens)\n\`\`\`\n${formatAppshotText(read)}\n\`\`\``

    return {
      justSent: [`![appshot_${STAMP}_${id}_abcdef.png](blob:hermes/${serial})`, `@file:${textPath}`],
      picture,
      row: `@file:${textPath}\n\nlook\n\n${block}\n\n[Image attached at: ${picture}]\n[screenshot]`,
      textPath
    }
  }

  const hydrated = (row: Record<string, unknown>, ...later: string[]) =>
    toChatMessages([
      { role: 'user', row_id: 7, timestamp: 100, ...row },
      ...later.map((content, index) => ({ content, role: 'assistant', row_id: 8 + index, timestamp: 101 + index }))
    ] as never)[0]!.attachmentRefs!

  type Request = { connectionId?: string; path: string; profile?: string }

  /** A gateway that has every file, unless `answer` says otherwise. */
  function connectGateway(answer: (request: Request) => Promise<unknown> | undefined = () => undefined) {
    const api = vi.fn(
      async (request: Request) =>
        (await answer(request)) ??
        (request.path.startsWith('/api/fs/read-data-url') ? { dataUrl: THUMB } : { path: '', text: formatAppshotText(read) })
    )
    // This PC has none of the gateway's files, as main answers it.
    const missing = async (path: string) => ({ error: 'ENOENT', message: 'File does not exist.', ok: false, path })
    const native = { readFileDataUrl: vi.fn(missing), readFileText: vi.fn(missing) }
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { ...native, api } })

    return { api, native }
  }

  const query = (request: Request) => new URL(request.path, 'http://gateway').searchParams

  function Sent({ refs }: { refs: string[] }) {
    const { appshots, rest } = groupAppshotRefs(refs)

    return (
      <>
        {appshots.map(group => (
          <AppshotRefChip group={group} key={group.id} />
        ))}
        {rest.length > 0 && <DirectiveContent text={rest.join(' ')} />}
      </>
    )
  }

  const inChat = (refs: string[], { cwd = '/srv/agent', scope = {} }: { cwd?: string; scope?: Partial<ComposerScope> } = {}) => (
    <I18nProvider
      configClient={{ getConfig: async () => ({ display: { language: 'en' } }), saveConfig: async () => ({ ok: true }) }}
      initialLocale="en"
    >
      <SessionViewProvider value={{ ...PRIMARY_SESSION_VIEW, $cwd: atom(cwd), $runtimeId: atom(null), $storedId: atom('chat-1') }}>
        <ComposerScopeProvider value={{ ...MAIN_COMPOSER_SCOPE, ...scope }}>
          <Sent refs={refs} />
        </ComposerScopeProvider>
      </SessionViewProvider>
    </I18nProvider>
  )

  const show = (ui: ReactNode) => act(async () => render(ui))
  const label = () => chip().getAttribute('aria-label')
  const picture = () => chip().querySelector('img')?.getAttribute('src')

  const expectLoaded = async () => {
    await waitFor(() => expect(picture()).toBe(THUMB))
    await waitFor(() => expect(label()).toBe(FULL))
  }

  afterEach(() => {
    cleanup()
    setSessionOwnerResolver(null)
    setApiRequestConnection(null)
    $gatewayState.set('idle')
    $sessions.set([])
  })

  it('shows both halves just sent, stored, after more messages, after a chat switch and after a restart', async () => {
    const { justSent, row } = stored()
    const { api } = connectGateway()
    setConnection(REMOTE)
    const { rerender, unmount } = await show(inChat(justSent))
    await waitFor(() => expect(label()).toBe(FULL))
    expect(picture()).toMatch(/^blob:/)

    await act(async () => rerender(inChat(hydrated({ content: row }))))
    await expectLoaded()

    const reads = api.mock.calls.length
    await act(async () => rerender(inChat(hydrated({ content: row }, 'An answer.', 'Another.'))))
    await expectLoaded()
    expect(api).toHaveBeenCalledTimes(reads)
    unmount()

    const back = await show(inChat(hydrated({ content: row })))
    await expectLoaded()
    back.unmount()

    // REST names the row's text `content`, session.resume `text`; a restart has read none of it yet.
    for (const key of ['content', 'text']) {
      const view = await show(inChat(hydrated({ [key]: stored().row })))
      await expectLoaded()
      view.unmount()
    }
  })

  it.each([
    ['local', 'its composer scope', LOCAL],
    ['remote', 'its composer scope', REMOTE],
    ['local', 'the session list', LOCAL],
    ['remote', 'the session list', REMOTE]
  ])('asks the owner for both halves from a %s window that is on another connection, the owner named by %s', async (_window, by, connection) => {
    const { row } = stored()
    const { api, native } = connectGateway()
    setConnection(connection)

    if (by === 'the session list') {
      setSessionOwnerResolver(id => (id === 'chat-1' ? { connectionId: 'box-b', profile: 'ops' } : null))
    }

    const scope = by === 'the session list' ? {} : { connectionId: 'box-b', profile: 'ops' }
    await show(inChat(hydrated({ content: row }), { scope }))

    await expectLoaded()
    expect(api).toHaveBeenCalledTimes(2)
    api.mock.calls.forEach(([request]) => expect(request).toMatchObject({ connectionId: 'box-b', profile: 'ops' }))
    expect(native.readFileDataUrl).not.toHaveBeenCalled()
    expect(native.readFileText).not.toHaveBeenCalled()
  })

  it('asks the active connection for its own chat while the window still describes this computer', async () => {
    const { api, native } = connectGateway()
    setConnection(LOCAL)
    setApiRequestConnection('box-b')
    // The real resolver's answer for a chat on the active connection: `sessionFileOwnerScope` drops the id.
    setSessionOwnerResolver(() => ({ connectionId: 'box-b', profile: 'ops' }))
    await show(inChat(hydrated({ content: stored().row })))

    await expectLoaded()
    api.mock.calls.forEach(([request]) => expect(request).toMatchObject({ connectionId: 'box-b', profile: 'ops' }))
    expect(native.readFileDataUrl).not.toHaveBeenCalled()
    expect(native.readFileText).not.toHaveBeenCalled()
  })

  it('names the profile alone when that is all that is known of the owner', async () => {
    const { api } = connectGateway()
    setConnection(REMOTE)
    const scope = { connectionId: 'box-b', profile: 'ops', profileOnly: true }
    await show(inChat(hydrated({ content: stored().row }), { scope }))

    await expectLoaded()
    api.mock.calls.forEach(([request]) => {
      expect(request.connectionId).toBeUndefined()
      expect(request.profile).toBe('ops')
    })
  })

  // The profile may have its own remote gateway, whichever gateway the window's primary or front one is.
  describe('of a chat known by profile alone', () => {
    const scope = { connectionId: 'local', profile: 'ops', profileOnly: true }

    it.each([
      ['this computer', LOCAL, null],
      ['another gateway', { connectionId: 'box-c', mode: 'remote', profile: 'default' }, 'box-c']
    ])('asks by profile with %s in front, and believes that answer', async (_front, front, tag) => {
      let gone = false
      const { api } = connectGateway(async () => {
        if (gone) {
          throw new Error(GONE)
        }
      })
      setConnection(front as never)
      setApiRequestConnection(tag)
      const { unmount } = await show(inChat(hydrated({ content: stored().row }), { scope }))
      await expectLoaded()
      api.mock.calls.forEach(([request]) => expect([request.connectionId, request.profile]).toEqual([undefined, 'ops']))
      unmount()

      gone = true
      await show(inChat(hydrated({ content: stored().row }), { scope }))
      await waitFor(() => expect(label()).toBe('Appshot from Helium · Picture not available'))
    })

    it('takes a file that is on this computer from here', async () => {
      const { api, native } = connectGateway()
      native.readFileDataUrl.mockResolvedValue(THUMB as never)
      native.readFileText.mockResolvedValue({ path: '', text: formatAppshotText(read) } as never)
      setConnection(LOCAL)
      await show(inChat(hydrated({ content: stored().row }), { scope }))
      await expectLoaded()
      expect(api).not.toHaveBeenCalled()
    })

    it('keeps what it loaded when another gateway comes to the front', async () => {
      const { api, native } = connectGateway()
      setConnection(REMOTE)
      await show(inChat(hydrated({ content: stored().row }), { scope: { ...scope, connectionId: 'box-a' } }))
      await expectLoaded()

      await act(async () => setConnection(LOCAL))
      expect([picture(), label()]).toEqual([THUMB, FULL])
      expect(api).toHaveBeenCalledTimes(2)
      expect(native.readFileDataUrl).not.toHaveBeenCalled()
    })
  })

  it('claims nothing before there is a connection, and loads once the remote one arrives', async () => {
    const { native } = connectGateway()
    await show(inChat(hydrated({ content: stored().row })))
    await waitFor(() => expect(native.readFileDataUrl).toHaveBeenCalled())
    expect(label()).toBe('Appshot from Helium')

    await act(async () => setConnection(REMOTE))
    await expectLoaded()
  })

  it('claims a file gone from this computer only once the window is known to be on it', async () => {
    connectGateway()
    await show(inChat(hydrated({ content: stored().row })))
    expect(label()).toBe('Appshot from Helium')

    await act(async () => setConnection(LOCAL))
    await waitFor(() => expect(label()).toBe('Appshot from Helium · Picture not available'))
  })

  it('reads again when the gateway opens, and never what it already has', async () => {
    let reachable = false
    const { api, native } = connectGateway(async () => {
      if (!reachable) {
        throw new Error('Timed out connecting to Hermes backend after 15000ms')
      }
    })
    setConnection(REMOTE)
    await show(inChat(hydrated({ content: stored().row })))
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2))
    expect(label()).toBe('Appshot from Helium')

    reachable = true
    await act(async () => $gatewayState.set('open'))
    await expectLoaded()
    expect(api).toHaveBeenCalledTimes(4)

    // A reconnect: the descriptor goes, comes back as another object, and the socket opens again.
    await act(async () => {
      $gatewayState.set('closed')
      setConnection(null)
    })
    expect([picture(), label()]).toEqual([THUMB, FULL])
    await act(async () => {
      setConnection({ ...(REMOTE as object) } as never)
      $gatewayState.set('open')
    })
    expect([picture(), label()]).toEqual([THUMB, FULL])
    expect(api).toHaveBeenCalledTimes(4)
    expect(native.readFileDataUrl).not.toHaveBeenCalled()
  })

  it('reads again when the gateway opened while the read that then failed was still out', async () => {
    const fail: Array<(error: Error) => void> = []
    connectGateway(() => (fail.length < 2 ? new Promise((_resolve, reject) => fail.push(reject)) : undefined))
    setConnection(REMOTE)
    await show(inChat(hydrated({ content: stored().row })))
    expect(fail).toHaveLength(2)

    await act(async () => $gatewayState.set('open'))
    await act(async () => fail.forEach(reject => reject(new Error('socket hang up'))))
    await expectLoaded()
  })

  it('reads a failed one again on a remount', async () => {
    let reachable = false
    connectGateway(async () => {
      if (!reachable) {
        throw new Error('503: starting')
      }
    })
    setConnection(REMOTE)
    const refs = hydrated({ content: stored().row })
    const { unmount } = await show(inChat(refs))
    expect(label()).toBe('Appshot from Helium')
    unmount()

    reachable = true
    await show(inChat(refs))
    await expectLoaded()
  })

  it.each([
    ['the owner has no such file', GONE, true],
    ['the same through the IPC bridge', `Error invoking remote method 'hermes:api': Error: ${GONE}`, true],
    ['it is refused', '403: {"detail":"File is not readable"}', false],
    ['it times out', 'Timed out connecting to Hermes backend after 15000ms', false],
    ['the session is not stored yet', '404: {"detail":"Session not found"}', false],
    ['the route is unknown', '404: {"detail":"No such API endpoint: /api/fs/read-data-url"}', false],
    [
      'the path may be in a sandbox',
      '404: {"detail":"File not found on the gateway host: the path may live inside the agent sandbox"}',
      false
    ]
  ])('says the picture is not available only on a definite answer: %s', async (_case, message, gone) => {
    connectGateway(async ({ path }) => {
      if (path.startsWith('/api/fs/read-data-url')) {
        throw new Error(message)
      }
    })
    setConnection(REMOTE)
    await show(inChat(hydrated({ content: stored().row })))

    await waitFor(() => expect(label()).toBe(gone ? `${FULL} · Picture not available` : FULL))
    const detail = await openDetail()
    expect(within(detail).getByRole('button', { name: 'Open screenshot' })).toBeDefined()
    expect(within(detail).queryAllByText(/Picture not available/)).toHaveLength(gone ? 1 : 0)
  })

  it('does not take back that a picture is gone while its gateway restarts', async () => {
    let answer = GONE
    const { api } = connectGateway(async ({ path }) => {
      if (path.startsWith('/api/fs/read-data-url')) {
        throw new Error(answer)
      }
    })
    setConnection(REMOTE)
    await show(inChat(hydrated({ content: stored().row })))
    await waitFor(() => expect(label()).toBe(`${FULL} · Picture not available`))
    const reads = api.mock.calls.length

    answer = '503: starting'
    await act(async () => $gatewayState.set('open'))
    expect(api).toHaveBeenCalledTimes(reads + 1)
    expect(label()).toBe(`${FULL} · Picture not available`)
  })

  it('makes no claim from a relative path that had no folder and no session to be found in', async () => {
    connectGateway(async ({ path }) => {
      if (path.startsWith('/api/fs/read-data-url')) {
        throw new Error(GONE)
      }
    })
    setConnection(REMOTE)
    const { picture: own, row } = stored()
    const relative = own.slice(own.lastIndexOf('/') + 1)
    await show(inChat(hydrated({ content: row.replace(own, relative) }), { cwd: '' }))

    await waitFor(() => expect(label()).toBe(FULL))
    expect(within(await openDetail()).getByRole('button', { name: 'Open screenshot' })).toBeDefined()
  })

  it('names the session only with a path nothing else can resolve', async () => {
    const { api } = connectGateway()
    setConnection(REMOTE)
    const scope = { connectionId: 'box-a', profile: 'default' }
    const { picture: picturePath, row, textPath } = stored()
    const { unmount } = await show(inChat(hydrated({ content: row }), { cwd: '', scope }))
    await expectLoaded()

    const asked = () => api.mock.calls.map(([request]) => [query(request).get('path'), query(request).get('session_id')])
    expect(asked()).toEqual(
      expect.arrayContaining([
        [picturePath, null],
        [textPath, 'chat-1']
      ])
    )
    unmount()

    api.mockClear()
    await show(inChat(hydrated({ content: stored().row }), { scope }))
    await expectLoaded()
    expect(asked().map(([, session]) => session)).toEqual([null, null])
  })

  it('drops the late answer of a route it has left', async () => {
    const answers: Record<string, (value: unknown) => void> = {}
    connectGateway(({ connectionId, path }) =>
      path.startsWith('/api/fs/read-data-url') ? new Promise(resolve => (answers[connectionId!] = resolve)) : undefined
    )
    setConnection(REMOTE)
    const refs = hydrated({ content: stored().row })
    const from = (connectionId: string) => inChat(refs, { scope: { connectionId, profile: 'default' } })
    const { rerender } = await show(from('box-a'))
    await act(async () => rerender(from('box-b')))
    await act(async () => answers['box-b']!({ dataUrl: THUMB }))
    await expectLoaded()

    await act(async () => answers['box-a']!({ dataUrl: 'data:image/png;base64,b2xk' }))
    expect(picture()).toBe(THUMB)
  })

  it('neither reads nor renders again when the session list changes under the same owner', async () => {
    const { api } = connectGateway()
    setConnection(REMOTE)
    setSessionOwnerResolver(() => ({ connectionId: 'box-b', profile: 'ops' }))
    const onRender = vi.fn()
    await show(<Profiler id="chat" onRender={onRender}>{inChat(hydrated({ content: stored().row }))}</Profiler>)
    await expectLoaded()

    onRender.mockClear()
    await act(async () => $sessions.set([{ id: 'other' } as never]))
    expect(onRender).not.toHaveBeenCalled()
    expect(api).toHaveBeenCalledTimes(2)

    // Its own owner is another matter.
    setSessionOwnerResolver(() => ({ connectionId: 'box-c', profile: 'ops' }))
    await act(async () => $sessions.set([{ id: 'chat-1' } as never]))
    await waitFor(() => expect(api).toHaveBeenCalledTimes(4))
    expect(api.mock.calls.slice(2).map(([request]) => request.connectionId)).toEqual(['box-c', 'box-c'])
  })

  it.each([
    ['its own name', '/srv/agent/.hermes/cache/documents/native-inputs/cd/holiday.png', `${FULL} · Picture not available`],
    ['a short name', '/srv/agent/.hermes/cache/documents/files/apple-river-stone.png', FULL]
  ])('leaves an ordinary picture under %s beside an appshot whose own was removed', async (_case, ordinary, expected) => {
    connectGateway()
    setConnection(REMOTE)
    const { picture: own, row } = stored()
    const { container } = await show(inChat(hydrated({ content: row.replace(own, ordinary) })))

    await waitFor(() => expect(label()).toBe(expected))
    expect(picture()).toBeUndefined()
    await waitFor(() =>
      expect(container.querySelector('[data-slot="aui_directive-image"] img')?.getAttribute('src')).toBe(THUMB)
    )
  })

  it.each([
    ['its exact owner', { connectionId: 'local' }],
    // Main may route the profile to this computer, whichever primary is shown for it.
    ['its profile alone', { connectionId: 'box-a', profileOnly: true }]
  ])('never asks this computer for a network share from a remote window, by %s', async (_by, known) => {
    const share = String.raw`\\files.example\share\appshot_helium_${STAMP}_a1b2c3d4`
    const { api, native } = connectGateway()
    setConnection(REMOTE)
    const refs = [`@image:${share.replace('_helium', '')}_abcdef.png`, `@file:${share}.txt`]
    await show(inChat(refs, { scope: { profile: 'default', ...known } }))

    expect(within(await openDetail()).getByRole('button', { name: 'Open screenshot' })).toBeDefined()
    expect(label()).toBe('Appshot from Helium')
    expect(api).not.toHaveBeenCalled()
    expect(native.readFileDataUrl).not.toHaveBeenCalled()
    expect(native.readFileText).not.toHaveBeenCalled()
  })
})

const OTHER = '9e8d7c6b'

const links = [
  { name: 'Pricing', url: 'https://linear.app/pricing' },
  { name: 'Docs', url: 'https://linear.app/docs' },
  { name: 'Blog', url: 'https://linear.app/blog' }
]

/** One appshot's two attachments, carrying `next` as its window read. */
function appshot(next: AppshotText, id = ID): ComposerAttachment[] {
  const textPath = `/home/me/.hermes/composer-pastes/appshot_helium_${STAMP}_${id}.txt`

  return [
    { ...image, appshot: { id, part: 'image' }, id: `image:/tmp/appshot_${STAMP}_${id}_abcdef.png`, path: `/tmp/appshot_${STAMP}_${id}_abcdef.png` },
    { ...text, appshot: { id, stamp: STAMP, part: 'text', read: next, removed: [], owned: true }, id: `file:${textPath}`, path: textPath }
  ]
}

// An appshot whose read parts were all removed: the picture alone, still named for its app.
const pictureOnly: ComposerAttachment = { ...image, appshot: { id: ID, part: 'image', app: 'Helium' } }

const extrasMark = (root: ParentNode) => root.querySelector('[data-slot="appshot-extras"]')

// The wide chip's second line as it reads, from its first segment (each segment is its own span).
const summaryLine = (first: HTMLElement) => first.parentElement?.textContent

describe('appshot chip layouts', () => {
  it('is wide by default: its label over what it carries, counted in the reader’s locale', async () => {
    await renderComposer(appshot({ ...read, links }))
    expect(within(chip()).getByText('Helium · youtube.com')).toBeDefined()
    expect(summaryLine(within(chip()).getByText('Window text'))).toBe('Window text · 12,400 characters · 3 links')
    cleanup()

    await renderComposer(appshot({ ...read, links: links.slice(0, 1) }), 'de')
    expect(summaryLine(screen.getByText('Fenstertext'))).toBe('Fenstertext · 12.400 Zeichen · 1 Link')
    cleanup()

    await renderComposer(appshot({ ...read, links: links.slice(0, 2) }), 'ru')
    expect(screen.getByText(/· 2 ссылки$/)).toBeDefined()
    cleanup()

    await renderComposer(appshot({ ...read, text: '', infoOnly: true }))
    expect(within(chip()).getByText('App info')).toBeDefined()
  })

  it('goes flat under compact spacing: one line, with one badge naming the parts', async () => {
    setPortalDensity('compact')
    await renderComposer([image, text])

    expect(within(chip()).getByText('Helium · youtube.com')).toBeDefined()
    expect(within(chip()).getByText('Text · URL')).toBeDefined()
    expect(within(chip()).queryByText(/characters/)).toBeNull()
  })

  it('says in its detail why there is no window text, and no longer once there is some', async () => {
    const why = 'Could not read this window.'
    const told: ComposerAttachment = { ...image, appshot: { id: ID, part: 'image', app: 'Helium', textMissing: why } }
    await renderComposer([told])
    expect(chip().textContent).not.toContain(why)
    expect(within(await openDetail()).getByText(why)).toBeDefined()
    cleanup()

    await renderComposer([told, text])
    expect(within(await openDetail()).queryByText(why)).toBeNull()
  })

  it.each([
    ['cut at the limit', { truncated: true }, 'This window has more text than Hermes attaches: only the first 200,000 characters are included.'],
    ['read in part', { truncated: false, partial: true }, 'Some of this window’s text couldn’t be read, so parts of it may be missing.']
  ] as const)('says that its window text is incomplete, and why, when it was %s', async (_case, gap, why) => {
    await renderComposer(appshot({ ...read, ...gap }))
    expect(summaryLine(within(chip()).getByText('Text incomplete'))).toBe('Text incomplete · 12,400 characters')
    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text, URL, and window title · Text incomplete')
    expect(within(await openDetail()).getByText(why)).toBeDefined()
    cleanup()

    setPortalDensity('compact')
    await renderComposer(appshot({ ...read, ...gap }))
    expect(within(chip()).getByText('Text incomplete · URL')).toBeDefined()
    cleanup()

    // Without the text there is nothing incomplete.
    setPortalDensity('comfortable')
    const [shot, file] = appshot({ ...read, ...gap })
    await renderComposer([shot!, { ...file!, appshot: { id: ID, stamp: STAMP, part: 'text', read: { ...read, ...gap }, removed: ['text'], owned: true } }])
    expect(within(chip()).queryByText('Text incomplete')).toBeNull()
    expect(within(await openDetail()).queryByText(why)).toBeNull()
  })

  it('marks extra parts with a + on the thumbnail in both layouts, never on the picture alone', async () => {
    for (const density of ['comfortable', 'compact'] as const) {
      setPortalDensity(density)
      await renderComposer([image, text])
      expect(extrasMark(chip())).not.toBeNull()
      cleanup()

      await renderComposer([pictureOnly])
      expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium')
      expect(extrasMark(chip())).toBeNull()
      cleanup()
    }

    setPortalDensity('comfortable')
    await renderComposer([pictureOnly])
    expect(within(chip()).getByText('Screenshot only')).toBeDefined()
  })

  it('says a read of the app name alone carries app info, never that it is the screenshot only', async () => {
    const minimal: AppshotText = { context: { app: 'Helium', process: 'helium.exe', title: '' }, text: '', truncated: false, infoOnly: true }
    await renderComposer(appshot(minimal))
    expect(summaryLine(within(chip()).getByText('App info'))).toBe('App info')
    expect(within(chip()).queryByText('Screenshot only')).toBeNull()
    expect(extrasMark(chip())).not.toBeNull()
    // The hint lists window text, title and links, none of which this has.
    expect(screen.queryByRole('status')).toBeNull()
    cleanup()

    setPortalDensity('compact')
    await renderComposer(appshot(minimal))
    expect(within(chip()).getByText('Info')).toBeDefined()
    cleanup()

    // Without its app name it is the picture alone again, in the chip and in the file.
    setPortalDensity('comfortable')
    const [shot, name] = appshot(minimal)
    await renderComposer([shot!, { ...name!, appshot: { id: ID, stamp: STAMP, part: 'text', read: minimal, removed: ['app'], owned: true } }])
    expect(within(chip()).getByText('Screenshot only')).toBeDefined()
    expect(extrasMark(chip())).toBeNull()
  })

  it('names what it includes, and says so in its tooltip instead of a title', async () => {
    await renderComposer(appshot({ ...read, links }))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(chip().getAttribute('aria-label')).toBe('Appshot from Helium, includes text, URL, link targets, and window title')
    expect(chip().hasAttribute('title')).toBe(false)

    // jsdom has no focus ring: model the one Chromium paints for Tab.
    const trigger = chip()
    const matches = trigger.matches.bind(trigger)
    Object.defineProperty(trigger, 'matches', {
      configurable: true,
      value: (selector: string) => selector === ':focus-visible' || matches(selector)
    })
    fireEvent.keyDown(trigger.ownerDocument, { key: 'Tab' })
    act(() => trigger.focus())

    expect(screen.getByRole('tooltip').textContent).toBe(
      'Includes window text, link targets, the address, and the window title'
    )
  })
})

describe('appshot first-use hint', () => {
  const hint = () => screen.queryByRole('status')

  it('shows beside a composer chip that carries more than the picture, without taking focus, until dismissed for good', async () => {
    await renderComposer([image, text])
    const shown = hint()!

    expect(shown.textContent).toContain(
      'An appshot includes more than the picture: window text, app, title and links. Click the appshot to see or remove them.'
    )
    expect(shown.contains(shown.ownerDocument.activeElement)).toBe(false)

    fireEvent.click(within(shown).getByRole('button', { name: 'Dismiss' }))
    expect(hint()).toBeNull()
    cleanup()

    await renderComposer(appshot(read, OTHER))
    expect(hint()).toBeNull()
  })

  it('shows once: one chip of several, and no later appshot after it was seen', async () => {
    await renderComposer([...appshot(read), ...appshot(read, OTHER)])
    expect(screen.getAllByRole('status')).toHaveLength(1)
    cleanup()

    await renderComposer(appshot(read, OTHER))
    expect(hint()).toBeNull()
  })

  it('never shows for the picture alone or for a sent appshot', async () => {
    await renderComposer([pictureOnly])
    expect(hint()).toBeNull()
    cleanup()

    const { formatAppshotText } = await import('@/lib/appshot-context')
    const readFileText = vi.fn(async () => ({ path: OLD_PATH, text: formatAppshotText(read) }))
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { readFileDataUrl: vi.fn(async () => THUMB), readFileText }
    })
    const group = { id: OTHER, imageRef: '', imageSource: '/tmp/x.png', slug: 'helium', textPath: OLD_PATH, textRef: '' }

    await act(async () => {
      render(wrap(<AppshotRefChip group={group} />))
    })
    await waitFor(() => expect(chip().getAttribute('aria-label')).toContain('includes'))
    expect(hint()).toBeNull()
  })

  it('opens Appshot settings from its button and is gone for good', async () => {
    await renderComposer([image, text])
    fireEvent.click(within(hint()!).getByRole('button', { name: 'Appshot settings' }))

    expect($routeRequest.get()?.path).toBe(`${SETTINGS_ROUTE}?tab=appshots`)
    expect(hint()).toBeNull()
  })

  it('steps aside while the detail is open; Esc dismisses it from its chip but stays the composer’s elsewhere', async () => {
    await renderComposer([image, text])
    const dialog = await openDetail()
    expect(hint()).toBeNull()

    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(hint()).not.toBeNull()

    act(() => chip().blur())
    fireEvent.keyDown(chip().ownerDocument.body, { key: 'Escape' })
    expect(hint()).not.toBeNull()

    act(() => chip().focus())
    fireEvent.keyDown(chip(), { key: 'Escape' })
    await waitFor(() => expect(hint()).toBeNull())
  })
})
