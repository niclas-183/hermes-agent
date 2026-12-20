import type { useSessionActions } from '@/app/session/hooks/use-session-actions'
import { $workspaceMode, $workspaceNewSessionTarget, $workspaceOwnerKey } from '@/components/pane-shell/workspace-scope'
import {
  type ComposerAttachmentScope,
  createComposerAttachmentScope,
  stashSessionDraft,
  takeSessionDraft
} from '@/store/composer'
import { $focusedAgentOwner } from '@/store/focused-agent'
import { $sessionTiles, focusOpenSession } from '@/store/session-states'

import type { AppshotRoute } from '../../../../electron/command-screenshot-types'

import { requestComposerFocus } from './focus'
import type { ComposerScope } from './scope'

type CreateTab = ReturnType<typeof useSessionActions>['openNewSessionTile']
let createTab: CreateTab | undefined
const mounted = new Map<string, ComposerAttachmentScope>()
let mountEpoch = 0

export function registerAppshotDraftCreator(create: CreateTab) {
  createTab = create
  return () => {
    if (createTab === create) {createTab = undefined}
  }
}

export interface AppshotDraft {
  target: string
  stored: string
  current: () => boolean
  attachments: () => ComposerAttachmentScope
  reveal: () => void
}

// A background tab may not mount until selected. Use the existing draft handoff until
// it mounts, then always test the live occurrence (especially after remove or send).
// One handoff scope per draft, rebuilt after any composer mounts: a composer that mounted and
// unmounted again stashed newer text, which a cached handoff would overwrite.
function draftFor(stored: string, runtime: string): AppshotDraft {
  const target = `tile:${stored}`
  const tile = () => $sessionTiles.get().find(item => item.storedSessionId === stored && item.runtimeId === runtime)
  let handoff: { epoch: number; scope: ComposerAttachmentScope; stop: () => void } | undefined
  const attachments = () => {
    const live = mounted.get(target)
    if (live) {return live}
    if (handoff?.epoch === mountEpoch) {return handoff.scope}
    handoff?.stop()
    const draft = takeSessionDraft(stored)
    const scope = createComposerAttachmentScope()
    scope.$attachments.set(draft.attachments)
    const stop = scope.$attachments.listen(items => stashSessionDraft(stored, draft.text, [...items]))
    handoff = { epoch: mountEpoch, scope, stop }
    return scope
  }
  return {
    target,
    stored,
    attachments,
    current: () => Boolean(tile()),
    reveal: () => {
      const tab = tile()
      if (tab && focusOpenSession(stored, { ...tab, workspaceMode: tab.workspaceMode ?? 'sessions' }) === 'tile')
        {requestComposerFocus(target)}
    }
  }
}

interface Recent {
  at: number
  owner: string
  origin: string
  draft?: AppshotDraft
}
let recent: Recent | undefined

export function trackAppshotChat(scope: ComposerScope, surface: string, key: string, visible: boolean) {
  const interact = (event: Event) => {
    const root =
      event.target instanceof Element ? event.target.closest<HTMLElement>('[data-composer-surface-id]') : null
    if (visible && root?.dataset.composerSurfaceId === surface) {
      recent = { at: Date.now(), owner: ownerKey(scope), origin: key }
    }
  }
  mounted.set(scope.target, scope.attachments)
  mountEpoch += 1
  const events = ['pointerdown', 'keydown', 'wheel']
  for (const name of events) {document.addEventListener(name, interact, { capture: true, passive: true })}
  return () => {
    if (mounted.get(scope.target) === scope.attachments) {mounted.delete(scope.target)}
    for (const name of events) {document.removeEventListener(name, interact, true)}
  }
}

function ownerOf(scope: ComposerScope) {
  return scope.connectionId && scope.profile
    ? { connectionId: scope.connectionId, profile: scope.profile }
    : $focusedAgentOwner.get()
}
const ownerKey = (scope: ComposerScope) =>
  JSON.stringify([ownerOf(scope), $workspaceMode.get(), $workspaceOwnerKey.get()])

/** Snapshot intent at the gesture, not after a potentially long consent dialog. */
export function planAppshot(route: AppshotRoute, scope: ComposerScope, origin: string) {
  const owner = ownerKey(scope)
  const agent = ownerOf(scope)
  const bot = $workspaceMode.get() === 'bots'
  const botTarget = $workspaceNewSessionTarget.get()
  const workspaceOwnerKey = $workspaceOwnerKey.get()
  const previous =
    recent?.owner === owner && recent.origin === origin && Date.now() - recent.at < 60_000 ? recent : undefined
  const reuse = route.destination === 'auto' ? previous : undefined
  const fresh = route.destination === 'new' || (route.destination === 'auto' && !reuse)
  return {
    current: () => owner === ownerKey(scope),
    resolve: async (): Promise<AppshotDraft | undefined> => {
      // Checked here, after consent: a reused draft whose tab closed meanwhile gets a new
      // draft instead of an approved capture dropped as "context changed".
      if (!fresh && (!reuse?.draft || reuse.draft.current())) {return reuse?.draft}
      if (!createTab || !agent || owner !== ownerKey(scope)) {throw new Error('No current draft owner')}
      if (bot && (botTarget?.kind !== 'route' || !workspaceOwnerKey)) {throw new Error('No bot draft owner')}
      const route = bot && botTarget?.kind === 'route' ? botTarget.route : agent
      let draft: AppshotDraft | undefined
      await createTab('center', {
        listed: false,
        route,
        profile: route.profile,
        ...(bot && workspaceOwnerKey
          ? { workspaceScope: { ownerRoute: route, workspaceMode: 'bots', workspaceOwnerKey } }
          : {}),
        onBackgroundDraft: (stored, runtime) => {
          draft = draftFor(stored, runtime)
        }
      })
      if (!draft) {throw new Error('Could not create draft')}
      return draft
    },
    remember: (draft?: AppshotDraft) => {
      recent = { at: Date.now(), owner, origin, draft }
    }
  }
}
