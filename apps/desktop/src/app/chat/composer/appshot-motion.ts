import { isAppshotId } from '@/lib/appshot'

import { $appshotEntries, setAppshotEntry, setAppshotReading } from './appshot-presence'

/*
 * The chip's half of the capture motion (appshot animation spec, "Recording 3 (side-by-side)"). On
 * Windows, main's overlay flashes the source window and flies the picture across the desktop onto
 * this chip's thumbnail. Whether the chip shows is state (appshot-presence.ts), set before its image
 * attaches: a chip the copy may land on is `held` from its first render (invisible, its layout kept so
 * its thumbnail can be measured) until the copy lands; then it settles: the chip shows within the
 * copy's 60ms land fade (so the thumbnail is whole as the copy goes: no dip, no pop), its thumbnail
 * scales up slightly over 150ms, and the label fades in from 60ms, ~210ms in all. Every other
 * outcome, and the safety cap, fades it in. A chip no copy lands on fades in as it first renders.
 * Cosmetic only: it never holds the draft, and leaves no node or style behind.
 */

// How long to wait for the chip's thumbnail to lay out with its decoded image.
const FIND_MS = 400
// The overlay copy's land fade (electron/appshot-overlay-page.ts `landFadeMs`): the chip shows under it.
const SHOW_MS = 60
const SETTLE_MS = 150
const LABEL_MS = 150
const FADE_MS = 170
// What the window text changes in place once it arrives: the label and the "+".
const SWAP_MS = 150

/**
 * A held chip fades in by itself after this, whatever happens to the landing. Main flashes and raises
 * Hermes only once the window text read is done or hit its deadline (extractWindowText's 2 s,
 * electron/command-screenshot-text.ts); the raise, the flight and the landing need well under 1 s more.
 */
export const APPSHOT_HOLD_CAP_MS = 3000

const FADE: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }]

const caps = new Map<string, ReturnType<typeof setTimeout>>()

const chipRoot = (id: string) =>
  isAppshotId(id) ? document.querySelector<HTMLElement>(`[data-slot="composer-attachments"] [data-appshot-id="${id}"]`) : null

function play(element: Element | null | undefined, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
  if (element && typeof element.animate === 'function') {
    element.animate(keyframes, options)
  }
}

/** Ends appshot `id`'s hold; true when it was held (each hold shows once). */
function release(id: string): boolean {
  clearTimeout(caps.get(id))
  caps.delete(id)

  if ($appshotEntries.get()[id] !== 'held') {
    return false
  }

  setAppshotEntry(id, undefined)

  return true
}

/** Whether the person allows motion (no `prefers-reduced-motion: reduce`). */
export function appshotMotion(): boolean {
  return typeof matchMedia !== 'function' || !matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Before its image attaches: appshot `id`'s chip is drawn invisible until it lands or fades in, at the latest after the cap. */
export function holdAppshot(id: string) {
  release(id)
  setAppshotEntry(id, 'held')
  caps.set(id, setTimeout(() => fadeInAppshot(id), APPSHOT_HOLD_CAP_MS))
}

/** Before its image attaches, when no copy will land on it: appshot `id`'s chip fades in as it first renders. */
export function enterAppshot(id: string) {
  setAppshotEntry(id, 'entering')
}

/** The chip's first commit, before paint: an entering chip starts its fade-in, once. */
export function playAppshotEntrance(id: string, root: HTMLElement | null) {
  if ($appshotEntries.get()[id] !== 'entering') {
    return
  }

  setAppshotEntry(id, undefined)
  play(root, FADE, { duration: FADE_MS, easing: 'ease-out' })
}

/** The held chip's thumbnail rect once it laid out with its decoded image; null when it does not within FIND_MS. */
export function findAppshotThumb(id: string): Promise<DOMRect | null> {
  const start = performance.now()

  const rect = () => {
    const thumb = chipRoot(id)?.querySelector<HTMLElement>('[data-slot="appshot-thumb"] [data-slot="attachment-thumb"]')
    const box = thumb?.querySelector('img')?.naturalWidth ? thumb.getBoundingClientRect() : null

    return box?.width ? box : null
  }

  return new Promise(resolve => {
    const look = () => {
      const found = rect()

      if (found || performance.now() - start >= FIND_MS) {
        resolve(found)
      } else {
        requestAnimationFrame(look)
      }
    }

    look()
  })
}

/** The landing: the held chip shows as the copy lands in `landsInMs`, its thumbnail settling, then its label. */
export function settleAppshot(id: string, landsInMs: number) {
  setTimeout(
    () => {
      if (!release(id)) {
        return
      }

      const root = chipRoot(id)
      const cover = root?.querySelector('[data-slot="appshot-thumb"]')
      // The redesign's one easing (a quick settle), when its tokens are on the page.
      const ease = getComputedStyle(document.documentElement).getPropertyValue('--portal-ease').trim() || 'ease-out'
      play(root, FADE, { duration: SHOW_MS, easing: ease })
      play(cover, [{ transform: 'scale(0.94)' }, { transform: 'scale(1)' }], { duration: SETTLE_MS, easing: ease })
      play(cover?.nextElementSibling, FADE, { delay: SHOW_MS, duration: LABEL_MS, easing: 'ease-out', fill: 'backwards' })
    },
    Math.max(0, landsInMs)
  )
}

/** No landing (Hermes stayed behind, the overlay could not fly, or anything failed): a held chip fades in. */
export function fadeInAppshot(id: string) {
  if (release(id)) {
    play(chipRoot(id), FADE, { duration: FADE_MS, easing: 'ease-out' })
  }
}

/** The appshot left the draft (or never reached it): nothing of its presentation stays behind. */
export function forgetAppshot(id: string) {
  release(id)
  setAppshotEntry(id, undefined)
  setAppshotReading(id, false)
}

/** What the window text changed in place (the label, the "+"): a short fade, none under reduced motion. */
export function fadeAppshotSwap(element: Element | null) {
  if (appshotMotion()) {
    play(element, FADE, { duration: SWAP_MS, easing: 'ease-out' })
  }
}
