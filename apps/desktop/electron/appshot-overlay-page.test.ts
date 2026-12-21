// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { APPSHOT_OVERLAY_HTML, APPSHOT_OVERLAY_URL, type AppshotOverlayPage } from './appshot-overlay-page'

interface Played {
  target: Element
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions
  startTime: number | null
}

let played: Played[] = []
// The page's requested frames; none runs on its own.
let frames: FrameRequestCallback[] = []

/** The overlay page in this document, its inline script run as the window would run it. */
function loadPage(): AppshotOverlayPage {
  const parsed = new DOMParser().parseFromString(APPSHOT_OVERLAY_HTML, 'text/html')
  document.head.innerHTML = parsed.head.innerHTML
  document.body.innerHTML = parsed.body.innerHTML
  const script = parsed.querySelector('script')!.textContent!
  new Function(script)()

  return (window as unknown as { appshotOverlay: AppshotOverlayPage }).appshotOverlay
}

const SOURCE = { x: 100, y: 80, width: 800, height: 600 }
const SLOT = { x: 1240, y: 900, width: 52, height: 32 }
const START = 1_700_000_000_000

function parseBox(transform: string) {
  const [tx, ty, sx, sy] = /translate\((.+)px, (.+)px\) scale\((.+), (.+)\)/.exec(transform)!.slice(1).map(Number)

  return { tx, ty, sx, sy }
}

const close = (value: number, expected: number) => expect(value).toBeCloseTo(expected, 6)

beforeEach(() => {
  played = []
  frames = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  Element.prototype.animate = vi.fn(function (this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const animation = { target: this, keyframes, options, startTime: null as number | null }
    played.push(animation)

    return animation as unknown as Animation
  }) as unknown as Element['animate']
})

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Element.prototype, 'animate')
  Reflect.deleteProperty(window, 'appshotOverlay')
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

describe('the appshot overlay page', () => {
  it('loads nothing from anywhere: one inline style and script under a CSP that allows nothing else', () => {
    const parsed = new DOMParser().parseFromString(APPSHOT_OVERLAY_HTML, 'text/html')

    expect(parsed.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toBe(
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
    )
    expect(parsed.querySelectorAll('[src], [href], link, iframe, object, embed')).toHaveLength(0)
    expect(APPSHOT_OVERLAY_HTML).not.toMatch(/https?:|url\(|@import|@font-face/)
    expect(APPSHOT_OVERLAY_URL.startsWith('data:text/html;base64,')).toBe(true)
    expect(Buffer.from(APPSHOT_OVERLAY_URL.slice('data:text/html;base64,'.length), 'base64').toString()).toBe(
      APPSHOT_OVERLAY_HTML
    )
  })

  it('flashes a veil on the source rect from a visible grey to opaque white, held, on the shared clock', () => {
    const page = loadPage()
    void page.flash({ start: START, source: SOURCE, image: 'data:image/jpeg;base64,AA==' })

    const copy = document.getElementById('copy')!
    expect(copy.style).toMatchObject({ left: '100px', top: '80px', width: '800px', height: '600px', visibility: 'visible' })
    expect(document.querySelector('img')!.getAttribute('src')).toBe('data:image/jpeg;base64,AA==')
    // A dim grey that darkens even a white page, then opaque white, held (fill) until the flight or the fade.
    expect(played).toEqual([
      {
        target: document.getElementById('veil'),
        keyframes: [
          { opacity: 0.25, filter: 'brightness(0.6)' },
          { opacity: 1, filter: 'brightness(1)' }
        ],
        options: expect.objectContaining({ duration: 110, fill: 'forwards' }),
        startTime: START - performance.timeOrigin
      }
    ])
  })

  it('says the flash is painted only after its first frame, never as soon as it starts', async () => {
    let painted = false
    void loadPage()
      .flash({ start: START, source: SOURCE, image: 'data:image/jpeg;base64,AA==' })
      .then(() => (painted = true))
    expect(played).toHaveLength(1)

    const settled = () => new Promise(resolve => setTimeout(resolve, 0))
    await settled()
    expect(painted).toBe(false)
    // Runs before the first frame is painted.
    frames.shift()!(0)
    await settled()
    expect(painted).toBe(false)
    // The next frame's: the first one is on the screen.
    frames.shift()!(16)
    await settled()
    expect(painted).toBe(true)
  })

  it('flies the copy on a straight line into the slot, shrinking, its tint fading, then lets it go', () => {
    const page = loadPage()
    void page.flash({ start: START, source: SOURCE, image: 'data:image/jpeg;base64,AA==' })
    played = []
    page.fly({ start: START, at: START + 160, slot: SLOT })

    const copy = document.getElementById('copy')!
    const [box, picture, veil, landing] = played
    expect([box, picture, veil, landing].map(animation => animation!.target)).toEqual([
      copy,
      document.getElementById('image'),
      document.getElementById('veil'),
      copy
    ])
    expect(played.every(animation => animation.startTime === START - performance.timeOrigin)).toBe(true)
    expect(box!.options).toMatchObject({ delay: 160, duration: 260, easing: 'linear' })
    expect(box!.keyframes.length).toBeGreaterThanOrEqual(24)

    // Where the copy's box is at each keyframe, in display coordinates.
    const rects = box!.keyframes.map(frame => {
      const { tx, ty, sx, sy } = parseBox(frame.transform as string)

      return { x: SOURCE.x + tx, y: SOURCE.y + ty, width: SOURCE.width * sx, height: SOURCE.height * sy }
    })
    expect(rects[0]).toEqual(SOURCE)
    const last = rects.at(-1)!
    close(last.x, SLOT.x)
    close(last.y, SLOT.y)
    close(last.width, SLOT.width)
    close(last.height, SLOT.height)

    const centre = (rect: typeof SOURCE) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
    const from = centre(SOURCE)
    const to = centre(SLOT)

    for (const [index, rect] of rects.entries()) {
      // On the line between the two centres, and never growing.
      const { x, y } = centre(rect)
      close((x - from.x) * (to.y - from.y) - (y - from.y) * (to.x - from.x), 0)

      if (index > 0) {
        expect(rect.width).toBeLessThanOrEqual(rects[index - 1]!.width)
      }
    }

    // The picture is never distorted: its overall scale is the same on both axes, and it covers the box.
    for (const [index, frame] of picture!.keyframes.entries()) {
      const [px, py] = /scale\((.+), (.+)\)/.exec(frame.transform as string)!.slice(1).map(Number)
      const { sx, sy } = parseBox(box!.keyframes[index]!.transform as string)
      close(px! * sx, py! * sy)
      expect(px).toBeGreaterThanOrEqual(1)
      expect(py).toBeGreaterThanOrEqual(1)
    }

    // Opaque under the veil from the start: the veil's fade reveals it, never a swap from white.
    expect(picture!.keyframes.every(frame => frame.opacity === 1)).toBe(true)
    // The corners round to 6 px on screen as it lands.
    const { sx, sy } = parseBox(box!.keyframes.at(-1)!.transform as string)
    const [rx, ry] = /(.+)px \/ (.+)px/.exec(box!.keyframes.at(-1)!.borderRadius as string)!.slice(1).map(Number)
    close(rx! * sx, 6)
    close(ry! * sy, 6)

    // The white card turns into the picture over the first 55% of the flight, slowly at first.
    expect(veil!.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }])
    expect(veil!.options).toMatchObject({ delay: 160, easing: 'ease-in-out' })
    expect(veil!.options.duration).toBeCloseTo(260 * 0.55)
    expect(landing!.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }])
    expect(landing!.options).toMatchObject({ delay: 160 + 260, duration: 60 })
  })

  it('zooms the copy out continuously, large early and decelerating into the slot (Recording 3)', () => {
    const source = { x: 60, y: 110, width: 720, height: 450 }
    const slot = { x: 950, y: 712, width: 52, height: 32 }
    const page = loadPage()
    void page.flash({ start: START, source, image: 'data:image/jpeg;base64,AA==' })
    played = []
    page.fly({ start: START, at: START + 160, slot })

    const box = played[0]!
    const flightMs = box.options.duration as number
    const scales = box.keyframes.map(frame => ({ offset: frame.offset as number, sx: parseBox(frame.transform as string).sx! }))

    // The copy's width as a share of the source's, `ms` into the flight, as the linear keyframes play it.
    const widthAt = (ms: number) => {
      const offset = ms / flightMs
      const next = scales.findIndex(frame => frame.offset >= offset)
      const [a, b] = [scales[Math.max(0, next - 1)]!, scales[next]!]

      return b.offset === a.offset ? b.sx : a.sx + ((b.sx - a.sx) * (offset - a.offset)) / (b.offset - a.offset)
    }

    // Share of the whole zoom (in log space) done by `ms`.
    const zoomed = (ms: number) => Math.log(widthAt(ms)) / Math.log(slot.width / source.width)

    expect(widthAt(17)).toBeGreaterThanOrEqual(0.85)
    expect(widthAt(40)).toBeGreaterThanOrEqual(0.54)
    expect(widthAt(40)).toBeLessThanOrEqual(0.66)
    expect(widthAt(130)).toBeGreaterThanOrEqual(0.2)
    expect(widthAt(130)).toBeLessThanOrEqual(0.3)
    expect(widthAt(flightMs)).toBeCloseTo(slot.width / source.width, 6)
    // The last fifth of the time covers under a tenth of the zoom.
    expect(1 - zoomed(flightMs * 0.8)).toBeLessThan(0.1)

    for (let ms = 1; ms <= flightMs; ms += 1) {
      expect(widthAt(ms)).toBeLessThanOrEqual(widthAt(ms - 1))
    }
  })

  it('fades the veil off the source rect when there is no flight', () => {
    const page = loadPage()
    void page.flash({ start: START, source: SOURCE, image: 'data:image/jpeg;base64,AA==' })
    played = []
    page.fade({ start: START, at: START + 160 })

    expect(played).toEqual([
      expect.objectContaining({
        target: document.getElementById('veil'),
        keyframes: [{ opacity: 1 }, { opacity: 0 }],
        options: expect.objectContaining({ delay: 160, duration: 150 })
      })
    ])
  })
})
