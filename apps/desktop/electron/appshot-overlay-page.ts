/**
 * The appshot capture overlay's page (Windows): a self-contained document with no network, fonts or
 * external assets, loaded as a `data:` URL into each click-through overlay window. Main drives it
 * through `window.appshotOverlay` with display-local plans (appshot-overlay.ts). Every animation is
 * a Web Animation on one shared timeline whose zero is the plan's `start` (epoch ms), so windows on
 * several displays play one motion and a harness can seek any frame.
 */
import type { OverlayRect } from './appshot-overlay-geometry'

const FLASH_MS = 110
const HOLD_MS = 50

/** The capture motion's phases (ms), after "Recording 3 (side-by-side)" in the appshot animation spec. */
export const APPSHOT_OVERLAY_TIMING = {
  /** The veil on the source window ramps from a dim grey to opaque white. */
  flashMs: FLASH_MS,
  /** The veil stays opaque white. */
  holdMs: HOLD_MS,
  /** The flash is over: the copy may leave, or the veil fade. */
  flashEndMs: FLASH_MS + HOLD_MS,
  /** The copy flies from the source window into the composer's attachment slot. */
  flightMs: 260,
  /** Of the flight: how much the white veil on the copy takes to fade. */
  veilShare: 0.55,
  /** No flight: the veil fades off the source window. */
  fadeMs: 150,
  /** The copy fades on the slot while the chip settles under it. */
  landFadeMs: 60
} as const

/** Epoch ms; `start` is the shared zero (when the overlays were shown). */
export interface FlashPlan {
  start: number
  source: OverlayRect
  /** The captured picture, downscaled, as a `data:image/jpeg` URL. */
  image: string
}

export interface FlyPlan {
  start: number
  /** When the copy leaves the source rect. */
  at: number
  slot: OverlayRect
}

export interface FadePlan {
  start: number
  at: number
}

export interface AppshotOverlayPage {
  /** Resolves once the flash's first frame has been painted. */
  flash(plan: FlashPlan): Promise<void>
  fly(plan: FlyPlan): void
  fade(plan: FadePlan): void
}

const CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"

// Runs in the overlay window, so it is plain ES2020 with no imports; `TIMING` is spliced in.
const SCRIPT = String.raw`
(() => {
  'use strict'
  const TIMING = __TIMING__
  // The flight's progress, fitted to Recording 3 (side-by-side) for a 720x450 source and a 52x32 slot:
  // about 86% of the source width one frame in (no jump), 65% 40 ms in, 21% 130 ms in, and the last
  // fifth of the time under a tenth of the zoom (it decelerates into the slot). Size follows it in log
  // space, because a linear size makes the early shrink read as a jump. Sampled into keyframes so the
  // copy's corners and its picture's crop follow the same progress as its position and size.
  const EASE = [0.13, 0.06, 0.7, 1]
  const STEPS = 32
  const RADIUS = 6
  const copy = document.getElementById('copy')
  const image = document.getElementById('image')
  const veil = document.getElementById('veil')
  let base = 0
  let source = null

  const bezier = ([x1, y1, x2, y2]) => {
    const axis = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3
    return x => {
      if (x <= 0 || x >= 1) { return x <= 0 ? 0 : 1 }
      let low = 0
      let high = 1
      for (let i = 0; i < 24; i += 1) {
        const mid = (low + high) / 2
        if (axis(x1, x2, mid) < x) { low = mid } else { high = mid }
      }
      return axis(y1, y2, (low + high) / 2)
    }
  }
  const settle = bezier(EASE)
  const lerp = (from, to, p) => from + (to - from) * p
  const px = value => value + 'px'

  const play = (element, keyframes, options) => {
    const animation = element.animate(keyframes, Object.assign({ fill: 'forwards' }, options))
    animation.startTime = base
    return animation
  }

  window.appshotOverlay = Object.freeze({
    flash(plan) {
      base = plan.start - performance.timeOrigin
      source = plan.source
      Object.assign(copy.style, { left: px(source.x), top: px(source.y), width: px(source.width), height: px(source.height) })
      image.src = plan.image
      copy.style.visibility = 'visible'
      // A dim grey first, so the flash darkens a white page visibly before it turns white; it stays
      // white (fill) until the flight or the fade.
      play(veil, [
        { opacity: 0.25, filter: 'brightness(0.6)' },
        { opacity: 1, filter: 'brightness(1)' }
      ], { duration: TIMING.flashMs, easing: 'ease-in' })
      // The first callback runs before the frame with the veil is painted, the second after it.
      return new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
    },
    fly(plan) {
      if (!source) { return }
      const slot = plan.slot
      const delay = plan.at - plan.start
      const box = []
      const picture = []
      for (let i = 0; i <= STEPS; i += 1) {
        const offset = i / STEPS
        const p = settle(offset)
        const sx = (slot.width / source.width) ** p
        const sy = (slot.height / source.height) ** p
        const width = source.width * sx
        const height = source.height * sy
        // Centre to centre on a straight line.
        const x = lerp(source.x + source.width / 2, slot.x + slot.width / 2, p) - width / 2
        const y = lerp(source.y + source.height / 2, slot.y + slot.height / 2, p) - height / 2
        // The picture stays undistorted: it covers the box, as the chip's thumbnail does.
        const cover = Math.max(sx, sy)
        box.push({
          offset,
          transform: 'translate(' + px(x - source.x) + ', ' + px(y - source.y) + ') scale(' + sx + ', ' + sy + ')',
          borderRadius: px((RADIUS * p) / sx) + ' / ' + px((RADIUS * p) / sy)
        })
        // Opaque under the still-white veil, so the veil's fade reveals it with no swap.
        picture.push({ offset, transform: 'scale(' + cover / sx + ', ' + cover / sy + ')', opacity: 1 })
      }
      play(copy, box, { delay, duration: TIMING.flightMs, easing: 'linear' })
      play(image, picture, { delay, duration: TIMING.flightMs, easing: 'linear' })
      // Slow at first: the copy leaves as a white card and turns into the picture on the way.
      play(veil, [{ opacity: 1 }, { opacity: 0 }], {
        delay,
        duration: TIMING.flightMs * TIMING.veilShare,
        easing: 'ease-in-out'
      })
      play(copy, [{ opacity: 1 }, { opacity: 0 }], { delay: delay + TIMING.flightMs, duration: TIMING.landFadeMs })
    },
    fade(plan) {
      play(veil, [{ opacity: 1 }, { opacity: 0 }], {
        delay: plan.at - plan.start,
        duration: TIMING.fadeMs,
        easing: 'ease-out'
      })
    }
  })
})()
`

const STYLE = `
html, body { margin: 0; width: 100vw; height: 100vh; overflow: hidden; background: transparent; }
#copy { position: fixed; visibility: hidden; overflow: hidden; transform-origin: 0 0; will-change: transform, opacity; }
#image, #veil { position: absolute; inset: 0; width: 100%; height: 100%; }
#image { display: block; object-fit: fill; opacity: 0; transform-origin: 50% 50%; will-change: transform, opacity; }
#veil { background: #fff; opacity: 0; }
`

/** The overlay page, self-contained: inline style and script under a CSP that allows nothing else. */
export const APPSHOT_OVERLAY_HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<style>${STYLE}</style></head>
<body><div id="copy" aria-hidden="true"><img id="image" alt=""><div id="veil"></div></div>
<script>${SCRIPT.replace('__TIMING__', JSON.stringify(APPSHOT_OVERLAY_TIMING))}</script></body></html>`

/** The page as a `data:` URL, for `loadURL`. */
export const APPSHOT_OVERLAY_URL = `data:text/html;base64,${Buffer.from(APPSHOT_OVERLAY_HTML).toString('base64')}`
