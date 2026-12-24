import { cleanup, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type AppshotText, appshotTitlePreview, BARE_APPSHOT, formatAppshotText } from '@/lib/appshot-context'
import { $composerAttachments, type ComposerAttachment, mainComposerScope } from '@/store/composer'
import { $notifications } from '@/store/notifications'
import { $connection } from '@/store/session'

import { actRender, Harness, type HarnessHandle, RUNTIME_SESSION_ID } from './index-test-utils'
import { clearSingleFlightSessionResumeState } from './single-flight-resume'

// What an appshot sends: the real staging loop and prompt, with only the Electron and gateway edges replaced.
vi.mock('@/hermes', () => ({
  getLatestSessionMessages: vi.fn(async () => ({ messages: [], session_id: 'session' })),
  getProfiles: vi.fn(async () => ({ profiles: [] })),
  getSession: vi.fn(),
  PROMPT_SUBMIT_REQUEST_TIMEOUT_MS: 1_800_000,
  setApiRequestProfile: vi.fn(),
  transcribeAudio: vi.fn()
}))

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestGatewayForAgent: vi.fn()
}))

type Params = Record<string, unknown> | undefined

const QUESTION = 'What do you see in this image?'
const ID = '0a1b2c3d'
const STAMP = '2026-12-22_11-12-28'
const TEXT_PATH = `/tmp/appshot_${STAMP}_${ID}.txt`
const STAGED_REF = `@file:attachments/appshot_${STAMP}_${ID}.txt`
const NOTEPAD: AppshotText = { context: { app: 'Notepad', title: 'notes.txt' }, text: 'meeting notes', truncated: false }

const picture: ComposerAttachment = {
  id: 'image:shot',
  kind: 'image',
  label: 'shot.png',
  occurrenceId: 'shot',
  path: `/tmp/appshot_${STAMP}_${ID}_0a0a0a.png`,
  appshot: { id: ID, part: 'image' }
}

const textOf = (read: AppshotText): ComposerAttachment => ({
  id: `file:${TEXT_PATH}`,
  kind: 'file',
  label: 'Screenshot only',
  occurrenceId: 'text',
  path: TEXT_PATH,
  refText: `@file:${TEXT_PATH}`,
  titlePreview: appshotTitlePreview(formatAppshotText(read)),
  appshot: { id: ID, stamp: STAMP, part: 'text', read, removed: [], owned: true }
})

const bare = textOf(BARE_APPSHOT)
const deletePastedText = vi.fn(async (_path: string) => true)
const logLine = vi.fn<(line: string) => void>()

describe('sending an appshot', () => {
  beforeEach(() => {
    clearSingleFlightSessionResumeState()
    window.localStorage.removeItem('hermes.desktop.composerQueue.v1')
    $composerAttachments.set([])
    $notifications.set([])
    $connection.set({ mode: 'local' } as never)
    deletePastedText.mockClear()
    logLine.mockClear()
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { deletePastedText, logLine } })
  })

  afterEach(() => {
    cleanup()
    $composerAttachments.set([])
    $notifications.set([])
    $connection.set(null)
    Reflect.deleteProperty(window, 'hermesDesktop')
  })

  /** The app with this draft; `attachFile` answers `file.attach`. */
  async function open(draft: ComposerAttachment[], attachFile: (params: Params) => unknown) {
    const calls: { method: string; params: Params }[] = []

    const requestGateway = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params })

      const answers: Record<string, () => unknown> = {
        'file.attach': () => attachFile(params),
        'image.attach': () => ({ attached: true, path: params?.path }),
        'prompt.submit': () => ({ status: 'started', submission_id: params?.submission_id }),
        'session.resume': () => ({ session_id: 'rt-recovered' })
      }

      return (answers[method]?.() ?? {}) as never
    })

    draft.forEach(attachment => mainComposerScope.add(attachment))

    let handle: HarnessHandle | null = null
    await actRender(<Harness onReady={h => (handle = h)} refreshSessions={async () => undefined} requestGateway={requestGateway} />)

    return { calls, handle: handle!, sent: () => calls.filter(call => call.method === 'prompt.submit').map(call => call.params) }
  }

  const staged = () => ({ attached: true, ref_text: STAGED_REF })

  const refuse = (message: string) => () => {
    throw new Error(message)
  }

  it.each([
    // The question stays out of the prompt: a reload would show it as the person's own words.
    ['is titled by its question when nothing was typed', '', BARE_APPSHOT, STAGED_REF, QUESTION],
    ['is titled by what was typed', 'Why does this fail?', BARE_APPSHOT, `${STAGED_REF}\n\nWhy does this fail?`, undefined],
    ['is titled by its window', '', NOTEPAD, STAGED_REF, textOf(NOTEPAD).titlePreview]
  ])('%s', async (_case, typed, read, text, title) => {
    const { handle, sent } = await open([picture, textOf(read)], staged)

    expect(await handle.submitText(typed)).toBe(true)
    expect(sent()).toHaveLength(1)
    expect(sent()[0]!.text).toBe(text)
    expect(sent()[0]!.title_preview).toBe(title)
    expect($composerAttachments.get()).toEqual([])
  })

  it('asks no question for a plain file', async () => {
    const { handle, sent } = await open([{ id: 'file:a', kind: 'file', label: 'a.txt', path: '/tmp/a.txt' }], staged)

    expect(await handle.submitText('')).toBe(true)
    expect(sent()[0]).not.toHaveProperty('title_preview')
  })

  it.each([
    ['', QUESTION],
    ['Why does this fail?', 'Why does this fail?']
  ])('sends the picture alone when its explanation cannot be uploaded (typed: "%s")', async (typed, text) => {
    // What an older gateway answers every file with, on a session that is there.
    const { handle, sent } = await open([picture, bare], refuse('session not found'))

    expect(await handle.submitText(typed)).toBe(true)
    expect(sent()).toEqual([expect.objectContaining({ text })])
    expect(logLine.mock.calls).toEqual([['[screenshot] appshot explanation dropped: upload-failed']])
    expect($notifications.get()).toEqual([])
    // Its text half goes with it: the next message has no such screenshot.
    expect($composerAttachments.get()).toEqual([])
    expect(deletePastedText).toHaveBeenCalledExactlyOnceWith(TEXT_PATH)
  })

  it('goes on in the session a refused explanation recovered into', async () => {
    const { handle, sent } = await open([bare, picture], params =>
      refuse(params?.session_id === RUNTIME_SESSION_ID ? 'session not found' : 'disk full')()
    )

    expect(await handle.submitText('')).toBe(true)
    expect(sent()).toEqual([expect.objectContaining({ session_id: 'rt-recovered', text: QUESTION })])
  })

  it('recovers a gone session and uploads the explanation there', async () => {
    const { handle, sent } = await open([bare, picture], params =>
      params?.session_id === RUNTIME_SESSION_ID ? refuse('session not found')() : staged()
    )

    expect(await handle.submitText('')).toBe(true)
    expect(sent()).toEqual([expect.objectContaining({ session_id: 'rt-recovered', text: STAGED_REF })])
    expect(logLine).not.toHaveBeenCalled()
  })

  it('sends nothing when its window text cannot be uploaded', async () => {
    const { handle, sent } = await open([picture, textOf(NOTEPAD)], refuse('disk full'))

    expect(await handle.submitText('')).toBe(false)
    expect(sent()).toEqual([])
    expect($composerAttachments.get().map(({ id }) => id)).toEqual([picture.id, bare.id])
    expect(deletePastedText).not.toHaveBeenCalled()
  })

  it('sends nothing once the connection changed under a failed upload', async () => {
    const { handle, sent } = await open([picture, bare], () => {
      $connection.set({ mode: 'remote', baseUrl: 'https://other.example' } as never)

      return refuse('connection closed')()
    })

    expect(await handle.submitText('')).toBe(false)
    expect(sent()).toEqual([])
    expect($composerAttachments.get()).toHaveLength(2)
  })

  it('never shows an upload error for an explanation while the person is still typing', async () => {
    const plain: ComposerAttachment = { id: 'file:a', kind: 'file', label: 'a.txt', path: '/tmp/a.txt' }
    await open([picture, bare, plain], refuse('disk full'))

    const states = () => $composerAttachments.get().map(({ uploadState }) => uploadState)
    await waitFor(() => expect(states()).toEqual([undefined, undefined, 'error']))
    expect($notifications.get()).toHaveLength(1)
  })
})
