import { isAppshotId } from '@/lib/appshot'

/*
 * The chip's half of the capture motion (appshot animation spec, "Recording 2"). On Windows, main's
 * overlay flashes the source window and flies the picture across the desktop onto this chip's
 * thumbnail: the thumbnail (with its "+" badge) and the label wait hidden until the copy lands,
 * then the thumbnail settles with a slight scale-up and the label fades in, ~270ms in all.
 * Cosmetic only: it starts after the chip is in the draft, never holds it, and leaves no node or
 * style behind. Under reduced motion, or without a flight, the chip only fades in.
 */

// How long to wait for the chip's thumbnail to lay out with its image.
const FIND_MS = 400
const SETTLE_MS = 120
const LABEL_MS = 150
const FADE_MS = 170
// A held thumbnail shows again by itself after this, whatever happens to the landing.
const HOLD_MAX_MS = 1000

interface ChipThumb {
  chip: HTMLElement
  /** The thumbnail with its "+" badge: hidden together, so the badge never floats alone. */
  cover: HTMLElement
  thumb: HTMLElement
  label: Element | null
}

// Hidden parts per appshot, until they land or fade in.
const holds = new Map<string, Animation[]>()

function chipThumb(id: string): ChipThumb | null {
  const chip = document.querySelector<HTMLElement>(`[data-slot="composer-attachments"] [data-appshot-id="${id}"]`)
  const cover = chip?.querySelector<HTMLElement>('[data-slot="appshot-thumb"]')
  // The thumbnail of whichever layout is on screen: the wide and flat chips put it in different rects.
  const thumb = cover?.querySelector<HTMLElement>('[data-slot="attachment-thumb"]')
  const image = thumb?.querySelector('img')

  return chip && cover && thumb && image?.naturalWidth && thumb.getBoundingClientRect().width
    ? { chip, cover, thumb, label: cover.nextElementSibling }
    : null
}

/** Calls `found` once appshot `id`'s chip is on screen; gives up quietly after FIND_MS. */
function whenFound(id: string, found: (chip: ChipThumb | null) => void) {
  if (!isAppshotId(id) || !Element.prototype.animate) {
    found(null)

    return
  }

  const start = performance.now()

  const look = () => {
    const chip = chipThumb(id)

    if (chip || performance.now() - start >= FIND_MS) {
      found(chip)
    } else {
      requestAnimationFrame(look)
    }
  }

  requestAnimationFrame(look)
}

// Holding again replaces the hold: a re-render may have put a new chip on screen.
function hold(id: string, { cover, label }: ChipThumb) {
  release(id)
  const parts = [cover, label].filter((part): part is Element => part !== null)
  const hidden = parts.map(part => part.animate([{ opacity: 0 }, { opacity: 0 }], HOLD_MAX_MS))
  holds.set(id, hidden)
  hidden[0]!.onfinish = () => release(id)
}

function release(id: string) {
  holds.get(id)?.forEach(animation => animation.cancel())
  holds.delete(id)
}

function fadeIn(id: string, chip: ChipThumb | null) {
  release(id)
  chip?.chip.animate([{ opacity: 0 }, { opacity: 1 }], FADE_MS)
}

/** Whether the person allows motion (no `prefers-reduced-motion: reduce`). */
export function appshotMotion(): boolean {
  return typeof matchMedia !== 'function' || !matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Hides appshot `id`'s thumbnail and label for its landing, and resolves the thumbnail's rect; null when it never shows. */
export function findAppshotThumb(id: string): Promise<DOMRect | null> {
  return new Promise(resolve =>
    whenFound(id, chip => {
      if (chip) {
        hold(id, chip)
      }

      resolve(chip?.thumb.getBoundingClientRect() ?? null)
    })
  )
}

/** The landing: keeps the thumbnail and label hidden until the copy lands in `landsInMs`, then settles them. */
export function settleAppshot(id: string, landsInMs: number) {
  const due = performance.now() + Math.max(0, landsInMs)

  whenFound(id, chip => {
    if (!chip || !appshotMotion()) {
      fadeIn(id, chip)

      return
    }

    hold(id, chip)

    setTimeout(
      () => {
        release(id)
        // The redesign's one easing (a quick settle), when its tokens are on the page.
        const ease = getComputedStyle(document.documentElement).getPropertyValue('--portal-ease').trim() || 'ease-out'
        chip.cover.animate(
          [
            { opacity: 0, transform: 'scale(0.92)' },
            { opacity: 1, transform: 'scale(1)' }
          ],
          { duration: SETTLE_MS, easing: ease }
        )
        chip.label?.animate([{ opacity: 0 }, { opacity: 1 }], {
          delay: SETTLE_MS,
          duration: LABEL_MS,
          easing: 'ease-out',
          fill: 'backwards'
        })
      },
      Math.max(0, due - performance.now())
    )
  })
}

/** No landing (reduced motion, or the overlay could not fly): the chip only fades in. */
export function fadeInAppshot(id: string) {
  whenFound(id, chip => fadeIn(id, chip))
}
