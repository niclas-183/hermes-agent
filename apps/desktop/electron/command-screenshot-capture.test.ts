import { describe, expect, it, vi } from 'vitest'

import { createScreenshotCapture } from './command-screenshot-capture'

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
    expect(await capture.take(7, capture.request(7, window)!)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('captures at window size when the helper already reports physical pixels, bounded by 4096', async () => {
    const image = { isEmpty: () => false, toPNG: () => png }
    const sources = vi.fn(async () => [{ id: 'window:42:0', thumbnail: image }])
    const physical = createScreenshotCapture({ getSources: sources, hasScreenPermission: () => true, maxScale: 1 })
    const retina = createScreenshotCapture({ getSources: sources, hasScreenPermission: () => true })
    const size = (call: number) =>
      (sources.mock.calls[call] as unknown as [{ thumbnailSize: unknown }])[0].thumbnailSize

    expect(await physical.take(7, physical.request(7, window)!)).toEqual({ ok: true, png })
    expect(size(0)).toEqual({ width: 1200, height: 800 })
    await physical.take(7, physical.request(7, { windowId: 42, width: 8192, height: 4096 })!)
    expect(size(1)).toEqual({ width: 4096, height: 2048 })
    await retina.take(7, retina.request(7, window)!)
    expect(size(2)).toEqual({ width: 2400, height: 1600 })
    await retina.take(7, retina.request(7, { windowId: 42, width: 4096, height: 1024 })!)
    expect(size(3)).toEqual({ width: 4096, height: 1024 })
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

  it('keeps the requested thumbnail box within maxEdge for a very large window', async () => {
    const wide = { windowId: 42, width: 3440, height: 1440 }
    const requested: number[] = []

    const getSources = async ({ thumbnailSize }: { thumbnailSize: { width: number; height: number } }) => {
      requested.push(Math.max(thumbnailSize.width, thumbnailSize.height))

      return [{ id: 'window:42:0', thumbnail: { isEmpty: () => false, toPNG: () => png } }]
    }

    for (const maxEdge of [undefined, 2048]) {
      const capture = createScreenshotCapture({ getSources, hasScreenPermission: () => true, maxEdge })
      expect(await capture.take(7, capture.request(7, wide)!)).toEqual({ ok: true, png })
    }

    // The default keeps the /screenshot command's 4096 bound; a caller's maxEdge caps every source.
    expect(requested).toEqual([4096, 2048])
  })
})
