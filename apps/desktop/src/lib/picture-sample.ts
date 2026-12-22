/** The longest side of a sample, in pixels. */
export const SAMPLE_MAX = 64

/**
 * A PNG as a small grid of its own pixels (nearest neighbour, never blended), decoded off the main thread.
 * Rejects when it does not decode.
 */
export async function samplePicture(png: Uint8Array): Promise<Pick<ImageData, 'data' | 'height' | 'width'>> {
  // A PNG's first chunk is its header: width and height, big-endian, at bytes 16 and 20.
  const header = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const [fullWidth, fullHeight] = [header.getUint32(16), header.getUint32(20)]
  const scale = Math.min(1, SAMPLE_MAX / Math.max(fullWidth, fullHeight))
  const width = Math.max(1, Math.round(fullWidth * scale))
  const height = Math.max(1, Math.round(fullHeight * scale))

  const bitmap = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }), {
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: 'pixelated'
  })

  try {
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!
    context.drawImage(bitmap, 0, 0)

    return context.getImageData(0, 0, width, height)
  } finally {
    bitmap.close()
  }
}
