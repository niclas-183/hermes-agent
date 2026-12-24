import { useStore } from '@nanostores/react'
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import type { PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PaneVisibleContext } from '@/components/pane-shell/pane-visibility'
import { I18nProvider } from '@/i18n'
import { en } from '@/i18n/en'
import { BARE_APPSHOT, formatAppshotText, parseAppshotText } from '@/lib/appshot-context'
import { type ComposerAttachmentScope, createComposerAttachmentScope, takeSessionDraft } from '@/store/composer'
import { $activeGatewayRoute } from '@/store/gateway'
import { $notifications } from '@/store/notifications'
import type * as SessionStatesModule from '@/store/session-states'
import { $sessionTiles } from '@/store/session-states'

import type { ScreenshotApi, ScreenshotStatus } from '../../../../../electron/command-screenshot-types'
import { appshotCopy } from '../../../settings/appshot-copy'
import type { ImageBlobOptions, PastedTextOptions } from '../../hooks/use-composer-actions'
import { registerAppshotDraftCreator } from '../appshot-destination'
import type * as MotionModule from '../appshot-motion'
import { APPSHOT_HOLD_CAP_MS } from '../appshot-motion'
import { $appshotEntries, $readingAppshots, type AppshotEntry } from '../appshot-presence'
import { AttachmentList } from '../attachments'
import { markActiveComposer } from '../focus'
import { ComposerScopeProvider, ComposerSurfaceProvider, MAIN_COMPOSER_SCOPE } from '../scope'

import { APPSHOT_GESTURE_MS, useComposerScreenshot } from './use-composer-screenshot'

// The chip's DOM half of the capture motion is its own module (appshot-motion.test.ts). Here the
// person's motion setting and the thumbnail's measurement are the seams; the hold, the settle and the
// fade are the real ones, watched.
const motion = vi.hoisted(() => ({
  allowed: true,
  findAppshotThumb: vi.fn(async (_id: string): Promise<DOMRect | null> => new DOMRect(40, 600, 52, 32)),
  settleAppshot: vi.fn<(id: string, landsInMs: number) => void>(),
  fadeInAppshot: vi.fn<(id: string) => void>()
}))

vi.mock('../appshot-motion', async importOriginal => {
  const actual = await importOriginal<typeof MotionModule>()
  motion.settleAppshot.mockImplementation(actual.settleAppshot)
  motion.fadeInAppshot.mockImplementation(actual.fadeInAppshot)

  return {
    ...actual,
    appshotMotion: () => motion.allowed,
    findAppshotThumb: motion.findAppshotThumb,
    settleAppshot: motion.settleAppshot,
    fadeInAppshot: motion.fadeInAppshot
  }
})

// The click itself is WebAudio (shutter-sound.test.ts); here only when it plays.
const shutter = vi.hoisted(() => ({ play: vi.fn<() => void>() }))

vi.mock('@/lib/shutter-sound', () => ({ playShutterSound: shutter.play }))

// Revealing a draft is the seam where the app hides (or unmounts) the composer a gesture began in.
const reveal = vi.hoisted(() => ({ focusOpenSession: vi.fn<typeof SessionStatesModule.focusOpenSession>() }))

vi.mock('@/store/session-states', async importOriginal => {
  const actual = await importOriginal<typeof SessionStatesModule>()
  reveal.focusOpenSession.mockImplementation(actual.focusOpenSession)

  return { ...actual, focusOpenSession: reveal.focusOpenSession }
})

const listeners = new Set<Parameters<ScreenshotApi['onRequest']>[0]>()
const statusListeners = new Set<(status: ScreenshotStatus) => void>()
const logLine = vi.fn<(line: string) => void>()
const present = vi.fn<ScreenshotApi['present']>().mockResolvedValue('front')
const land = vi.fn<ScreenshotApi['land']>().mockResolvedValue({ landsInMs: 230 })
const capture = vi.fn<ScreenshotApi['capture']>()
const captureText = vi.fn<ScreenshotApi['captureText']>()
const onAttach = vi.fn(
  async (_blob: Blob, isCurrent?: () => boolean, _options?: ImageBlobOptions) => isCurrent?.() ?? true
)

const onAttachText = vi.fn(
  async (
    _text: string,
    options?: PastedTextOptions
  ) => options?.isCurrent?.() ?? true
)

const copy = en.settings.screenshot
const THUMB = 'data:image/png;base64,dGh1bWI='
const png = new Uint8Array([1])
const notepad = { app: 'Notepad', process: 'notepad.exe', title: 'notes.txt - Notepad' }

interface MountOptions {
  /** The composer's own agent (a draft is created for it). */
  owner?: boolean
  /** A draft's composer mounts with what was stashed for it. */
  attachments?: ComposerAttachmentScope
  locale?: 'en' | 'de'
}

function mount(target: string, surfaceId: string, key = 'draft-a', { owner, attachments, locale = 'en' }: MountOptions = {}) {
  const scope = {
    ...MAIN_COMPOSER_SCOPE,
    ...(owner ? { connectionId: 'local', profile: 'fixture' } : {}),
    target,
    attachments: attachments ?? createComposerAttachmentScope()
  }

  // The pane's visibility: an inactive tab stays mounted, hidden.
  const $visible = atom(true)

  // What the composer's attachImageBlob does with an appshot screenshot: a chip tagged with its id (and app),
  // in the gesture's destination draft when it has one.
  const attachImage = async (blob: Blob, isCurrent?: () => boolean, options?: ImageBlobOptions) => {
    const attached = await onAttach(blob, isCurrent, options)

    if (attached && options?.appshot) {
      ;(options.destination?.attachments() ?? scope.attachments).add({
        appshot: { ...options.appshot, part: 'image' },
        id: `image:${options.appshot.id}`,
        kind: 'image',
        label: (blob as File).name,
        thumbnailUrl: THUMB
      })
    }

    return attached
  }

  // The draft's chips, as the composer shows them beside the hook.
  const Chips = () => (
    <div
      ref={element => {
        chipList = element
      }}
    >
      <AttachmentList attachments={useStore(scope.attachments.$attachments)} portal />
    </div>
  )

  const Wrapper = ({ children }: PropsWithChildren) => (
    <I18nProvider configClient={null} initialLocale={locale}>
      <PaneVisibleContext.Provider value={useStore($visible)}>
        <ComposerScopeProvider value={scope}>
          <ComposerSurfaceProvider value={surfaceId}>
            <div data-composer-surface-id={surfaceId} data-composer-target={target}>
              {children}
              <Chips />
            </div>
          </ComposerSurfaceProvider>
        </ComposerScopeProvider>
      </PaneVisibleContext.Provider>
    </I18nProvider>
  )

  const hook = renderHook(
    ({ sessionKey }) =>
      useComposerScreenshot({ sessionKey, onAttachImageBlob: attachImage, onAttachPastedText: onAttachText }),
    {
      initialProps: { sessionKey: key },
      wrapper: Wrapper
    }
  )

  return Object.assign(hook, { scope, $visible })
}

type Mounted = ReturnType<typeof mount>

function bridge() {
  // Main answers `disabled` while window text is off (always on macOS).
  captureText.mockResolvedValue({ ok: false, reason: 'disabled' })
  window.hermesDesktop = {
    ...window.hermesDesktop,
    screenshot: {
      getSettings: vi.fn(),
      setEnabled: vi.fn(),
      setChord: vi.fn(),
      setShortcut: vi.fn(),
      recordShortcut: vi.fn(),
      changeOptions: vi.fn(),
      decide: vi.fn(),
      fit: vi.fn(),
      prompt: vi.fn(),
      present,
      land,
      openPermissionSettings: vi.fn(),
      onStatus: callback => {
        statusListeners.add(callback)

        return () => statusListeners.delete(callback)
      },
      capture,
      captureText,
      onRequest: callback => {
        listeners.add(callback)

        return () => listeners.delete(callback)
      }
    } as ScreenshotApi,
    logLine
  }
}

const initialGatewayRoute = $activeGatewayRoute.get()

afterEach(() => {
  cleanup()
  listeners.clear()
  statusListeners.clear()
  $activeGatewayRoute.set(initialGatewayRoute)
  $sessionTiles.set([])
  $notifications.set([])
  captureText.mockReset()
  // Back to its own implementation: one test's stand-in must not decide the next one's outcome.
  onAttachText.mockReset()
  motion.allowed = true
  vi.clearAllMocks()
  delete window.hermesDesktop.screenshot
  delete window.hermesDesktop.logLine
  markActiveComposer('main')
  $appshotEntries.set({})
  $readingAppshots.set({})
})

const fire = (requestId: string) => act(() => listeners.forEach(listener => listener(requestId)))
const forward = { destination: 'current', after: 'forward' } as const

function turnOff() {
  statusListeners.forEach(listener => listener({ enabled: false, state: 'disabled' }))
}

// The mounted draft's chip list (the composer's attachment row, beside the hook).
let chipList: HTMLElement | null = null
const chipRoots = () => [...(chipList?.querySelectorAll<HTMLElement>('[data-slot="composer-attachments"] > *') ?? [])]
const heldRoots = () => chipRoots().filter(root => root.hasAttribute('data-appshot-held'))
// Everything the person can see of the draft's chips: buttons outside a held chip.
const visibleEntries = () => screen.queryAllByRole('button')

/** Every state the one appshot of a test passes through, from now on (undefined: shown as it is). */
function watchEntry() {
  const seen: Array<AppshotEntry | undefined> = []
  const off = $appshotEntries.listen(entries => seen.push(Object.values(entries)[0]))

  return { seen, off }
}

describe('screenshot composer routing', () => {
  it('cancels silently and never presents or attaches a cancelled gesture', async () => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: false, reason: 'cancelled' })
    await act(async () => listeners.forEach(listener => listener('cancel', { destination: 'new', after: 'forward' })))
    expect(capture).toHaveBeenCalledOnce()
    expect(onAttach).not.toHaveBeenCalled()
    expect(present).not.toHaveBeenCalled()
    expect($notifications.get()).toEqual([])
  })

  it("says why nothing was attached, with main's code in the details, and nothing at all for a Cancel", async () => {
    bridge()
    mount('main', 'primary')

    capture.mockResolvedValueOnce({ ok: false, reason: 'cancelled' })
    fire('cancelled')
    await waitFor(() => expect(capture).toHaveBeenCalledOnce())
    await act(async () => undefined)
    expect($notifications.get()).toEqual([])

    capture.mockResolvedValueOnce({ ok: false, reason: 'unavailable', code: 'unidentified' })
    fire('unidentified')
    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({
      kind: 'error',
      title: copy.enabledTitle,
      message: appshotCopy('en').unidentified,
      detail: 'Code: unidentified'
    })
    expect(onAttach).not.toHaveBeenCalled()
    // Main logged it already.
    expect(logLine).not.toHaveBeenCalled()
  })

  it.each([
    // The person's own answer, whatever else happened meanwhile.
    ['cancelled', 'the draft changed', []],
    ['cancelled', 'appshots were turned off', []],
    ['expired', 'the draft changed', [copy.contextChanged]],
    ['expired', 'appshots were turned off', [copy.disabled]]
  ] as const)('says what ended an appshot that comes back %s after %s: %o', async (reason, change, messages) => {
    bridge()
    const hook = mount('main', 'primary')
    const taken = Promise.withResolvers<Awaited<ReturnType<ScreenshotApi['capture']>>>()
    capture.mockReturnValueOnce(taken.promise)
    fire('request')
    act(() => (change === 'the draft changed' ? hook.rerender({ sessionKey: 'draft-b' }) : turnOff()))
    await act(async () => taken.resolve({ ok: false, reason }))

    expect($notifications.get().map(notice => notice.message)).toEqual(messages)
    expect(logLine).not.toHaveBeenCalled()
  })

  it("keeps main's reason for a failed capture when the draft changed too", async () => {
    bridge()
    const hook = mount('main', 'primary')
    const taken = Promise.withResolvers<Awaited<ReturnType<ScreenshotApi['capture']>>>()
    capture.mockReturnValueOnce(taken.promise)
    fire('request')
    act(() => hook.rerender({ sessionKey: 'draft-b' }))
    await act(async () => taken.resolve({ ok: false, reason: 'unavailable', code: 'timeout' }))

    expect($notifications.get().map(({ message }) => message)).toEqual([appshotCopy('en').tooLong])
  })

  // The question's time limit is about the gesture's own, so an answer can come after both.
  it.each([
    [{ ok: false, reason: 'cancelled' }, []],
    [{ ok: false, reason: 'unavailable', code: 'unanswered' }, ['unanswered']],
    [{ ok: false, reason: 'expired' }, ['expired']]
  ] as const)("adds nothing of its own to main's answer once the gesture is stale: %o", async (result, keys) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      bridge()
      mount('main', 'primary')
      const taken = Promise.withResolvers<Awaited<ReturnType<ScreenshotApi['capture']>>>()
      capture.mockReturnValueOnce(taken.promise)
      fire('request')
      await act(() => vi.advanceTimersByTimeAsync(APPSHOT_GESTURE_MS))
      await act(async () => taken.resolve(result))

      expect($notifications.get().map(({ message }) => message)).toEqual(keys.map(key => appshotCopy('en')[key]))
      expect(logLine).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    [
      'no draft could be opened for the picture',
      'no-draft',
      () => registerAppshotDraftCreator(async () => Promise.reject(new Error('Secret title')))
    ],
    [
      'attaching the picture failed',
      'attach-failed',
      () => {
        onAttach.mockResolvedValueOnce(false)

        return draftCreator().off
      }
    ]
  ])('says the picture was taken but not attached when %s, and logs the code it shows', async (_case, code, arrange) => {
    bridge()
    const off = arrange()
    mount('main', 'primary', `failed-${code}`, { owner: true })
    capture.mockResolvedValueOnce({ ok: true, png })

    await act(async () => listeners.forEach(listener => listener('request', { destination: 'new', after: 'forward' })))
    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    off()

    expect($notifications.get()[0]).toMatchObject({ title: copy.enabledTitle, message: appshotCopy('en').notAttached, detail: `Code: ${code}` })
    expect(logLine).toHaveBeenCalledExactlyOnceWith(`[screenshot] appshot capture failed: ${code}`)
    expect(captureText).not.toHaveBeenCalled()
    expect(present).not.toHaveBeenCalled()
  })

  // As Electron hands a file error from main over: the path in it names the app.
  const saveError = (channel: string, problem: string) =>
    new Error(`Error invoking remote method 'hermes:${channel}': Error: ${problem}, open 'C:\\Users\\me\\appshot_secret-app.png'`)

  it.each([
    ['ENOSPC: no space left on device', 'ENOSPC', en.notifications.errors.diskFull, en.notifications.actions.openMaintenance],
    ['EACCES: permission denied', 'EACCES', appshotCopy('en').notAttached, undefined]
  ])('names what kept its picture from being saved, never where: %s', async (problem, errno, message, action) => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Secret App' })
    onAttach.mockImplementationOnce(async (_blob, _isCurrent, options) => {
      options?.onSaveError?.(saveError('saveImageBuffer', problem))

      return false
    })
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({ kind: 'error', title: copy.enabledTitle, message, detail: `Code: attach-failed ${errno}` })
    expect($notifications.get()[0]!.action?.label).toBe(action)
    expect(logLine).toHaveBeenCalledExactlyOnceWith(`[screenshot] appshot capture failed: attach-failed ${errno}`)
  })

  it.each([
    ['ENOSPC: no space left on device', ' ENOSPC', ` ${en.notifications.errors.diskFull}`, en.notifications.actions.openMaintenance],
    ['EACCES: permission denied', ' EACCES', '', undefined],
    ['savePastedText: text is too large (70000000 bytes; limit 67108864).', '', '', undefined]
  ])('names what kept its text from being saved, never where: %s', async (problem, errno, more, action) => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, text: true })
    captureText.mockResolvedValueOnce(notes)
    onAttachText.mockImplementationOnce(async (_text, options) => {
      options?.onSaveError?.(saveError('savePastedText', problem))

      return false
    })
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({ kind: 'info', message: `${appshotCopy('en').textNotAttached}${more}` })
    expect($notifications.get()[0]!.action?.label).toBe(action)
    expect(logLine).toHaveBeenCalledExactlyOnceWith(`[screenshot] appshot text dropped: save-failed${errno}`)
  })

  it('never blames the presentation for an answer about the text it cannot handle', async () => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, text: true })
    captureText.mockResolvedValueOnce({ ok: true } as never)
    await act(async () => listeners.forEach(listener => listener('request', forward)))

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({ kind: 'info', message: appshotCopy('en').textNotAttached })
    expect(logLine).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot text dropped: error')
  })

  it('says the appshot is attached, never that its text is missing, when only its presentation failed', async () => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium' })
    present.mockRejectedValueOnce(new Error('IPC gone'))

    await act(async () => listeners.forEach(listener => listener('request', forward)))
    await waitFor(() => expect($notifications.get()).toHaveLength(1))

    expect($notifications.get()[0]).toMatchObject({ kind: 'info', message: appshotCopy('en').attached })
    expect(logLine).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot presentation failed')
    expect(screen.getByRole('button', { name: /^Appshot from Helium/ })).toBeDefined()
  })

  it('says a sign-in or security window is never captured', async () => {
    bridge()
    mount('main', 'primary')

    capture.mockResolvedValueOnce({ ok: false, reason: 'blocked' })
    fire('system')
    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]!.message).toBe(appshotCopy('en').blockedWindow)
    expect(onAttach).not.toHaveBeenCalled()
    expect(present).not.toHaveBeenCalled()
  })

  it('after an allowed prompt, names the app that was no longer in front and what to do', async () => {
    bridge()
    mount('main', 'primary')

    capture.mockResolvedValueOnce({ ok: false, reason: 'not-in-front', app: 'signal.exe' })
    fire('moved')
    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    const { message } = $notifications.get()[0]!
    expect(message).toBe(appshotCopy('en').notInFront('Signal'))
    expect(onAttach).not.toHaveBeenCalled()
    expect(present).not.toHaveBeenCalled()
  })

  it.each([
    ['en', { app: 'Signal', hint: 'signal' }, 'Signal blocks screenshots of its own window, so nothing was attached. To allow it, turn off “Screen security” in Signal’s Privacy settings.'],
    ['en', { app: 'KeePassXC' }, 'KeePassXC blocks screenshots of its own window, so nothing was attached.'],
    ['de', { app: 'Signal', hint: 'signal' }, 'Signal blockiert Screenshots des eigenen Fensters, daher wurde nichts angehängt. Um es zu erlauben, deaktivieren Sie „Bildschirmschutz“ in den Datenschutz-Einstellungen von Signal.'],
    ['de', { app: 'KeePassXC' }, 'KeePassXC blockiert Screenshots des eigenen Fensters, daher wurde nichts angehängt.']
  ] as const)('says that the app itself blocks screenshots, and how to allow it where Hermes knows (%s, %o)', async (locale, failure, message) => {
    bridge()
    mount('main', 'primary', 'draft-a', { locale })

    capture.mockResolvedValueOnce({ ok: false, reason: 'protected', ...failure })
    fire('protected')
    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]!.message).toBe(message)
    expect(onAttach).not.toHaveBeenCalled()
    expect(present).not.toHaveBeenCalled()
  })

  it('attaches the image and presents it before a slow read, which keeps its links with the draft', async () => {
    bridge()
    mount('main', 'primary')
    const pending = Promise.withResolvers<Awaited<ReturnType<ScreenshotApi['captureText']>>>()
    capture.mockResolvedValueOnce({ ok: true, png, text: true })
    captureText.mockReturnValueOnce(pending.promise)
    await act(async () => listeners.forEach(listener => listener('request', { destination: 'current', after: 'background' })))
    expect(onAttach).toHaveBeenCalledOnce()
    expect(present).toHaveBeenCalledExactlyOnceWith('request', true)
    expect(captureText).toHaveBeenCalledOnce()
    expect(onAttachText).not.toHaveBeenCalled()

    const links = [{ name: 'Docs', url: 'https://example.test/' }]
    await act(async () => pending.resolve({ ok: true, context: notepad, text: 'Notes', redactions: 0, truncated: false, links }))
    expect(parseAppshotText(onAttachText.mock.calls[0]![0])?.links).toEqual(links)
    expect(present).toHaveBeenCalledOnce()
  })

  it('holds the chip from its first render until the copy lands, then settles it: nothing visible before', async () => {
    bridge()
    const hook = mount('main', 'primary')
    const landing = Promise.withResolvers<Awaited<ReturnType<ScreenshotApi['land']>>>()
    const attached = Promise.withResolvers<boolean>()
    let entryAtAttach: AppshotEntry | undefined
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium', text: true })
    land.mockReturnValueOnce(landing.promise)
    onAttach.mockImplementationOnce(async (_blob, _isCurrent, options) => {
      entryAtAttach = $appshotEntries.get()[options!.appshot!.id]
      expect(chipRoots()).toEqual([])

      return attached.promise
    })

    await act(async () => listeners.forEach(listener => listener('request', forward)))
    await waitFor(() => expect(onAttach).toHaveBeenCalledOnce())
    const id = onAttach.mock.calls[0]![2]!.appshot!.id
    // Held before the image is in the draft, so the chip's first render is already invisible.
    expect(entryAtAttach).toBe('held')

    await act(async () => attached.resolve(true))
    expect(hook.scope.attachments.$attachments.get()[0]!.appshot).toMatchObject({ id, part: 'image', app: 'Helium' })
    await waitFor(() => expect(land).toHaveBeenCalledOnce())
    expect(chipRoots()).toHaveLength(1)
    expect(heldRoots()).toEqual(chipRoots())
    expect(visibleEntries()).toEqual([])
    expect(chipRoots()[0]!.dataset.appshotId).toBe(id)
    expect(motion.settleAppshot).not.toHaveBeenCalled()
    expect(motion.fadeInAppshot).not.toHaveBeenCalled()

    await act(async () => landing.resolve({ landsInMs: 0 }))
    expect(motion.settleAppshot).toHaveBeenCalledExactlyOnceWith(id, 0)
    await waitFor(() => expect(heldRoots()).toEqual([]))
    expect(screen.getByRole('button', { name: /^Appshot from Helium/ })).toBeDefined()
    expect(screen.queryByRole('button', { name: /^Preview/ })).toBeNull()
    expect(motion.fadeInAppshot).not.toHaveBeenCalled()
  })

  it.each([
    ['Stay in background is chosen', { after: 'background' as const, presented: 'background' as const }, false],
    ['the person asks for reduced motion', { reduced: true }, false],
    ['Windows kept Hermes behind', { presented: 'background' as const }, true],
    ['nothing was presented', { presented: false as const }, true],
    ['main refuses the landing', { landing: null }, true]
  ])('shows the chip without waiting when %s', async (_case, arrange, held) => {
    bridge()
    motion.allowed = !('reduced' in arrange)
    if ('presented' in arrange) {present.mockResolvedValueOnce(arrange.presented)}
    if ('landing' in arrange) {land.mockResolvedValueOnce(arrange.landing)}
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium' })
    const entries = watchEntry()

    await act(async () => listeners.forEach(listener => listener('request', { ...forward, ...('after' in arrange ? { after: arrange.after } : {}) })))
    await waitFor(() => expect(present).toHaveBeenCalledOnce())
    const id = onAttach.mock.calls[0]![2]!.appshot?.id
    await waitFor(() => expect(motion.fadeInAppshot).toHaveBeenCalledExactlyOnceWith(id))
    entries.off()

    // Held only while a landing could still come; then shown, never left hidden.
    expect(entries.seen.includes('held')).toBe(held)
    expect(entries.seen.at(-1)).toBeUndefined()
    expect(heldRoots()).toEqual([])
    expect(screen.getByRole('button', { name: /^Appshot from Helium/ })).toBeDefined()
    expect(motion.settleAppshot).not.toHaveBeenCalled()
  })

  it('shows a held chip by itself after the safety cap when no landing ever comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      bridge()
      mount('main', 'primary')
      capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium' })
      present.mockReturnValueOnce(new Promise(() => undefined))
      await act(async () => listeners.forEach(listener => listener('request', forward)))
      await act(() => vi.advanceTimersByTimeAsync(0))

      expect(present).toHaveBeenCalledOnce()
      expect(chipRoots()).toHaveLength(1)
      expect(heldRoots()).toEqual(chipRoots())

      await act(() => vi.advanceTimersByTimeAsync(APPSHOT_HOLD_CAP_MS - 1))
      expect(heldRoots()).toHaveLength(1)

      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(heldRoots()).toEqual([])
      expect(screen.getByRole('button', { name: /^Appshot from Helium/ })).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })
  it.each([
    ['chosen', 'background'],
    ['fallen back to, because Windows kept Hermes behind', 'forward']
  ] as const)('says the appshot was attached, with its Open action, when the background is %s', async (_case, after) => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png: new Uint8Array([1]) })
    present.mockResolvedValueOnce('background')
    await act(async () => listeners.forEach(listener => listener('request', { destination: 'current', after })))

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect(present).toHaveBeenCalledExactlyOnceWith('request', true)
    // Nothing to land on: Hermes stays behind.
    expect(land).not.toHaveBeenCalled()
    expect($notifications.get()[0]).toMatchObject({
      kind: 'info',
      message: appshotCopy('en').attached,
      action: { label: appshotCopy('en').open }
    })
  })

  it('says nothing when Hermes came to the front, or when nothing was presented', async () => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })

    for (const presented of ['front', false] as const) {
      present.mockResolvedValueOnce(presented)
      await act(async () => listeners.forEach(listener => listener(`request-${presented}`, { destination: 'current', after: 'forward' })))
      await waitFor(() => expect(present).toHaveBeenLastCalledWith(`request-${presented}`, true))
    }

    await act(async () => undefined)
    expect($notifications.get()).toEqual([])
  })

  it('lands the chip under the overlay when Hermes came to the front with motion', async () => {
    bridge()
    const hook = mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png: new Uint8Array([1]) })
    await act(async () => listeners.forEach(listener => listener('request', { destination: 'current', after: 'forward' })))

    await waitFor(() => expect(motion.settleAppshot).toHaveBeenCalledOnce())
    const id = hook.scope.attachments.$attachments.get()[0]!.appshot!.id
    expect(present).toHaveBeenCalledExactlyOnceWith('request', true)
    expect(motion.findAppshotThumb).toHaveBeenCalledExactlyOnceWith(id)
    expect(land).toHaveBeenCalledExactlyOnceWith('request', { x: 40, y: 600, width: 52, height: 32 })
    expect(motion.settleAppshot).toHaveBeenCalledExactlyOnceWith(id, 230)
    expect(motion.fadeInAppshot).not.toHaveBeenCalled()
  })

  it.each([
    ['main refuses the landing', () => land.mockResolvedValueOnce(null)],
    ['the landing fails', () => land.mockRejectedValueOnce(new Error('gone'))],
    ['the thumbnail never showed', () => motion.findAppshotThumb.mockResolvedValueOnce(null)]
  ])('only fades the chip in when %s', async (_case, arrange) => {
    bridge()
    arrange()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png: new Uint8Array([1]) })
    await act(async () => listeners.forEach(listener => listener('request', { destination: 'current', after: 'forward' })))

    await waitFor(() => expect(motion.fadeInAppshot).toHaveBeenCalledOnce())
    expect(motion.settleAppshot).not.toHaveBeenCalled()
    expect($notifications.get()).toEqual([])
  })

  it('under reduced motion asks main for no overlay, never lands, and only fades the chip in', async () => {
    bridge()
    motion.allowed = false
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png: new Uint8Array([1]) })
    await act(async () => listeners.forEach(listener => listener('request', { destination: 'current', after: 'forward' })))

    await waitFor(() => expect(motion.fadeInAppshot).toHaveBeenCalledOnce())
    // Asked with the capture: main plays the overlay when the image is ready, not at `present`.
    expect(capture).toHaveBeenCalledExactlyOnceWith('request', false)
    expect(present).toHaveBeenCalledExactlyOnceWith('request', false)
    expect(motion.findAppshotThumb).not.toHaveBeenCalled()
    expect(land).not.toHaveBeenCalled()
    expect(motion.settleAppshot).not.toHaveBeenCalled()
  })

  it('attaches once to the active split composer even without document focus, preserving its draft', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1, 2, 3]) })
    mount('main', 'primary')
    mount('tile:second', 'second')
    markActiveComposer('tile:second')
    expect(document.hasFocus()).toBe(false)
    act(() => listeners.forEach(listener => listener('gesture')))
    await waitFor(() => expect(onAttach).toHaveBeenCalledTimes(1))
    expect(capture).toHaveBeenCalledExactlyOnceWith('gesture', true)
    expect(onAttach.mock.calls[0]![0].type).toBe('image/png')
  })

  it('rejects a late screenshot after a draft round trip and invalidates the image-write continuation', async () => {
    bridge()
    let finish!: (value: Awaited<ReturnType<ScreenshotApi['capture']>>) => void
    capture.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve
        })
    )
    const hook = mount('main', 'primary')
    act(() => listeners.forEach(listener => listener('first')))
    hook.rerender({ sessionKey: 'draft-b' })
    hook.rerender({ sessionKey: 'draft-a' })
    await act(async () => finish({ ok: true, png: new Uint8Array([1]) }))
    expect(onAttach).not.toHaveBeenCalled()

    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    let isCurrent!: () => boolean
    onAttach.mockImplementation(async (_blob, guard) => {
      isCurrent = guard!

      return true
    })
    act(() => listeners.forEach(listener => listener('second')))
    await waitFor(() => expect(onAttach).toHaveBeenCalledOnce())
    expect(isCurrent()).toBe(true)
    hook.rerender({ sessionKey: 'draft-b' })
    expect(isCurrent()).toBe(false)
  })
})

describe('the shutter click', () => {
  it.each([
    ['Windows, bringing Hermes forward', { route: forward }],
    ['Windows, staying in the background', { route: { destination: 'current', after: 'background' } as const, presented: 'background' as const }],
    ['Windows, with motion off', { route: forward, still: true }],
    ['macOS, whose request names no route', {}]
  ])('plays once, before the picture is attached, for a taken appshot (%s)', async (_case, arrange) => {
    bridge()
    motion.allowed = !('still' in arrange)
    if ('presented' in arrange) {present.mockResolvedValueOnce(arrange.presented)}
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium' })

    await act(async () => listeners.forEach(listener => listener('request', 'route' in arrange ? arrange.route : undefined)))
    await waitFor(() => expect(onAttach).toHaveBeenCalledOnce())
    await act(async () => undefined)

    expect(shutter.play).toHaveBeenCalledOnce()
    expect(shutter.play.mock.invocationCallOrder[0]).toBeLessThan(onAttach.mock.invocationCallOrder[0]!)
  })

  it.each([
    // Declining the sensitive-app prompt answers `cancelled`.
    ['the sensitive-app prompt was declined', { ok: false, reason: 'cancelled' }],
    ['main lost the window', { ok: false, reason: 'unavailable' }],
    ['the app left the front after Allow', { ok: false, reason: 'not-in-front', app: 'signal.exe' }],
    ['Windows owns the window', { ok: false, reason: 'blocked' }],
    ['the app blocks screenshots', { ok: false, reason: 'protected', app: 'Signal', hint: 'signal' }],
    ['the gesture expired', { ok: false, reason: 'expired' }],
    ['screen recording is not allowed', { ok: false, reason: 'screen-permission' }]
  ] as const)('stays silent when nothing was taken because %s', async (_case, result) => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce(result)

    await act(async () => listeners.forEach(listener => listener('request', forward)))
    await waitFor(() => expect(capture).toHaveBeenCalledOnce())
    await act(async () => undefined)

    expect(shutter.play).not.toHaveBeenCalled()
  })

  it('stays silent when the capture throws', async () => {
    bridge()
    mount('main', 'primary')
    capture.mockRejectedValueOnce(new Error('IPC gone'))

    fire('request')
    await waitFor(() => expect($notifications.get()).toHaveLength(1))

    expect($notifications.get()[0]).toMatchObject({ message: copy.captureFailed, detail: 'Code: ipc-failed' })
    // Never the error itself: it could quote anything.
    expect(logLine).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot capture failed: ipc-failed')
    expect(shutter.play).not.toHaveBeenCalled()
  })

  it.each([
    ['the draft changed', (hook: Mounted) => hook.rerender({ sessionKey: 'draft-b' }), copy.contextChanged],
    ['the gateway route changed', () => $activeGatewayRoute.set('another-profile'), copy.contextChanged],
    ['appshots were turned off', () => statusListeners.forEach(listener => listener({ enabled: false, state: 'disabled' })), copy.disabled]
  ])('stays silent for a picture that arrives after %s', async (_case, change, message) => {
    bridge()
    const hook = mount('main', 'primary')
    const taken = Promise.withResolvers<Awaited<ReturnType<ScreenshotApi['capture']>>>()
    capture.mockReturnValueOnce(taken.promise)

    fire('request')
    act(() => change(hook))
    await act(async () => taken.resolve({ ok: true, png }))

    expect($notifications.get().map(notice => notice.message)).toEqual([message])
    expect(onAttach).not.toHaveBeenCalled()
    expect(shutter.play).not.toHaveBeenCalled()
  })
})

describe('screenshot window text', () => {
  it('attaches the window text, headed by its window context, as a labelled file after the image', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    captureText.mockResolvedValue({ ok: true, context: notepad, text: 'meeting notes', truncated: false, redactions: 0 })
    mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    expect(captureText).toHaveBeenCalledExactlyOnceWith('gesture')
    expect(onAttach.mock.invocationCallOrder[0]).toBeLessThan(onAttachText.mock.invocationCallOrder[0]!)
    const [text, options] = onAttachText.mock.calls[0]!
    expect(parseAppshotText(text)).toEqual({ context: { app: 'Notepad', title: 'notes.txt - Notepad' }, text: 'meeting notes', truncated: false })
    expect(options).toMatchObject({ name: 'Notepad', label: copy.textAttachmentLabel.replace('{app}', 'Notepad') })
    expect(options?.isCurrent?.()).toBe(true)
    expect($notifications.get()).toEqual([])
  })

  it('carries the redaction count main reported into the header and the appshot tag', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    const read = { context: notepad, text: 'token «redacted:github-token»', truncated: false, redactions: 2 }
    captureText.mockResolvedValue({ ok: true, ...read })
    mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    const [text, options] = onAttachText.mock.calls[0]!
    expect(text).toContain('\nNote: 2 credential-like values were redacted.\n')
    expect(parseAppshotText(text)).toEqual({ ...read, context: { app: 'Notepad', title: 'notes.txt - Notepad' } })
    expect(options?.appshot).toMatchObject({ read })
  })

  it('still attaches the window context when the app exposed no text', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    const helium = { app: 'Helium', process: 'helium.exe', title: 'YouTube - Helium', url: 'youtube.com/watch?v=abc' }
    captureText.mockResolvedValue({ ok: true, context: helium, text: '', truncated: false, redactions: 0 })
    mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    const [text] = onAttachText.mock.calls[0]!
    expect(parseAppshotText(text)).toEqual({ context: { app: 'Helium', title: 'YouTube - Helium', url: 'youtube.com/watch?v=abc' }, text: '', truncated: false })
    expect(text).toContain('URL: youtube.com/watch?v=abc')
    expect($notifications.get()).toEqual([])
  })

  it.each([
    ['a password manager', 'KeePassXC', 'keepassxc.exe'],
    ['a messenger allowed for its picture and name', 'Signal', 'signal.exe']
  ])('tells the model the app name of %s and nothing else, with no notice about missing text', async (_case, app, process) => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]), app })
    const context = { app, process, title: '' }
    captureText.mockResolvedValue({ ok: true, context, text: '', truncated: false, redactions: 0, infoOnly: true })
    mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    const read = parseAppshotText(onAttachText.mock.calls[0]![0])
    expect(read).toEqual({ context: { app, title: '' }, text: '', truncated: false })
    expect(onAttachText.mock.calls[0]![0]).not.toContain('not available')
    await act(async () => undefined)
    expect($notifications.get()).toEqual([])
  })

  // A sensitive site only the page's own address showed: the text was promised, then withheld.
  it.each([
    ['only the app name', { app: 'Helium', process: 'helium.exe', title: '' }],
    ['title and address', { app: 'Helium', process: 'helium.exe', title: 'general', url: 'https://discord.com/channels/1' }]
  ])('tells the person, not the model, that text was withheld and %s is left', async (_case, context) => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]), app: 'Helium', text: true })
    captureText.mockResolvedValue({ ok: true, context, text: '', truncated: false, redactions: 0, infoOnly: true, notice: 'unavailable' })
    mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({ kind: 'info', message: copy.textUnavailable })
    expect(onAttachText).toHaveBeenCalledOnce()
    expect(onAttachText.mock.calls[0]![0]).toContain('App: Helium')
    expect(onAttachText.mock.calls[0]![0]).not.toMatch(/not available|fetched/)
  })

  it('says why withheld text is missing when the settings changed meanwhile', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]), app: 'Helium', text: true })
    const context = { app: 'Helium', process: 'helium.exe', title: '' }
    onAttachText.mockImplementationOnce(async () => {
      statusListeners.forEach(listener => listener({ enabled: false } as ScreenshotStatus))

      return false
    })
    captureText.mockResolvedValue({ ok: true, context, text: '', truncated: false, redactions: 0, infoOnly: true, notice: 'unavailable' })
    mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]!.message).toBe(appshotCopy('en').textContextChanged)
  })

  it.each([
    ['a messaging chat takes no file', async (options?: { onMessagingChat?: () => void }) => (options?.onMessagingChat?.(), true)],
    ['its file could not be saved', async () => false]
  ])("never talks about window text when a password manager's app name is not attached because %s", async (_case, attach) => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]), app: 'KeePassXC' })
    const context = { app: 'KeePassXC', process: 'keepassxc.exe', title: '' }
    captureText.mockResolvedValueOnce({ ok: true, context, text: '', truncated: false, redactions: 0, infoOnly: true })
    onAttachText.mockImplementation((_text, options) => attach(options))
    mount('main', 'primary')
    fire('minimal')
    await waitFor(() => expect(parseAppshotText(onAttachText.mock.calls[0]![0])?.context.app).toBe('KeePassXC'))
    await act(async () => undefined)
    expect($notifications.get()).toEqual([])

    // A read that did look at the window still says so.
    captureText.mockResolvedValueOnce({ ok: true, context: notepad, text: '', truncated: false, redactions: 0, infoOnly: true })
    fire('info')
    await waitFor(() => expect($notifications.get()).toHaveLength(1))
  })

  it('puts an app name into the label and notices literally, even one with $ patterns', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    const app = "Evil $' $& $` App"
    captureText.mockResolvedValueOnce({ ok: true, context: { ...notepad, app }, text: 'x', truncated: false, redactions: 0 })
    mount('main', 'primary')
    fire('first')
    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    expect(onAttachText.mock.calls[0]![1]).toMatchObject({ name: app, label: `${app} window text` })

    captureText.mockResolvedValueOnce({ ok: false, reason: 'denied', app })
    fire('second')
    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]!.message).toBe(`${app} is protected, so only the picture was attached.`)
  })

  it('tells a messaging chat that window text cannot be attached there, never that a paste is too large', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    captureText.mockResolvedValue({ ok: true, context: notepad, text: 'x'.repeat(100), truncated: false, redactions: 0 })
    // What attachPastedText does in a messaging chat when the caller passes onMessagingChat.
    onAttachText.mockImplementationOnce(async (_text, options) => {
      options?.onMessagingChat?.()

      return true
    })
    mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({ kind: 'info', message: copy.textMessagingChat })
  })

  it('names an administrator window when only its picture and app info could be attached', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    captureText.mockResolvedValue({ ok: true, context: notepad, text: '', truncated: false, redactions: 0, notice: 'elevated' })
    mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({
      kind: 'info',
      message: 'Notepad runs as administrator, so only the picture and app info were attached.'
    })
  })

  it('never holds the image or the next gesture for a slow text read', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    captureText.mockReturnValue(new Promise(() => undefined))
    mount('main', 'primary')
    fire('first')
    await waitFor(() => expect(onAttach).toHaveBeenCalledOnce())
    await waitFor(() => expect(captureText).toHaveBeenCalledOnce())

    fire('second')
    await waitFor(() => expect(onAttach).toHaveBeenCalledTimes(2))
    expect(capture).toHaveBeenLastCalledWith('second', true)
    expect(onAttachText).not.toHaveBeenCalled()
  })

  it('reads no text when the image was not attached', async () => {
    bridge()
    capture.mockResolvedValue({ ok: false, reason: 'unavailable' })
    mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect(captureText).not.toHaveBeenCalled()
  })

  it('says why no text came for a listed app, a sign-in page or an unreadable window, and nothing otherwise', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    mount('main', 'primary')
    const messages = () => $notifications.get().map(({ kind, message }) => ({ kind, message }))

    captureText.mockResolvedValueOnce({ ok: false, reason: 'denied', app: 'KeePassXC' })
    fire('denied')
    await waitFor(() => expect(messages()).toHaveLength(1))
    expect(messages()[0]).toEqual({ kind: 'info', message: copy.textDenied.replace('{app}', 'KeePassXC') })

    captureText.mockResolvedValueOnce({ ok: false, reason: 'unavailable' })
    fire('unavailable')
    await waitFor(() => expect(messages()).toHaveLength(2))
    expect(messages().map(({ message }) => message)).toContain(copy.textUnavailable)

    // A sign-in page in a browser: the notice is about the window, never blames the browser.
    captureText.mockResolvedValueOnce({ ok: false, reason: 'denied-name' })
    fire('denied-name')
    await waitFor(() => expect(messages()).toHaveLength(3))
    expect(messages().map(({ message }) => message)).toContain(
      'This window looks like a password or sign-in page, so only the picture was attached.'
    )

    captureText.mockResolvedValueOnce({ ok: false, reason: 'disabled' })
    fire('disabled')
    await waitFor(() => expect(captureText).toHaveBeenLastCalledWith('disabled'))

    await act(async () => undefined)
    expect(messages()).toHaveLength(3)
    // Nothing of the window for any of them: each picture is only explained to the agent.
    expect(attachedTexts()).toEqual([BARE_TEXT, BARE_TEXT, BARE_TEXT, BARE_TEXT])
  })

  it('says the window text is coming while main reads it, and stops saying so when the read fails', async () => {
    bridge()
    mount('main', 'primary')
    const read = Promise.withResolvers<Awaited<ReturnType<ScreenshotApi['captureText']>>>()
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium', text: true })
    captureText.mockReturnValueOnce(read.promise)
    fire('gesture')

    await waitFor(() => expect(captureText).toHaveBeenCalledOnce())
    const id = onAttach.mock.calls[0]![2]!.appshot!.id
    expect($readingAppshots.get()[id]).toBe(true)
    expect(screen.getByRole('button', { name: /^Appshot from Helium/ }).textContent).toContain('Reading window text…')

    await act(async () => read.resolve({ ok: false, reason: 'unavailable' }))
    expect($readingAppshots.get()).toEqual({})
    const chip = screen.getByRole('button', { name: /^Appshot from Helium/ })
    expect(chip.textContent).not.toContain('Reading window text…')
    expect(chip.textContent).toContain('Screenshot only')
  })

  it.each([
    ['could not be read', { ok: false, reason: 'unavailable' }, copy.textUnavailable],
    ['belongs to a protected app', { ok: false, reason: 'denied', app: 'KeePassXC' }, copy.textDenied.replace('{app}', 'KeePassXC')],
    ['was dropped by a setting', { ok: false, reason: 'settings-changed' }, appshotCopy('en').textContextChanged]
  ] as const)("keeps why the text is missing in the chip's detail once the notice is gone, when it %s", async (_case, result, why) => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium', text: true })
    captureText.mockResolvedValueOnce(result)
    fire('gesture')
    await waitFor(() => expect($notifications.get().map(({ message }) => message)).toEqual([why]))

    act(() => $notifications.set([]))
    fireEvent.click(screen.getByRole('button', { name: /^Appshot from Helium/ }))
    expect(await screen.findByText(why)).toBeDefined()
  })

  it('says so when the text main began to read is no longer there to fetch', async () => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium', text: true })
    captureText.mockResolvedValueOnce({ ok: false, reason: 'disabled' })
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({ kind: 'info', message: copy.textUnavailable })
  })

  it('names the setting that dropped the text, never a window that could not be read', async () => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium', text: true })
    captureText.mockResolvedValueOnce({ ok: false, reason: 'settings-changed' })
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({ kind: 'info', message: appshotCopy('en').textContextChanged })
  })

  // Nobody was promised window text at this level.
  it.each([
    'a setting dropped it',
    'the window could not be read',
    'main has nothing to hand over',
    'main gave no answer',
    'appshots were turned off',
    'the gesture took too long'
  ] as const)('says nothing about window text when only app info was read and %s', async change => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      bridge()
      const hook = mount('main', 'primary')
      const read = Promise.withResolvers<TextResult>()
      const { scope } = hook
      capture.mockResolvedValueOnce({ ok: true, png, app: 'Notepad', infoOnly: true, text: true })
      captureText.mockReturnValueOnce(read.promise)
      await act(async () => listeners.forEach(listener => listener('gesture')))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(captureText).toHaveBeenCalledOnce()

      if (change === 'appshots were turned off') {act(turnOff)}
      if (change === 'the gesture took too long') {await act(() => vi.advanceTimersByTimeAsync(APPSHOT_GESTURE_MS))}
      const reason = ({ 'a setting dropped it': 'settings-changed', 'the window could not be read': 'unavailable', 'main has nothing to hand over': 'disabled' } as const)[
        change as string
      ]
      await act(async () =>
        change === 'main gave no answer'
          ? read.reject(new Error('IPC gone'))
          : read.resolve(reason ? { ok: false, reason } : { ok: true, context: notepad, text: '', truncated: false, redactions: 0, infoOnly: true })
      )
      expect(attachedTexts()).toEqual([BARE_TEXT])
      expect($notifications.get()).toEqual([])
      expect(scope.attachments.$attachments.get().map(({ appshot }) => appshot)).toEqual([{ id: expect.any(String), part: 'image', app: 'Notepad' }])
      expect($readingAppshots.get()).toEqual({})
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['its file could not be saved', () => onAttachText.mockResolvedValueOnce(false)],
    ['attaching it threw', () => onAttachText.mockRejectedValueOnce(new Error('disk'))]
  ])('says the text could not be attached, never that it could not be read, when %s', async (_case, arrange) => {
    bridge()
    arrange()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, text: true })
    captureText.mockResolvedValueOnce(notes)
    fire('gesture')

    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]).toMatchObject({ kind: 'info', message: appshotCopy('en').textNotAttached })
  })

  it('says nothing about missing text once its picture was removed', async () => {
    bridge()
    const hook = mount('main', 'primary')
    const read = Promise.withResolvers<TextResult>()
    capture.mockResolvedValueOnce({ ok: true, png, text: true })
    captureText.mockReturnValueOnce(read.promise)
    fire('gesture')
    await waitFor(() => expect(captureText).toHaveBeenCalledOnce())

    act(() => hook.scope.attachments.clear())
    await act(async () => read.resolve({ ok: false, reason: 'unavailable' }))
    expect($notifications.get()).toEqual([])
  })

  it('marks text that main could only read in part on its chip', async () => {
    bridge()
    const hook = mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Notepad', text: true })
    captureText.mockResolvedValueOnce({ ok: true, context: notepad, text: 'meeting notes', truncated: false, partial: true, redactions: 0 })
    onAttachText.mockImplementationOnce(attachTextTo(hook.scope.attachments))
    fire('gesture')

    expect((await screen.findByRole('button', { name: /^Appshot from Notepad.*Text incomplete$/ })).textContent).toContain('Text incomplete')
  })

  it('never says the window text is coming when main started no read', async () => {
    bridge()
    mount('main', 'primary')
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium' })
    const reading = vi.fn()
    const off = $readingAppshots.listen(reading)
    fire('gesture')

    await waitFor(() => expect(onAttach).toHaveBeenCalledOnce())
    await act(async () => undefined)
    off()
    expect(reading).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /^Appshot from Helium/ }).textContent).toContain('Screenshot only')
  })

  it('tags the screenshot and its text with one appshot id and capture time, carried in the screenshot file name', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    captureText.mockResolvedValue({ ok: true, context: notepad, text: 'meeting notes', truncated: false, redactions: 0 })
    const hook = mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    const [file, , imageOptions] = onAttach.mock.calls[0]!
    const id = imageOptions?.appshot?.id
    expect(id).toMatch(/^[0-9a-f]{8}$/)
    const stamp = onAttachText.mock.calls[0]![1]?.appshot?.stamp
    expect(stamp).toMatch(/^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d$/)
    expect((file as File).name).toBe(`appshot_${stamp}_${id}.png`)
    expect(onAttachText.mock.calls[0]![1]?.appshot).toEqual({
      id,
      stamp,
      read: { context: notepad, text: 'meeting notes', truncated: false, redactions: 0 }
    })
    expect(hook.scope.attachments.$attachments.get().map(attachment => attachment.appshot?.id)).toEqual([id])

    fire('next')
    await waitFor(() => expect(onAttach).toHaveBeenCalledTimes(2))
    expect(onAttach.mock.calls[1]![2]?.appshot?.id).not.toBe(id)
  })

  it('drops window text whose screenshot was removed before the text arrived', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    let answer!: (value: Awaited<ReturnType<ScreenshotApi['captureText']>>) => void
    captureText.mockImplementation(() => new Promise(resolve => (answer = resolve)))
    const hook = mount('main', 'primary')
    fire('gesture')
    await waitFor(() => expect(captureText).toHaveBeenCalledOnce())

    hook.scope.attachments.clear()
    await act(async () => answer({ ok: true, context: notepad, text: 'meeting notes', truncated: false, redactions: 0 }))

    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    expect(onAttachText.mock.calls[0]![1]?.isCurrent?.()).toBe(false)
    await waitFor(() => expect(logLine).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot text dropped: image-removed'))
    expect($notifications.get()).toEqual([])
  })

  it('drops text that arrives after the draft changed', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    let answer!: (value: Awaited<ReturnType<ScreenshotApi['captureText']>>) => void
    captureText.mockImplementation(() => new Promise(resolve => (answer = resolve)))
    const hook = mount('main', 'primary')
    fire('gesture')
    await waitFor(() => expect(captureText).toHaveBeenCalledOnce())

    hook.rerender({ sessionKey: 'draft-b' })
    await act(async () => answer({ ok: true, context: notepad, text: 'meeting notes', truncated: false, redactions: 0 }))
    expect(onAttachText).not.toHaveBeenCalled()
    expect($notifications.get()).toEqual([])
    expect(logLine).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot text dropped: draft-closed')
  })
})

type TextResult = Awaited<ReturnType<ScreenshotApi['captureText']>>

const SLOT = { x: 40, y: 600, width: 52, height: 32 }
const notes: TextResult = { ok: true, context: notepad, text: 'meeting notes', truncated: false, redactions: 0 }

let drafts = 0

/** Automatic and New chat: the draft opened in the background for the gesture, a tab that exists. */
function draftCreator() {
  // Each test its own draft: a session draft's stash outlives the test.
  const stored = `appshot-draft-${++drafts}`

  const off = registerAppshotDraftCreator(async (_dock, options) => {
    $sessionTiles.set([{ storedSessionId: stored, runtimeId: 'runtime', dir: 'center' }])
    options?.onBackgroundDraft?.(stored, 'runtime')
  })

  return { stored, off }
}

/**
 * Revealing the draft, as the app does it: its tab comes to the front, which unmounts or hides the
 * composer the gesture began in, and the draft's own composer mounts with what was stashed for it.
 */
function revealHides(origin: Mounted, how: 'unmounts' | 'hides') {
  let destination: Mounted | undefined

  reveal.focusOpenSession.mockImplementationOnce(stored => {
    if (how === 'unmounts') {
      origin.unmount()
    } else {
      act(() => origin.$visible.set(false))
    }

    const attachments = createComposerAttachmentScope()
    attachments.$attachments.set(takeSessionDraft(stored).attachments)
    destination = mount(`tile:${stored}`, 'tab', 'tab-draft', { attachments })

    return 'tile'
  })

  return () => destination
}

// The slot is measured only where the chip really is: in the composer mounted last (the revealed draft's).
const chipOnPage = async (id: string) =>
  chipRoots().some(root => root.dataset.appshotId === id) ? new DOMRect(SLOT.x, SLOT.y, SLOT.width, SLOT.height) : null

/** What attachPastedText does with an appshot's text while it is current: a text chip in its destination draft (else `scope`). */
const attachTextTo = (scope: ComposerAttachmentScope) => async (_text: string, options?: PastedTextOptions) => {
  if (!options?.isCurrent?.() || !options.appshot) {
    return false
  }

  const { id, stamp, read } = options.appshot
  ;(options.destination?.attachments() ?? scope).add({
    appshot: { id, stamp, part: 'text', read, removed: [], owned: true },
    id: `text:${id}`,
    kind: 'file',
    label: options.label ?? 'text'
  })

  return true
}

/** What the agent reads of a picture without any window information. */
const BARE_TEXT = formatAppshotText(BARE_APPSHOT)
const attachedTexts = () => onAttachText.mock.calls.map(([text]) => text)

const parts = (scope: ComposerAttachmentScope) => scope.$attachments.get().map(attachment => [attachment.appshot?.id, attachment.appshot?.part])

/** An appshot whose window text is still being read, landing after `route`; resolves the read when asked. */
async function appshotWithPendingText(route: Parameters<Parameters<ScreenshotApi['onRequest']>[0]>[1]) {
  const read = Promise.withResolvers<TextResult>()
  capture.mockResolvedValueOnce({ ok: true, png, app: 'Notepad', text: true })
  captureText.mockReturnValueOnce(read.promise)
  motion.findAppshotThumb.mockImplementationOnce(chipOnPage)
  await act(async () => listeners.forEach(listener => listener('request', route)))
  await waitFor(() => expect(land).toHaveBeenCalledOnce())

  return { id: onAttach.mock.calls[0]![2]!.appshot!.id, answer: (result: TextResult) => act(async () => read.resolve(result)) }
}

describe('an appshot without any window information', () => {
  const answers: Array<[string, () => void, string[]]> = [
    ['main reads nothing at this level, or on macOS', () => captureText.mockResolvedValueOnce({ ok: false, reason: 'disabled' }), []],
    ['its app is protected', () => captureText.mockResolvedValueOnce({ ok: false, reason: 'denied', app: 'KeePassXC' }), [copy.textDenied.replace('{app}', 'KeePassXC')]],
    ['it looks like a sign-in page', () => captureText.mockResolvedValueOnce({ ok: false, reason: 'denied-name' }), [copy.textDeniedName]],
    ['the window could not be read', () => captureText.mockResolvedValueOnce({ ok: false, reason: 'unavailable' }), [copy.textUnavailable]],
    ['main gave no answer', () => captureText.mockRejectedValueOnce(new Error('IPC gone')), [copy.textUnavailable]]
  ]

  it.each(answers)('comes with one file that only explains the picture, and no word of it: %s', async (_case, arrange, notices) => {
    bridge()
    arrange()
    const hook = mount('main', 'primary')
    onAttachText.mockImplementation(attachTextTo(hook.scope.attachments))
    capture.mockResolvedValueOnce({ ok: true, png, app: 'Helium' })
    fire('gesture')

    await waitFor(() => expect(hook.scope.attachments.$attachments.get()).toHaveLength(2))
    await act(async () => undefined)
    const [image, text] = hook.scope.attachments.$attachments.get()
    expect(attachedTexts()).toEqual([BARE_TEXT])
    // Neither the file nor its name says the app.
    expect(onAttachText.mock.calls[0]![1]?.name).toBeUndefined()
    expect(text!.appshot).toMatchObject({ id: image!.appshot!.id, part: 'text', read: BARE_APPSHOT })
    expect(onAttach.mock.calls[0]![0]).toMatchObject({ name: `appshot_${onAttachText.mock.calls[0]![1]!.appshot!.stamp}_${image!.appshot!.id}.png` })

    expect($notifications.get().map(({ message }) => message)).toEqual(notices)
    const chip = screen.getByRole('button', { name: 'Appshot from Helium' })
    expect(chip.textContent).toBe('HeliumScreenshot only')
    expect(chip.querySelector('[data-slot="appshot-extras"]')).toBeNull()
    expect(logLine).not.toHaveBeenCalled()
  })

  it('is explained even when its own window information could not be saved, which is what the person hears', async () => {
    bridge()
    const hook = mount('main', 'primary')
    onAttachText.mockResolvedValueOnce(false).mockImplementation(attachTextTo(hook.scope.attachments))
    capture.mockResolvedValueOnce({ ok: true, png, text: true })
    captureText.mockResolvedValueOnce(notes)
    fire('gesture')

    await waitFor(() => expect(parts(hook.scope.attachments).map(([, part]) => part)).toEqual(['image', 'text']))
    expect(attachedTexts().at(-1)).toBe(BARE_TEXT)
    expect($notifications.get().map(({ message }) => message)).toEqual([appshotCopy('en').textNotAttached])
  })

  it('gets no second file beside the window text it has', async () => {
    bridge()
    const hook = mount('main', 'primary')
    onAttachText.mockImplementation(attachTextTo(hook.scope.attachments))
    capture.mockResolvedValueOnce({ ok: true, png, text: true })
    captureText.mockResolvedValueOnce(notes)
    fire('gesture')

    await waitFor(() => expect(hook.scope.attachments.$attachments.get()).toHaveLength(2))
    await act(async () => undefined)
    expect(onAttachText).toHaveBeenCalledOnce()
    expect(attachedTexts()).not.toContain(BARE_TEXT)
  })

  it.each([
    ['its picture was removed', (hook: Mounted) => hook.scope.attachments.clear()],
    ['the draft changed', (hook: Mounted) => hook.rerender({ sessionKey: 'draft-b' })]
  ])('gets no file once %s, before it was written or while it is', async (_case, change) => {
    bridge()
    const before = mount('main', 'primary')
    const read = Promise.withResolvers<TextResult>()
    capture.mockResolvedValue({ ok: true, png })
    captureText.mockReturnValueOnce(read.promise)
    fire('before')
    await waitFor(() => expect(captureText).toHaveBeenCalledOnce())
    act(() => change(before))
    await act(async () => read.resolve({ ok: false, reason: 'disabled' }))
    expect(onAttachText).not.toHaveBeenCalled()
    before.unmount()

    // Asked again once the file is there: false deletes it.
    const during = mount('main', 'primary')
    const saved = Promise.withResolvers<void>()
    onAttachText.mockImplementationOnce(async (_text, options) => {
      await saved.promise

      return options!.isCurrent!()
    })
    fire('during')
    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    expect(onAttachText.mock.calls[0]![1]!.isCurrent!()).toBe(true)
    act(() => change(during))
    await act(async () => saved.resolve())
    expect(await onAttachText.mock.results[0]!.value).toBe(false)
    expect($notifications.get()).toEqual([])
    expect(logLine).not.toHaveBeenCalled()
  })

  it('says nothing to a messaging chat, which takes no file', async () => {
    bridge()
    const hook = mount('main', 'primary')
    onAttachText.mockImplementationOnce(async (_text, options) => {
      options!.onMessagingChat!()

      return true
    })
    capture.mockResolvedValueOnce({ ok: true, png })
    fire('gesture')

    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    await act(async () => undefined)
    expect(parts(hook.scope.attachments).map(([, part]) => part)).toEqual(['image'])
    expect($notifications.get()).toEqual([])
    expect(logLine).not.toHaveBeenCalled()
  })

  it('only logs, by code, that the file could not be saved', async () => {
    bridge()
    mount('main', 'primary')
    onAttachText.mockImplementationOnce(async (_text, options) => {
      options!.onSaveError!(new Error("ENOSPC: no space left on device, open 'C:\\Users\\me\\x.txt'"))

      return false
    })
    capture.mockResolvedValueOnce({ ok: true, png })
    fire('gesture')

    await waitFor(() => expect(logLine).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot explanation dropped: save-failed ENOSPC'))
    expect($notifications.get()).toEqual([])
  })
})

describe('an appshot after the composer it began in is hidden or gone', () => {
  it('says a picture that comes after the bound took too long, never that the draft changed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      bridge()
      mount('main', 'primary', 'late-picture')
      const taken = Promise.withResolvers<Awaited<ReturnType<ScreenshotApi['capture']>>>()
      capture.mockReturnValueOnce(taken.promise)
      fire('gesture')
      await act(() => vi.advanceTimersByTimeAsync(APPSHOT_GESTURE_MS))
      await act(async () => taken.resolve({ ok: true, png }))

      expect(onAttach).not.toHaveBeenCalled()
      expect($notifications.get()).toMatchObject([{ message: appshotCopy('en').tooLong, detail: 'Code: stale' }])
      expect(logLine).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot capture failed: stale')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['Automatic', 'auto', 'unmounts'],
    ['Automatic', 'auto', 'hides'],
    ['New chat', 'new', 'unmounts']
  ] as const)('%s (%s): the landing and the window text reach the new draft after its reveal %s the composer', async (_case, destination, how) => {
    bridge()
    const { stored, off } = draftCreator()
    const origin = mount('main', 'primary', `${destination}-${how}`, { owner: true })
    const revealed = revealHides(origin, how)
    onAttachText.mockImplementationOnce(attachTextTo(origin.scope.attachments))

    const { id, answer } = await appshotWithPendingText({ destination, after: 'forward' })
    expect(reveal.focusOpenSession).toHaveBeenCalledOnce()
    expect(revealed()).toBeDefined()
    // The slot is the chip in the revealed draft's composer, which settles under the copy.
    expect(land).toHaveBeenCalledExactlyOnceWith('request', SLOT)
    expect(motion.settleAppshot).toHaveBeenCalledExactlyOnceWith(id, 230)
    await waitFor(() => expect($appshotEntries.get()[id]).toBeUndefined())
    expect(chipRoots()).toHaveLength(1)
    expect(heldRoots()).toEqual([])
    expect(motion.fadeInAppshot).not.toHaveBeenCalled()

    await answer(notes)
    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    const options = onAttachText.mock.calls[0]![1]!
    expect(options.destination?.stored).toBe(stored)
    expect(options.isCurrent?.()).toBe(true)
    expect(parts(revealed()!.scope.attachments)).toEqual([[id, 'image'], [id, 'text']])
    expect(parts(origin.scope.attachments)).toEqual([])
    expect($notifications.get()).toEqual([])
    expect(logLine).not.toHaveBeenCalled()
    off()
  })

  it('Current chat: the landing and the window text reach the draft the gesture began in', async () => {
    bridge()
    const origin = mount('main', 'primary', 'current-chat', { owner: true })
    onAttachText.mockImplementationOnce(attachTextTo(origin.scope.attachments))

    const { id, answer } = await appshotWithPendingText(forward)
    expect(reveal.focusOpenSession).not.toHaveBeenCalled()
    expect(land).toHaveBeenCalledExactlyOnceWith('request', SLOT)
    expect(motion.settleAppshot).toHaveBeenCalledExactlyOnceWith(id, 230)

    await answer(notes)
    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    expect(onAttachText.mock.calls[0]![1]!.destination).toBeUndefined()
    expect(parts(origin.scope.attachments)).toEqual([[id, 'image'], [id, 'text']])
    expect($notifications.get()).toEqual([])
    expect(logLine).not.toHaveBeenCalled()
  })

  it('drops the text of a draft closed before it arrived, telling only desktop.log why', async () => {
    bridge()
    const { off } = draftCreator()
    const origin = mount('main', 'primary', 'closed-draft', { owner: true })
    const revealed = revealHides(origin, 'unmounts')

    const { answer } = await appshotWithPendingText({ destination: 'auto', after: 'forward' })
    revealed()!.unmount()
    act(() => $sessionTiles.set([]))
    await answer(notes)

    expect(onAttachText).not.toHaveBeenCalled()
    expect(logLine).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot text dropped: draft-closed')
    expect($notifications.get()).toEqual([])
    off()
  })

  it.each([
    ['the gateway route changed', () => $activeGatewayRoute.set('another-profile')],
    ['appshots were turned off', () => statusListeners.forEach(listener => listener({ enabled: false, state: 'disabled' }))]
  ])('cancels the gesture when %s after its composer was gone, saying so once in the draft that has its picture', async (reason, change) => {
    bridge()
    const { off } = draftCreator()
    const origin = mount('main', 'primary', `settings-${reason}`, { owner: true })
    const revealed = revealHides(origin, 'unmounts')

    const { id, answer } = await appshotWithPendingText({ destination: 'auto', after: 'forward' })
    act(change)
    onAttachText.mockImplementation(attachTextTo(revealed()!.scope.attachments))
    await answer(notes)

    // Not a word of the window: only what explains the picture, which no setting makes untrue.
    expect(attachedTexts()).toEqual([BARE_TEXT])
    expect(parts(revealed()!.scope.attachments)).toEqual([[id, 'image'], [id, 'text']])
    expect($notifications.get().map(({ message }) => message)).toEqual([appshotCopy('en').textContextChanged])
    expect(logLine).not.toHaveBeenCalled()
    off()
  })

  it('lets go of its settings listeners once the window text and the landing settled', async () => {
    bridge()
    mount('main', 'primary', 'release')
    const routeListeners = $activeGatewayRoute.lc

    const { answer } = await appshotWithPendingText(forward)
    // The landing settled; the text is still being read.
    expect($activeGatewayRoute.lc).toBe(routeListeners + 1)
    expect(statusListeners.size).toBe(1)

    await answer(notes)
    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    await waitFor(() => expect($activeGatewayRoute.lc).toBe(routeListeners))
    expect(statusListeners.size).toBe(0)
  })

  it.each([
    ['the capture failed', () => capture.mockResolvedValueOnce({ ok: false, reason: 'unavailable' })],
    [
      'the image was not attached',
      () => {
        capture.mockResolvedValueOnce({ ok: true, png })
        onAttach.mockResolvedValueOnce(false)
      }
    ]
  ])('lets go of its settings listeners when %s', async (outcome, arrange) => {
    bridge()
    mount('main', 'primary', `release-${outcome}`)
    const routeListeners = $activeGatewayRoute.lc
    arrange()

    fire('gesture')
    await waitFor(() => expect(capture).toHaveBeenCalledOnce())
    await waitFor(() => expect($activeGatewayRoute.lc).toBe(routeListeners))
    expect(statusListeners.size).toBe(0)
    expect(captureText).not.toHaveBeenCalled()
  })

  it('lets go of its settings listeners after the bound when it never settles, and says a text that comes later took too long', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      bridge()
      mount('main', 'primary', 'never-settles')
      const routeListeners = $activeGatewayRoute.lc
      const read = Promise.withResolvers<TextResult>()
      capture.mockResolvedValueOnce({ ok: true, png, text: true })
      captureText.mockReturnValueOnce(read.promise)
      await act(async () => listeners.forEach(listener => listener('gesture')))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(captureText).toHaveBeenCalledOnce()
      expect($activeGatewayRoute.lc).toBe(routeListeners + 1)

      await act(() => vi.advanceTimersByTimeAsync(APPSHOT_GESTURE_MS - 1))
      expect($activeGatewayRoute.lc).toBe(routeListeners + 1)
      expect(statusListeners.size).toBe(1)

      await act(() => vi.advanceTimersByTimeAsync(1))
      expect($activeGatewayRoute.lc).toBe(routeListeners)
      expect(statusListeners.size).toBe(0)

      await act(async () => read.resolve(notes))
      expect(attachedTexts()).toEqual([BARE_TEXT])
      expect(logLine).toHaveBeenCalledExactlyOnceWith('[screenshot] appshot text dropped: stale')
      expect($notifications.get().map(({ message }) => message)).toEqual([appshotCopy('en').textTooLate])
    } finally {
      vi.useRealTimers()
    }
  })
})
