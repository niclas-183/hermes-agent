import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { en } from '@/i18n/en'
import { parseAppshotText } from '@/lib/appshot-context'
import { createComposerAttachmentScope } from '@/store/composer'
import { $notifications } from '@/store/notifications'

import type { ScreenshotApi } from '../../../../../electron/command-screenshot-types'
import { appshotCopy } from '../../../settings/appshot-copy'
import type { PastedTextOptions } from '../../hooks/use-composer-actions'
import { markActiveComposer } from '../focus'
import { ComposerScopeProvider, ComposerSurfaceProvider, MAIN_COMPOSER_SCOPE } from '../scope'

import { useComposerScreenshot } from './use-composer-screenshot'

// The chip's DOM half of the capture motion is its own module (appshot-motion.test.ts); here it is the seam.
const motion = vi.hoisted(() => ({
  allowed: true,
  findAppshotThumb: vi.fn(async (_id: string): Promise<DOMRect | null> => new DOMRect(40, 600, 52, 32)),
  settleAppshot: vi.fn<(id: string, landsInMs: number) => void>(),
  fadeInAppshot: vi.fn<(id: string) => void>()
}))

vi.mock('../appshot-motion', () => ({
  appshotMotion: () => motion.allowed,
  findAppshotThumb: motion.findAppshotThumb,
  settleAppshot: motion.settleAppshot,
  fadeInAppshot: motion.fadeInAppshot
}))

const listeners = new Set<Parameters<ScreenshotApi['onRequest']>[0]>()
const present = vi.fn<ScreenshotApi['present']>().mockResolvedValue('front')
const land = vi.fn<ScreenshotApi['land']>().mockResolvedValue({ landsInMs: 230 })
const capture = vi.fn<ScreenshotApi['capture']>()
const captureText = vi.fn<ScreenshotApi['captureText']>()
const onAttach = vi.fn(
  async (_blob: Blob, isCurrent?: () => boolean, _options?: { appshotId?: string }) => isCurrent?.() ?? true
)

const onAttachText = vi.fn(
  async (
    _text: string,
    options?: PastedTextOptions
  ) => options?.isCurrent?.() ?? true
)

const copy = en.settings.screenshot
const notepad = { app: 'Notepad', process: 'notepad.exe', title: 'notes.txt - Notepad' }

function mount(target: string, surfaceId: string, key = 'draft-a') {
  const scope = { ...MAIN_COMPOSER_SCOPE, target, attachments: createComposerAttachmentScope() }

  // What the composer's attachImageBlob does with an appshot screenshot: a chip tagged with its id.
  const attachImage = async (blob: Blob, isCurrent?: () => boolean, options?: { appshotId?: string }) => {
    const attached = await onAttach(blob, isCurrent, options)

    if (attached && options?.appshotId) {
      scope.attachments.add({
        appshot: { id: options.appshotId, part: 'image' },
        id: `image:${options.appshotId}`,
        kind: 'image',
        label: (blob as File).name
      })
    }

    return attached
  }

  const Wrapper = ({ children }: PropsWithChildren) => (
    <I18nProvider configClient={null}>
      <ComposerScopeProvider value={scope}>
        <ComposerSurfaceProvider value={surfaceId}>
          <div data-composer-surface-id={surfaceId} data-composer-target={target}>
            {children}
          </div>
        </ComposerSurfaceProvider>
      </ComposerScopeProvider>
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

  return Object.assign(hook, { scope })
}

function bridge() {
  // Main answers `disabled` while window text is off (always on macOS).
  captureText.mockResolvedValue({ ok: false, reason: 'disabled' })
  window.hermesDesktop = {
    ...window.hermesDesktop,
    screenshot: {
      getSettings: vi.fn(),
      setEnabled: vi.fn(),
      setChord: vi.fn(),
      changeOptions: vi.fn(),
      decide: vi.fn(),
      fit: vi.fn(),
      prompt: vi.fn(),
      present,
      land,
      openPermissionSettings: vi.fn(),
      onStatus: () => () => undefined,
      capture,
      captureText,
      onRequest: callback => {
        listeners.add(callback)

        return () => listeners.delete(callback)
      }
    } as ScreenshotApi
  }
}

afterEach(() => {
  cleanup()
  listeners.clear()
  $notifications.set([])
  captureText.mockReset()
  motion.allowed = true
  vi.clearAllMocks()
  delete window.hermesDesktop.screenshot
  markActiveComposer('main')
})

const fire = (requestId: string) => act(() => listeners.forEach(listener => listener(requestId)))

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

  it('says nothing was attached when main could not identify the window, and nothing at all for a Cancel', async () => {
    bridge()
    mount('main', 'primary')

    capture.mockResolvedValueOnce({ ok: false, reason: 'cancelled' })
    fire('cancelled')
    await waitFor(() => expect(capture).toHaveBeenCalledOnce())
    await act(async () => undefined)
    expect($notifications.get()).toEqual([])

    capture.mockResolvedValueOnce({ ok: false, reason: 'unavailable' })
    fire('lost')
    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    expect($notifications.get()[0]!.message).toBe(appshotCopy('en').lost)
    expect(onAttach).not.toHaveBeenCalled()
  })

  it('after an allowed prompt, names the app that was no longer in front and what to do', async () => {
    bridge()
    mount('main', 'primary')

    capture.mockResolvedValueOnce({ ok: false, reason: 'not-in-front', app: 'signal.exe' })
    fire('moved')
    await waitFor(() => expect($notifications.get()).toHaveLength(1))
    const { message } = $notifications.get()[0]!
    expect(message).toBe(appshotCopy('en').notInFront('Signal'))
    expect(message).not.toBe(appshotCopy('en').lost)
    expect(onAttach).not.toHaveBeenCalled()
    expect(present).not.toHaveBeenCalled()
  })

  it('attaches the image before a slow read; waits to present and keeps links with the draft', async () => {
    bridge()
    mount('main', 'primary')
    const pending = Promise.withResolvers<Awaited<ReturnType<ScreenshotApi['captureText']>>>()
    capture.mockResolvedValueOnce({ ok: true, png: new Uint8Array([1]) })
    captureText.mockReturnValueOnce(pending.promise)
    await act(async () => listeners.forEach(listener => listener('request', { destination: 'current', after: 'background' })))
    expect(onAttach).toHaveBeenCalledOnce()
    expect(present).not.toHaveBeenCalled()
    const links = [{ name: 'Docs', url: 'https://example.test/' }]
    await act(async () => pending.resolve({ ok: true, context: notepad, text: 'Notes', redactions: 0, truncated: false, links }))
    expect(parseAppshotText(onAttachText.mock.calls[0]![0])?.links).toEqual(links)
    expect(present).toHaveBeenCalledWith('request', true)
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
    expect(capture).toHaveBeenCalledExactlyOnceWith('gesture')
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
    expect(parseAppshotText(text)).toEqual({ context: notepad, text: 'meeting notes', truncated: false })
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
    expect(parseAppshotText(text)).toEqual(read)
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
    expect(parseAppshotText(text)).toEqual({ context: helium, text: '', truncated: false })
    expect(text).toContain('URL: youtube.com/watch?v=abc')
    expect($notifications.get()).toEqual([])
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
    expect(capture).toHaveBeenLastCalledWith('second')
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
    expect(onAttachText).not.toHaveBeenCalled()
  })

  it('tags the screenshot and its text with one appshot id, carried in the screenshot file name', async () => {
    bridge()
    capture.mockResolvedValue({ ok: true, png: new Uint8Array([1]) })
    captureText.mockResolvedValue({ ok: true, context: notepad, text: 'meeting notes', truncated: false, redactions: 0 })
    const hook = mount('main', 'primary')
    fire('gesture')

    await waitFor(() => expect(onAttachText).toHaveBeenCalledOnce())
    const [file, , imageOptions] = onAttach.mock.calls[0]!
    const id = imageOptions?.appshotId
    expect(id).toMatch(/^[0-9a-f]{8}$/)
    expect((file as File).name).toBe(`appshot_${id}.png`)
    expect(onAttachText.mock.calls[0]![1]?.appshot).toEqual({
      id,
      read: { context: notepad, text: 'meeting notes', truncated: false, redactions: 0 }
    })
    expect(hook.scope.attachments.$attachments.get().map(attachment => attachment.appshot?.id)).toEqual([id])

    fire('next')
    await waitFor(() => expect(onAttach).toHaveBeenCalledTimes(2))
    expect(onAttach.mock.calls[1]![2]?.appshotId).not.toBe(id)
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
  })
})
