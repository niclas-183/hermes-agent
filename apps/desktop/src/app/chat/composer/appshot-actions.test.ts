// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type AppshotText, parseAppshotText } from '@/lib/appshot-context'
import { type ComposerAttachment, createComposerAttachmentScope } from '@/store/composer'

import { removeAppshotTextPart } from './appshot-actions'

const ID = '0a1b2c3d'
const DIR = '/home/me/.hermes/composer-pastes'

const read: AppshotText = {
  context: { app: 'Helium', process: 'helium.exe', title: 'YouTube - Helium', url: 'youtube.com/watch?v=abc' },
  text: 'page text',
  truncated: false
}

const text: ComposerAttachment = {
  appshot: { id: ID, part: 'text', read, removed: [] },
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
})
