import { describe, expect, it, vi } from 'vitest'

import { createScreenshotCapture } from './command-screenshot-capture'
import type { CaptureFailure, ScreenshotFailure, ScreenshotWindow } from './command-screenshot-types'

const window = { windowId: 42, width: 1200, height: 800 }
const png = new Uint8Array([137, 80, 78, 71])

function setup() {
  const image = { isEmpty: () => false, toPNG: () => png }
  const sources = vi.fn(async () => [{ id: 'window:42:0', thumbnail: image }])
  const permission = vi.fn(() => true)
  const capture = createScreenshotCapture({ getSources: sources, hasScreenPermission: permission })

  return { capture, sources, permission }
}

describe('Command screenshot capture', () => {
  it('binds a single-use gesture to its original renderer and exact window, never another screen', async () => {
    const { capture, sources } = setup()
    const request = capture.request(7, window)!

    expect(await capture.take(8, request)).toEqual({ ok: false, reason: 'expired' })
    expect(sources).not.toHaveBeenCalled()
    expect(await capture.take(7, request)).toEqual({ ok: true, png })
    expect(sources).toHaveBeenCalledWith({
      types: ['window'],
      thumbnailSize: { width: 2400, height: 1600 },
      fetchWindowIcons: false
    })
    expect(await capture.take(7, request)).toEqual({ ok: false, reason: 'expired' })

    sources.mockResolvedValue([{ id: 'window:99:0', thumbnail: { isEmpty: () => false, toPNG: () => png } }])
    expect(await capture.take(7, capture.request(7, window)!)).toEqual({ ok: false, reason: 'unavailable', code: 'no-source' })
  })

  it('answers every failed thumbnail capture with the code it reports, once', async () => {
    const sources = vi.fn<() => Promise<{ id: string; thumbnail: { isEmpty(): boolean; toPNG(): Uint8Array } }[]>>()
    const failed = vi.fn()
    const capture = createScreenshotCapture({ failed, getSources: sources, hasScreenPermission: () => true })
    const take = () => capture.take(7, capture.request(7, window)!)

    sources.mockResolvedValueOnce([])
    expect(await take()).toEqual({ ok: false, reason: 'unavailable', code: 'no-source' })
    sources.mockResolvedValueOnce([{ id: 'window:42:0', thumbnail: { isEmpty: () => true, toPNG: () => png } }])
    expect(await take()).toEqual({ ok: false, reason: 'unavailable', code: 'no-frame' })
    sources.mockRejectedValueOnce(new Error('no capturer'))
    expect(await take()).toEqual({ ok: false, reason: 'unavailable', code: 'error' })
    expect(await capture.take(7, 'unknown')).toEqual({ ok: false, reason: 'expired' })
    expect(failed.mock.calls).toEqual([['no-source'], ['no-frame'], ['error'], ['expired']])
  })

  it('captures at Retina scale, bounded by 4096', async () => {
    const image = { isEmpty: () => false, toPNG: () => png }
    const sources = vi.fn(async () => [{ id: 'window:42:0', thumbnail: image }])
    const retina = createScreenshotCapture({ getSources: sources, hasScreenPermission: () => true })
    const size = (call: number) =>
      (sources.mock.calls[call] as unknown as [{ thumbnailSize: unknown }])[0].thumbnailSize

    await retina.take(7, retina.request(7, window)!)
    expect(size(0)).toEqual({ width: 2400, height: 1600 })
    await retina.take(7, retina.request(7, { windowId: 42, width: 4096, height: 1024 })!)
    expect(size(1)).toEqual({ width: 4096, height: 1024 })
  })

  it('drops denied, expired, concurrent and disabled captures without leaking a late image', async () => {
    const { capture, sources, permission } = setup()
    permission.mockReturnValue(false)
    expect(await capture.take(7, capture.request(7, window)!)).toEqual({ ok: false, reason: 'screen-permission' })
    expect(sources).not.toHaveBeenCalled()
    permission.mockReturnValue(true)

    vi.useFakeTimers()

    try {
      const expired = capture.request(7, window)!
      vi.advanceTimersByTime(6000)
      expect(await capture.take(7, expired)).toEqual({ ok: false, reason: 'expired' })
    } finally {
      vi.useRealTimers()
    }

    let finish!: (value: Awaited<ReturnType<typeof sources>>) => void
    sources.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve
        })
    )
    const pending = capture.take(7, capture.request(7, window)!)
    expect(capture.request(7, window)).toBeNull()
    capture.clear()
    finish([{ id: 'window:42:0', thumbnail: { isEmpty: () => false, toPNG: () => png } }])
    expect(await pending).toEqual({ ok: false, reason: 'expired' })
  })

  it('captures only the gesture window through a single-window capture, never a late or empty frame', async () => {
    const captureWindow = vi.fn<(id: number, signal?: AbortSignal) => Promise<Uint8Array | CaptureFailure>>(async () => png)
    const capture = createScreenshotCapture({ captureWindow, hasScreenPermission: () => true })
    const { signal } = new AbortController()

    const request = capture.request(7, window)!

    expect(await capture.take(8, request)).toEqual({ ok: false, reason: 'expired' })
    expect(captureWindow).not.toHaveBeenCalled()
    expect(await capture.take(7, request, signal)).toEqual({ ok: true, png })
    expect(captureWindow).toHaveBeenCalledExactlyOnceWith(42, signal)

    captureWindow.mockResolvedValueOnce('no-source')
    expect(await capture.take(7, capture.request(7, window)!)).toEqual({ ok: false, reason: 'unavailable', code: 'no-source' })
    captureWindow.mockResolvedValueOnce(new Uint8Array())
    expect(await capture.take(7, capture.request(7, window)!)).toEqual({ ok: false, reason: 'unavailable', code: 'no-frame' })
    // A denied display-media grant rejects the frame read.
    captureWindow.mockRejectedValueOnce(new Error('Permission denied'))
    expect(await capture.take(7, capture.request(7, window)!)).toEqual({ ok: false, reason: 'unavailable', code: 'error' })

    let finish!: (value: Uint8Array | CaptureFailure) => void
    captureWindow.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve
        })
    )
    const pending = capture.take(7, capture.request(7, window)!)
    expect(capture.request(7, window)).toBeNull()
    capture.clear()
    finish(png)
    expect(await pending).toEqual({ ok: false, reason: 'expired' })
  })

  it('takes an image the preparation already holds without capturing again, unless the request went stale', async () => {
    const captureWindow = vi.fn<(id: number, signal?: AbortSignal) => Promise<Uint8Array | CaptureFailure>>(async () => 'no-source')
    const grabbed = new Uint8Array([137, 80, 78, 71, 1])
    let ready!: (value: Uint8Array) => void
    const prepare = vi.fn(() => new Promise<Uint8Array>(resolve => (ready = resolve)))
    const capture = createScreenshotCapture({ captureWindow, hasScreenPermission: () => true, prepare })

    const first = capture.take(7, capture.request(7, window)!)
    await Promise.resolve()
    ready(grabbed)
    expect(await first).toEqual({ ok: true, png: grabbed })
    expect(captureWindow).not.toHaveBeenCalled()

    const stale = capture.take(7, capture.request(7, window)!)
    await Promise.resolve()
    capture.clear()
    ready(grabbed)
    expect(await stale).toEqual({ ok: false, reason: 'expired' })
    expect(captureWindow).not.toHaveBeenCalled()
  })

  it('asks for the reason a capture failed, drops it when the request went stale meanwhile, and reports each failure once', async () => {
    const failed = vi.fn()
    const captureWindow = vi.fn<(id: number) => Promise<Uint8Array | CaptureFailure>>(async () => 'no-source')
    let answer!: (value: ScreenshotFailure) => void
    const explain = vi.fn((_target: ScreenshotWindow, _code: CaptureFailure) => new Promise<ScreenshotFailure>(resolve => (answer = resolve)))
    const capture = createScreenshotCapture({ captureWindow, explain, failed, hasScreenPermission: () => true })

    const explained = capture.take(7, capture.request(7, window)!)
    await vi.waitFor(() => expect(explain).toHaveBeenCalledExactlyOnceWith(window, 'no-source'))
    answer({ ok: false, reason: 'protected', app: 'Signal' })
    expect(await explained).toEqual({ ok: false, reason: 'protected', app: 'Signal' })

    const stale = capture.take(7, capture.request(7, window)!)
    await vi.waitFor(() => expect(explain).toHaveBeenCalledTimes(2))
    capture.clear()
    answer({ ok: false, reason: 'protected', app: 'Signal' })
    expect(await stale).toEqual({ ok: false, reason: 'expired' })
    expect(captureWindow).toHaveBeenCalledTimes(2)
    // What failed, then what the person is told instead of it.
    expect(failed.mock.calls).toEqual([['no-source', 'protected'], ['no-source', 'expired']])
  })
})
