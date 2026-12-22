import { describe, expect, it } from 'vitest'

import { blackArea, looksBlackedOut } from './black-area'

type Color = readonly [number, number, number, number?]
type Rect = readonly [x: number, y: number, width: number, height: number]

const WIDTH = 64
const HEIGHT = 36
const BLACK: Color = [0, 0, 0]

/** A window as its sample: `background`, then each rectangle over it. */
function picture(background: Color, ...layers: (readonly [Color, Rect])[]) {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4)

  for (const [[r, g, b, a = 255], [left, top, width, height]] of [[background, [0, 0, WIDTH, HEIGHT]] as const, ...layers]) {
    for (let y = top; y < top + height; y++) {
      for (let x = left; x < left + width; x++) {
        rgba.set([r, g, b, a], (y * WIDTH + x) * 4)
      }
    }
  }

  return rgba
}

/** Text as a sample sees it: every third cell of every second row is ink. */
const text = (color: Color, [left, top, width, height]: Rect) =>
  Array.from({ length: Math.ceil(height / 2) }, (_, row) =>
    Array.from({ length: Math.ceil(width / 3) }, (_cell, column) => [color, [left + column * 3, top + row * 2, 1, 1]] as const)
  ).flat()

const TOOLBAR = [[43, 44, 47], [0, 0, WIDTH, 4]] as const
const INK: Color = [232, 234, 237]
const check = (rgba: Uint8ClampedArray) => looksBlackedOut(rgba, WIDTH, HEIGHT)

const FULL_PAGE_VIDEO = picture([20, 20, 20], TOOLBAR, [BLACK, [0, 4, 64, 32]])
const VIDEO_IN_A_PAGE = picture([15, 15, 15], TOOLBAR, [BLACK, [2, 6, 44, 25]], ...text(INK, [48, 6, 15, 28]))
const ALL_BLACK = picture(BLACK)
// A chat app and a terminal on pure black, nearly empty.
const OLED_APP = picture(BLACK, ...text(INK, [0, 0, 14, 36]), ...text(INK, [16, 32, 46, 3]))
const TERMINAL = picture(BLACK, ...text(INK, [0, 0, 40, 6]))

const DARK_EDITOR = picture([30, 30, 30], ...text([212, 212, 212], [4, 2, 50, 32]))
const DARK_PAGE = picture([32, 33, 36], TOOLBAR, ...text(INK, [10, 6, 44, 20]))
// A black page in a browser: a header, columns of text, and gaps between them.
const OLED_PAGE = picture(BLACK, TOOLBAR, ...text(INK, [2, 5, 14, 30]), ...text(INK, [22, 12, 38, 22]))
const FRAME = [[96, 120, 80], [0, 0, 64, 36]] as const
// 21:9 in a 16:9 window: a bar of about 12% above and below.
const LETTERBOXED = picture([96, 120, 80], FRAME, [BLACK, [0, 0, 64, 4]], [BLACK, [0, 32, 64, 4]])

describe('a picture that may show blocked video', () => {
  it.each([
    ['a video that fills the page', FULL_PAGE_VIDEO],
    ['a video beside other content', VIDEO_IN_A_PAGE],
    // Full-screen video leaves nothing else; so would a page that is still blank, hence only a hint.
    ['a window that is black all over', ALL_BLACK]
  ])('is told by one large black rectangle: %s', (_case, rgba) => {
    expect(check(rgba)).toBe(true)
  })

  it.each([
    ['a #1e1e1e editor', DARK_EDITOR],
    ['a #202124 page', DARK_PAGE],
    ['a black page with modest gaps', OLED_PAGE],
    ['letterboxed video that did come through', LETTERBOXED],
    ['nearly black pixels', picture([1, 1, 1])],
    ['a transparent area, which reads as 0,0,0', picture([0, 0, 0, 0])]
  ])('is not %s', (_case, rgba) => {
    expect(check(rgba)).toBe(false)
  })

  // Why the check is for browsers only: these pixels are the same as a blocked video's.
  it.each([
    ['an OLED-black app', OLED_APP],
    ['a nearly empty terminal', TERMINAL]
  ])('cannot be told from %s by its pixels', (_case, rgba) => {
    expect(check(rgba)).toBe(true)
  })
})

describe('the largest black rectangle', () => {
  it('is measured as a share of the picture, and is 0 for no picture', () => {
    expect(blackArea(picture([9, 9, 9], [BLACK, [0, 0, 32, 18]]), WIDTH, HEIGHT)).toBe(0.25)
    expect(blackArea([], 0, 0)).toBe(0)
  })

  it('is the one found by trying every rectangle', () => {
    // A fixed pseudo-random sequence (a linear congruential generator): the same pictures each run.
    let seed = 7

    const next = () => {
      seed = (seed * 48_271) % 2_147_483_647

      return seed / 2_147_483_647
    }

    for (let round = 0; round < 200; round++) {
      const width = 1 + Math.floor(next() * 7)
      const height = 1 + Math.floor(next() * 7)
      const black = Array.from({ length: width * height }, () => next() < 0.7)
      let largest = 0

      for (let area = 0; area < (width * height) ** 2; area++) {
        const [from, to] = [Math.floor(area / (width * height)), area % (width * height)]
        const [left, top, right, bottom] = [from % width, Math.floor(from / width), to % width, Math.floor(to / width)]
        const inside = black.filter((_, at) => at % width >= left && at % width <= right && at >= top * width && at < (bottom + 1) * width)

        if (right >= left && bottom >= top && inside.every(Boolean)) {
          largest = Math.max(largest, inside.length)
        }
      }

      const rgba = black.flatMap(cell => (cell ? [0, 0, 0, 255] : [0, 0, 1, 255]))
      expect(blackArea(rgba, width, height)).toBe(largest / (width * height))
    }
  })
})
