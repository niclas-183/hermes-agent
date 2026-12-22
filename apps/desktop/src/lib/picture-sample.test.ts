import { afterEach, describe, expect, it, vi } from 'vitest'

import { samplePicture } from './picture-sample'

/** A PNG's signature and header, inside a larger buffer as IPC may hand it over. */
function png(width: number, height: number) {
  const bytes = new Uint8Array(40)
  const view = new DataView(bytes.buffer, 8)
  view.setUint32(16, width)
  view.setUint32(20, height)

  return bytes.subarray(8)
}

// The decoder and the canvas are Chromium's; here only what they are asked for.
function decoder() {
  const bitmap = { close: vi.fn() }
  const createImageBitmap = vi.fn(async (_blob: Blob, _options: ImageBitmapOptions) => bitmap)
  const context = { drawImage: vi.fn(), getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => ({ width, height })) }
  vi.stubGlobal('createImageBitmap', createImageBitmap)
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return context
    }
  })

  return { bitmap, context, createImageBitmap }
}

afterEach(() => vi.unstubAllGlobals())

describe('a picture as a small grid', () => {
  it.each([
    ['wide', [3840, 2160], [64, 36]],
    ['tall', [1000, 2000], [32, 64]],
    ['a thin strip', [4096, 10], [64, 1]],
    ['smaller than the grid', [40, 20], [40, 20]]
  ] as const)('keeps its aspect and takes whole pixels, never blends (%s)', async (_case, [fullWidth, fullHeight], [width, height]) => {
    const { bitmap, createImageBitmap } = decoder()

    expect(await samplePicture(png(fullWidth, fullHeight))).toEqual({ width, height })
    expect(createImageBitmap.mock.calls[0]![1]).toEqual({ resizeWidth: width, resizeHeight: height, resizeQuality: 'pixelated' })
    expect(bitmap.close).toHaveBeenCalledOnce()
  })

  it('rejects for bytes that are no picture, and lets go of the bitmap when it cannot be read', async () => {
    const { bitmap, context } = decoder()
    await expect(samplePicture(new Uint8Array([1]))).rejects.toThrow()

    context.getImageData.mockImplementationOnce(() => {
      throw new Error('no canvas')
    })
    await expect(samplePicture(png(100, 100))).rejects.toThrow('no canvas')
    expect(bitmap.close).toHaveBeenCalledOnce()
  })
})
