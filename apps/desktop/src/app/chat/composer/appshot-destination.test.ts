// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

import { createComposerAttachmentScope, stashSessionDraft, takeSessionDraft } from '@/store/composer'
import { $sessionTiles } from '@/store/session-states'

import { planAppshot, registerAppshotDraftCreator, trackAppshotChat } from './appshot-destination'
import { MAIN_COMPOSER_SCOPE } from './scope'

afterEach(() => {
  vi.restoreAllMocks()
  $sessionTiles.set([])
  document.body.replaceChildren()
})

it('pins a silent tab to its agent, reuses it for a minute and never redirects a closed destination', async () => {
  const scope = { ...MAIN_COMPOSER_SCOPE, connectionId: 'local', profile: 'fixture' }
  const time = vi.spyOn(Date, 'now').mockReturnValue(1000)
  const create = vi.fn<Parameters<typeof registerAppshotDraftCreator>[0]>(async (_, options) => {
    $sessionTiles.set([{ storedSessionId: 'fixture', runtimeId: 'runtime', dir: 'center' }])
    options?.onBackgroundDraft?.('fixture', 'runtime')
  })
  const off = registerAppshotDraftCreator(create)
  const route = { after: 'background', destination: 'auto' } as const
  const auto = () => planAppshot(route, scope, 'origin')
  const plan = auto()
  expect(create).not.toHaveBeenCalled()
  const draft = await plan.resolve()
  expect(create.mock.calls[0]?.[1]).toMatchObject({
    listed: false,
    route: { connectionId: 'local', profile: 'fixture' }
  })
  draft!.attachments().add({ kind: 'image', id: 'preview', label: 'fixture' })
  expect(takeSessionDraft('fixture').attachments[0]?.id).toBe('preview')
  plan.remember(draft)
  time.mockReturnValue(60999)
  expect(await auto().resolve()).toBe(draft)
  expect(await planAppshot({ ...route, destination: 'current' }, scope, 'origin').resolve()).toBeUndefined()
  $sessionTiles.set([])
  expect(draft!.current()).toBe(false)
  time.mockReturnValue(61000)
  await auto().resolve()
  expect(create).toHaveBeenCalledTimes(2)
  off()
})

it('automatic replaces a reused draft whose tab closed before the capture resolved', async () => {
  const scope = { ...MAIN_COMPOSER_SCOPE, connectionId: 'local', profile: 'fixture' }
  const time = vi.spyOn(Date, 'now').mockReturnValue(1000)
  let made = 0
  const create = vi.fn<Parameters<typeof registerAppshotDraftCreator>[0]>(async (_, options) => {
    const stored = `closed-${++made}`
    $sessionTiles.set([{ storedSessionId: stored, runtimeId: 'runtime', dir: 'center' }])
    options?.onBackgroundDraft?.(stored, 'runtime')
  })
  const off = registerAppshotDraftCreator(create)
  const route = { after: 'background', destination: 'auto' } as const
  const first = planAppshot(route, scope, 'closing')
  const used = await first.resolve()
  first.remember(used)
  time.mockReturnValue(30_000)
  // Planned while the tab is open; the user closes it during the consent prompt.
  const plan = planAppshot(route, scope, 'closing')
  $sessionTiles.set([])
  const next = await plan.resolve()
  expect(create).toHaveBeenCalledTimes(2)
  expect(next).not.toBe(used)
  expect(next?.current()).toBe(true)
  off()
})

it('a background draft keeps one handoff until its composer mounts, then follows what that composer stashed', async () => {
  const scope = { ...MAIN_COMPOSER_SCOPE, connectionId: 'local', profile: 'fixture' }
  const create = vi.fn<Parameters<typeof registerAppshotDraftCreator>[0]>(async (_, options) => {
    $sessionTiles.set([{ storedSessionId: 'handoff', runtimeId: 'runtime', dir: 'center' }])
    options?.onBackgroundDraft?.('handoff', 'runtime')
  })
  const off = registerAppshotDraftCreator(create)
  const draft = (await planAppshot({ after: 'background', destination: 'new' }, scope, 'handoff').resolve())!
  const held = draft.attachments()
  expect(draft.attachments()).toBe(held)
  // A write through a reference held across an await must not drop one made meanwhile.
  draft.attachments().add({ kind: 'image', id: 'shot', label: 'shot' })
  held.add({ kind: 'file', id: 'words', label: 'words' })
  expect(takeSessionDraft('handoff').attachments.map(item => item.id)).toEqual(['shot', 'words'])
  // The tab mounts, the user edits, the tab unmounts and stashes its newer state.
  const untrack = trackAppshotChat(
    { ...MAIN_COMPOSER_SCOPE, target: draft.target, attachments: createComposerAttachmentScope() },
    'tab',
    'tab',
    false
  )
  stashSessionDraft('handoff', 'typed', [])
  untrack()
  const next = draft.attachments()
  next.add({ kind: 'image', id: 'later', label: 'later' })
  expect(takeSessionDraft('handoff')).toMatchObject({ text: 'typed', attachments: [{ id: 'later' }] })
  // The replaced handoff no longer writes the stash.
  held.add({ kind: 'image', id: 'stale', label: 'stale' })
  expect(takeSessionDraft('handoff').attachments.map(item => item.id)).toEqual(['later'])
  off()
})

it('only genuine interaction in this surface makes automatic use the current draft; new never falls back', async () => {
  const scope = { ...MAIN_COMPOSER_SCOPE, attachments: createComposerAttachmentScope() }
  const root = document.createElement('div')
  root.dataset.composerSurfaceId = 'pane'
  document.body.append(root)
  const untrack = trackAppshotChat(scope, 'pane', 'here', true)
  const route = { after: 'forward', destination: 'auto' } as const
  await expect(planAppshot(route, scope, 'here').resolve()).rejects.toThrow()
  root.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }))
  expect(await planAppshot(route, scope, 'here').resolve()).toBeUndefined()
  await expect(planAppshot({ ...route, destination: 'new' }, scope, 'here').resolve()).rejects.toThrow()
  untrack()
})
