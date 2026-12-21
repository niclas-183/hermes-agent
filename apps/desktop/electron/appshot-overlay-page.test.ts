// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { APPSHOT_OVERLAY_HTML, APPSHOT_OVERLAY_TIMING, APPSHOT_OVERLAY_URL, type AppshotOverlayPage } from './appshot-overlay-page'

interface Played {
  target: Element
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions
  startTime: number | null
}

let played: Played[] = []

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
  Element.prototype.animate = vi.fn(function (this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const animation = { target: this, keyframes, options, startTime: null as number | null }
    played.push(animation)

    return animation as unknown as Animation
  }) as unknown as Element['animate']
})

afterEach(() => {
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

  it('flashes a veil on the source rect from translucent grey to almost white, on the shared clock', () => {
    const page = loadPage()
    page.flash({ start: START, source: SOURCE, image: 'data:image/jpeg;base64,AA==' })

    const copy = document.getElementById('copy')!
    expect(copy.style).toMatchObject({ left: '100px', top: '80px', width: '800px', height: '600px', visibility: 'visible' })
    expect(document.querySelector('img')!.getAttribute('src')).toBe('data:image/jpeg;base64,AA==')
    expect(played).toEqual([
      {
        target: document.getElementById('veil'),
        keyframes: [
          { opacity: 0.35, filter: 'brightness(0.63)' },
          { opacity: 0.92, filter: 'brightness(1)' }
        ],
        options: expect.objectContaining({ duration: 130, easing: 'ease-in', fill: 'forwards' }),
        startTime: START - performance.timeOrigin
      }
    ])
  })

  it('flies the copy on a straight line into the slot, shrinking, its tint fading, then lets it go', () => {
    const page = loadPage()
    page.flash({ start: START, source: SOURCE, image: 'data:image/jpeg;base64,AA==' })
    played = []
    page.fly({ start: START, at: START + 150, slot: SLOT })

    const copy = document.getElementById('copy')!
    const [box, picture, veil, landing] = played
    expect([box, picture, veil, landing].map(animation => animation!.target)).toEqual([
      copy,
      document.getElementById('image'),
      document.getElementById('veil'),
      copy
    ])
    expect(played.every(animation => animation.startTime === START - performance.timeOrigin)).toBe(true)
    expect(box!.options).toMatchObject({ delay: 150, duration: APPSHOT_OVERLAY_TIMING.flightMs })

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

    expect(picture!.keyframes[0]!.opacity).toBeCloseTo(0.7)
    expect(picture!.keyframes.at(-1)!.opacity).toBeCloseTo(1)
    // The corners round to 6 px on screen as it lands.
    const { sx, sy } = parseBox(box!.keyframes.at(-1)!.transform as string)
    const [rx, ry] = /(.+)px \/ (.+)px/.exec(box!.keyframes.at(-1)!.borderRadius as string)!.slice(1).map(Number)
    close(rx! * sx, 6)
    close(ry! * sy, 6)

    expect(veil!.keyframes).toEqual([{ opacity: 0.92 }, { opacity: 0 }])
    expect(veil!.options).toMatchObject({ delay: 150, duration: APPSHOT_OVERLAY_TIMING.flightMs * 0.6 })
    expect(landing!.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }])
    expect(landing!.options).toMatchObject({ delay: 150 + 140, duration: 40 })
  })

  it('fades the veil off the source rect when there is no flight', () => {
    const page = loadPage()
    page.flash({ start: START, source: SOURCE, image: 'data:image/jpeg;base64,AA==' })
    played = []
    page.fade({ start: START, at: START + 130 })

    expect(played).toEqual([
      expect.objectContaining({
        target: document.getElementById('veil'),
        keyframes: [{ opacity: 0.92 }, { opacity: 0 }],
        options: expect.objectContaining({ delay: 130, duration: 150 })
      })
    ])
  })
})
