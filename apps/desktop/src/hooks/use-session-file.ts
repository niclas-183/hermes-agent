import { LOCAL_CONNECTION_ID } from '@hermes/shared'
import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'

import { $apiRequestScope, sessionFileOwnerScope } from '@/api/client'
import { useComposerScope } from '@/app/chat/composer/scope'
import { useSessionView } from '@/app/chat/session-view'
import {
  DesktopFileMissingError,
  desktopFsOpensHere,
  desktopFsRequestRouteKey,
  type DesktopFsSessionScope
} from '@/lib/desktop-fs'
import { isFileNotFoundAnswer } from '@/lib/gateway-rpc'
import type { LruCache } from '@/lib/lru-cache'
import { deferNetworkPreview, isSessionRelativePath } from '@/lib/media'
import { useStoreSelector, useStoresSelector } from '@/lib/use-session-slice'
import {
  $connection,
  $cronSessions,
  $gatewayState,
  $messagingSessions,
  $sessionOwnerHintsVersion,
  $sessions,
  $unlistedSessionOwnerRows
} from '@/store/session'
import { $sessionTiles } from '@/store/session-states'

// What a route is made of: the window's own connection, and for a chat whose scope names no owner,
// everything `sessionFileOwnerScope` looks one up in.
const WINDOW_STORES = [$connection, $apiRequestScope]

const OWNER_STORES = [
  ...WINDOW_STORES,
  $sessionTiles,
  $sessionOwnerHintsVersion,
  $sessions,
  $cronSessions,
  $messagingSessions,
  $unlistedSessionOwnerRows
]

/** Whose file a transcript's `path` is: its composer scope's owner, else the one known for its session,
 *  else the window's. The session goes along only with a path nothing else can resolve: a gateway
 *  answers 404 for a session it has not stored yet, whatever the path. */
function useSessionFileRoute(path: string) {
  const { connectionId, profile, profileOnly } = useComposerScope()
  const view = useSessionView()
  const storedId = useStore(view.$storedId)
  const runtimeId = useStore(view.$runtimeId)
  const sessionId = storedId || runtimeId || ''
  const isScoped = Boolean(connectionId || profile)
  const relative = isSessionRelativePath(path)

  const scope = (): DesktopFsSessionScope => {
    const known = isScoped ? null : sessionFileOwnerScope(sessionId)

    // `sessionFileOwnerScope` leaves out the connection requests already go to. It is named here: right
    // after a switch `$connection` can still describe this computer, and the read would go to its disk.
    const owner = isScoped
      ? { connectionId: (!profileOnly && connectionId) || undefined, profile: profile || undefined }
      : known
        ? { connectionId: $apiRequestScope.get().connectionId || undefined, ...known }
        : undefined

    return { byProfile: isScoped && profileOnly, owner, sessionId: owner && relative ? sessionId : undefined }
  }

  const routeKey = () => {
    const current = scope()

    // Asked by profile, it is the same gateway whichever one is in front.
    const route = current.byProfile
      ? ['profile', connectionId, profile]
      : desktopFsRequestRouteKey({ sessionScope: current })

    return JSON.stringify([route, current.sessionId ?? '', path])
  }

  const stores = isScoped ? WINDOW_STORES : OWNER_STORES

  return {
    // A network share is not opened from this computer unasked (silent SMB auth). Asked by profile, it might be.
    deferred: useStoresSelector(stores, () => {
      const current = scope()

      return deferNetworkPreview(path) && (Boolean(current.byProfile) || desktopFsOpensHere(current))
    }),
    key: useStoresSelector(stores, routeKey),
    routeKey,
    scope
  }
}

/** For a read about to be sent: whether an error it ends in means the file is gone, not just out of reach.
 *  This computer's word counts once the window is known to be on it, and a relative path is only found
 *  or missing in its session. */
function goneCheck(path: string, scope: DesktopFsSessionScope): (error: unknown) => boolean {
  const relative = isSessionRelativePath(path)
  const requestConnection = $apiRequestScope.get().connectionId || LOCAL_CONNECTION_ID
  const isWindowHere = $connection.get() !== null && requestConnection === LOCAL_CONNECTION_ID

  return error =>
    error instanceof DesktopFileMissingError
      ? isWindowHere && !relative
      : isFileNotFoundAnswer(error) && (!relative || Boolean(scope.sessionId))
}

interface SessionFileState<T> {
  /** Why the last read has no value: the file is `gone`, or its owner gave no such answer (`unknown`). */
  failure?: 'gone' | 'unknown'
  key: string
  path: string
  value?: T
}

/**
 * A file of this transcript, read through whatever owns the chat. Until it succeeds the read runs again
 * when its route changes, the window's connection arrives or changes, or the gateway opens. `path` is
 * empty for nothing to read; `answers` keeps what was read across mounts, never a failure. `isWanted`
 * tells a read whether its result is still waited for.
 */
export function useSessionFile<T>(
  path: string,
  read: (path: string, scope: DesktopFsSessionScope, isWanted: () => boolean) => Promise<T>,
  answers?: LruCache<string, T>
): { deferred: boolean; failure?: 'gone' | 'unknown'; value?: T } {
  const { deferred, key, ...route } = useSessionFileRoute(path)
  const hasConnection = useStoreSelector($connection, connection => connection !== null)
  const [state, setState] = useState<SessionFileState<T>>(() => ({ key, path, value: answers?.get(key) }))

  // A reconnect drops the window's descriptor for a moment: that says nothing about the chat's owner.
  const isCurrent = state.path === path && (state.key === key || !hasConnection)
  const isSettled = isCurrent && (state.value !== undefined || state.key !== key)

  // Through a ref: `key` says when the route changed, its functions are new each render.
  const routeRef = useRef(route)
  routeRef.current = route

  useEffect(() => {
    if (!path || deferred || isSettled) {
      return
    }

    const known = answers?.get(key)

    if (known !== undefined) {
      setState({ key, path, value: known })

      return
    }

    let alive = true
    let reading = false
    let retry = false

    const load = async (): Promise<void> => {
      // The stores move before the render that brings the new key, and its own read.
      if (!alive || routeRef.current.routeKey() !== key) {
        return
      }

      const scope = routeRef.current.scope()
      const isGone = goneCheck(path, scope)
      reading = true
      retry = false

      try {
        const value = await read(path, scope, () => alive)
        answers?.set(key, value)

        if (alive) {
          setState({ key, path, value })
        }
      } catch (error) {
        reading = false

        if (retry) {
          return load()
        }

        if (alive) {
          const failure = isGone(error) ? 'gone' : 'unknown'
          // A gateway that is only out of reach now does not take back that the file is gone.
          setState(last => (last.key === key && last.failure === 'gone' ? last : { failure, key, path }))
        }
      }
    }

    const again = () => {
      if (reading) {
        retry = true
      } else {
        void load()
      }
    }

    void load()

    const stops = [
      $connection.listen(connection => connection && again()),
      $gatewayState.listen(gatewayState => gatewayState === 'open' && again())
    ]

    return () => {
      alive = false
      stops.forEach(stop => stop())
    }
  }, [answers, deferred, isSettled, key, path, read])

  return {
    deferred: deferred && !isSettled,
    failure: isCurrent ? state.failure : undefined,
    // Another path is the same file under its stored name: the one in hand stands in until that is read.
    value: isCurrent || state.path !== path ? state.value : undefined
  }
}
