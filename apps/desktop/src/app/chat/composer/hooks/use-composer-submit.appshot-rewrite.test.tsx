import { useStore } from '@nanostores/react'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AppshotText } from '@/lib/appshot-context'
import { type ComposerAttachment, mainComposerScope } from '@/store/composer'
import { $notifications, clearNotifications } from '@/store/notifications'

import { removeAppshotTextPart } from '../appshot-actions'
import { ComposerScopeProvider, MAIN_COMPOSER_SCOPE } from '../scope'
import type { ChatBarProps } from '../types'

import { useComposerDrop } from './use-composer-drop'
import { useComposerSubmit } from './use-composer-submit'

// Removing a part of an appshot rewrites its text file. Until the new file is in place the
// attachment still points at the old one, which has the removed part: a send in that window is
// held, through the composer's real drop guard and submit engine, and the next send carries the
// new file only.

const SESSION_KEY = 'stored-session-appshot-rewrite'
const ID = '0a1b2c3d'
const STAMP = '2026-12-22_11-12-28'
const DIR = '/home/me/.hermes/composer-pastes'
const OLD_PATH = `${DIR}/appshot_helium_${STAMP}_${ID}.txt`
const NEW_PATH = `${DIR}/appshot_helium_${STAMP}_${ID}-2.txt`

const read: AppshotText = {
  context: { app: 'Helium', process: 'helium.exe', title: 'YouTube - Helium', url: 'youtube.com/watch?v=abc' },
  text: 'page text',
  truncated: false
}

const text: ComposerAttachment = {
  appshot: { id: ID, stamp: STAMP, part: 'text', read, removed: [], owned: true },
  id: `file:${OLD_PATH}`,
  kind: 'file',
  label: 'Helium window text (1 KB)',
  path: OLD_PATH,
  refText: `@file:${OLD_PATH}`
}

function renderComposer() {
  const draftRef = { current: 'what is this?' }
  const editor = window.document.createElement('div')
  editor.textContent = draftRef.current
  const onSubmit = vi.fn<ChatBarProps['onSubmit']>(async () => true)

  const clearDraft = () => {
    draftRef.current = ''
    editor.textContent = ''
  }

  const Wrapper = ({ children }: PropsWithChildren) => (
    <ComposerScopeProvider value={MAIN_COMPOSER_SCOPE}>{children}</ComposerScopeProvider>
  )

  const hook = renderHook(
    () => {
      const attachments = useStore(mainComposerScope.$attachments)

      const drop = useComposerDrop({
        cwd: '',
        inputDisabled: false,
        insertInlineRefs: () => false,
        onAttachDroppedItems: undefined,
        queueEntryId: undefined,
        recordUndoPoint: vi.fn(),
        requestMainFocus: vi.fn(),
        sessionKey: SESSION_KEY
      })

      return useComposerSubmit({
        activeQueueSessionKey: SESSION_KEY,
        activeQueueSessionKeyRef: { current: SESSION_KEY },
        attachments,
        blockPendingPaste: drop.blockPendingPaste,
        busy: false,
        clearDraft,
        disabled: false,
        draftRef,
        draftScopeRef: { current: SESSION_KEY },
        drainNextQueued: async () => false,
        editorRef: { current: editor },
        exitQueuedEdit: () => false,
        focusInput: () => undefined,
        inputDisabled: false,
        loadIntoComposer: () => undefined,
        onCancel: vi.fn(),
        onSteer: undefined,
        onSteerHidden: vi.fn(async () => true),
        onSubmit,
        queueCurrentDraft: () => false,
        queueEdit: null,
        queuedPrompts: [],
        sessionId: 'runtime-session-appshot-rewrite',
        setComposerText: () => undefined,
        stashAt: () => undefined
      })
    },
    { wrapper: Wrapper }
  )

  return { hook, onSubmit }
}

afterEach(() => {
  cleanup()
  mainComposerScope.clear()
  clearNotifications()
  Reflect.deleteProperty(window, 'hermesDesktop')
})

describe('a send while an appshot part removal is rewriting its file', () => {
  it('is held, and the send after the rewrite carries the new file, never the old one', async () => {
    let finish!: (path: string) => void
    const savePastedText = vi.fn(() => new Promise<string>(resolve => (finish = resolve)))
    const deletePastedText = vi.fn(async (_path: string) => true)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { deletePastedText, savePastedText } })
    mainComposerScope.add(text)
    const { hook, onSubmit } = renderComposer()

    let removal!: Promise<void>

    act(() => {
      removal = removeAppshotTextPart(ID, 'url', {
        cwd: '',
        onError: vi.fn(),
        onRemove: vi.fn(),
        scope: mainComposerScope
      })
    })

    act(() => hook.result.current.submitDraft())

    expect(onSubmit).not.toHaveBeenCalled()
    expect($notifications.get()).toContainEqual(expect.objectContaining({ id: 'composer-attaching' }))
    expect(mainComposerScope.$attachments.get().map(item => item.path)).toEqual([OLD_PATH])
    await vi.waitFor(() => expect(savePastedText).toHaveBeenCalledOnce())

    await act(async () => {
      finish(NEW_PATH)
      await removal
    })

    act(() => hook.result.current.submitDraft())

    expect(onSubmit).toHaveBeenCalledOnce()
    const refs = onSubmit.mock.calls[0]![1]?.attachments?.map(item => item.refText)
    expect(refs).toEqual([`@file:${NEW_PATH}`])
    expect(deletePastedText).toHaveBeenCalledExactlyOnceWith(OLD_PATH)
  })
})
