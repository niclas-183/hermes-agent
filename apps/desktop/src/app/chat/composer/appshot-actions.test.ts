// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type AppshotText, parseAppshotText } from '@/lib/appshot-context'
import { type ComposerAttachment, createComposerAttachmentScope, releaseAttachment } from '@/store/composer'

import { appshotRewritePending, removeAppshotTextPart } from './appshot-actions'

const ID = '0a1b2c3d'
const DIR = '/home/me/.hermes/composer-pastes'

const read: AppshotText = {
  context: { app: 'Helium', process: 'helium.exe', title: 'YouTube - Helium', url: 'youtube.com/watch?v=abc' },
  text: 'page text',
  truncated: false
}

const text: ComposerAttachment = {
  // A fresh capture: this composer wrote the file.
  appshot: { id: ID, part: 'text', read, removed: [], owned: true },
  id: `file:${DIR}/helium_appshot_${ID}_0.txt`,
  kind: 'file',
  label: 'Helium window text (1 KB)',
  path: `${DIR}/helium_appshot_${ID}_0.txt`
}

afterEach(() => {
  Reflect.deleteProperty(window, 'hermesDesktop')
})

describe('removeAppshotTextPart', () => {
  it('serialises quick removals: the last file leaves out both parts and every superseded file is deleted', async () => {
    let saved = 0
    const pending: Array<() => void> = []

    const savePastedText = vi.fn(
      (_text: string, _name?: string, _id?: string) =>
        new Promise<string>(resolve => pending.push(() => resolve(`${DIR}/helium_appshot_${ID}_${++saved}.txt`)))
    )

    const deletePastedText = vi.fn(async (_path: string) => true)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { deletePastedText, savePastedText } })
    const scope = createComposerAttachmentScope()
    scope.add(text)
    const options = { cwd: '', onError: vi.fn(), onRemove: vi.fn(), scope }

    const first = removeAppshotTextPart(ID, 'url', options)
    const second = removeAppshotTextPart(ID, 'title', options)

    // Both removals show at once, before any file is written.
    expect(scope.$attachments.get()[0]!.appshot).toMatchObject({ removed: ['url', 'title'] })

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending.shift()!()
    await first
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending.shift()!()
    await second

    const last = savePastedText.mock.calls.at(-1)![0]
    expect(parseAppshotText(last)?.context).toEqual({ app: 'Helium', process: 'helium.exe', title: '' })
    expect(scope.$attachments.get()[0]!.path).toBe(`${DIR}/helium_appshot_${ID}_2.txt`)
    expect(deletePastedText.mock.calls.map(([path]) => path)).toEqual([text.path, `${DIR}/helium_appshot_${ID}_1.txt`])
    expect(options.onError).not.toHaveBeenCalled()
  })

  it('deletes the rewritten file when the appshot was removed while it was being saved', async () => {
    let finish!: (path: string) => void
    const savePastedText = vi.fn(() => new Promise<string>(resolve => (finish = resolve)))
    const deletePastedText = vi.fn(async (_path: string) => true)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { deletePastedText, savePastedText } })
    const scope = createComposerAttachmentScope()
    scope.add(text)

    const removal = removeAppshotTextPart(ID, 'text', { cwd: '', onError: vi.fn(), onRemove: vi.fn(), scope })
    await vi.waitFor(() => expect(savePastedText).toHaveBeenCalledOnce())
    scope.remove(text.id)
    finish(`${DIR}/helium_appshot_${ID}_1.txt`)
    await removal

    expect(deletePastedText).toHaveBeenCalledExactlyOnceWith(`${DIR}/helium_appshot_${ID}_1.txt`)
    expect(scope.$attachments.get()).toEqual([])
  })

  it('holds the text attachment back from sending until its rewrite settles, then sends the new file', async () => {
    let finish!: (path: string) => void
    const savePastedText = vi.fn(() => new Promise<string>(resolve => (finish = resolve)))
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { deletePastedText: vi.fn(async () => true), savePastedText }
    })
    const scope = createComposerAttachmentScope()
    scope.add({ ...text, attachedSessionId: 'session-1' })
    const current = () => scope.$attachments.get()[0]!

    const removal = removeAppshotTextPart(ID, 'url', { cwd: '', onError: vi.fn(), onRemove: vi.fn(), scope })

    // Still the old file, which has the URL: uploading, and pending for any send.
    expect(current()).toMatchObject({ path: text.path, uploadState: 'uploading' })
    expect(appshotRewritePending(scope.$attachments.get())).toBe(true)

    await vi.waitFor(() => expect(savePastedText).toHaveBeenCalledOnce())
    finish(`${DIR}/helium_appshot_${ID}_1.txt`)
    await removal

    expect(appshotRewritePending(scope.$attachments.get())).toBe(false)
    expect(current().uploadState).toBeUndefined()
    // The staged copy was of the old file: submit stages the new one.
    expect(current().attachedSessionId).toBeUndefined()
    expect(current().refText).toBe(`@file:${DIR}/helium_appshot_${ID}_1.txt`)
  })

  it('makes the old file sendable again, part back, when the rewrite fails', async () => {
    const savePastedText = vi.fn(async () => {
      throw new Error('disk full')
    })
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { deletePastedText: vi.fn(async () => true), savePastedText }
    })
    const scope = createComposerAttachmentScope()
    scope.add(text)
    const onError = vi.fn()

    await removeAppshotTextPart(ID, 'title', { cwd: '', onError, onRemove: vi.fn(), scope })

    expect(onError).toHaveBeenCalledOnce()
    expect(appshotRewritePending(scope.$attachments.get())).toBe(false)
    expect(scope.$attachments.get()[0]).toMatchObject({
      path: text.path,
      uploadState: undefined,
      appshot: { removed: [] }
    })
  })

  it("never deletes the file of a copy loaded back from a queue or a send; its rewrite is the composer's own", async () => {
    const savePastedText = vi.fn(async () => `${DIR}/helium_appshot_${ID}_1.txt`)
    const deletePastedText = vi.fn(async (_path: string) => true)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { deletePastedText, savePastedText } })
    const scope = createComposerAttachmentScope()
    scope.add(releaseAttachment(text))

    await removeAppshotTextPart(ID, 'url', { cwd: '', onError: vi.fn(), onRemove: vi.fn(), scope })
    expect(deletePastedText).not.toHaveBeenCalled()
    expect(scope.$attachments.get()[0]!.appshot).toMatchObject({ owned: true, removed: ['url'] })

    // The rewritten file is the composer's, so the next rewrite deletes it.
    savePastedText.mockResolvedValueOnce(`${DIR}/helium_appshot_${ID}_2.txt`)
    await removeAppshotTextPart(ID, 'title', { cwd: '', onError: vi.fn(), onRemove: vi.fn(), scope })
    expect(deletePastedText).toHaveBeenCalledExactlyOnceWith(`${DIR}/helium_appshot_${ID}_1.txt`)
  })
})
