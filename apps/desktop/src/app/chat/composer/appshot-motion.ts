import { isAppshotId } from '@/lib/appshot'

/*
 * The capture motion (appshot animation spec): a ~170ms flash, then the picture as a large card
 * low over the composer that shrinks into the chip's thumbnail, its tint fading, ~300ms in all.
 * Cosmetic only: it starts after the chip is in the draft, never holds it, and leaves no node
 * behind. Under reduced motion the chip only fades in.
 */

const TOTAL_MS = 300
const FLASH_MS = 170
// The card shows as the flash fades (~150ms), holds briefly, then flies for the last ~120ms.
const CARD_IN = 0.5
const CARD_HOLD = 0.6
// How long to wait for the chip's thumbnail to lay out with its image.
const FIND_MS = 500

/*
 * A light veil reads as a camera flash in both themes: the page background in light mode
 * (white), the foreground ink in dark mode, held below full strength there so it does not
 * glare. A dark veil in dark mode would read as a blink, not a capture.
 */
const FLASH_CLASS = 'pointer-events-none fixed inset-0 z-50 bg-background dark:bg-foreground/70'
const CARD_CLASS =
  'pointer-events-none fixed top-0 left-0 z-50 origin-top-left rounded-lg border border-(--stroke-nous) object-cover shadow-nous'

interface ChipThumb {
  chip: HTMLElement
  /** The thumbnail with its "+" badge: hidden together, so the badge never floats alone during the fly. */
  cover: HTMLElement
  thumb: HTMLElement
  image: HTMLImageElement
}

function chipThumb(id: string): ChipThumb | null {
  const chip = document.querySelector<HTMLElement>(`[data-slot="composer-attachments"] [data-appshot-id="${id}"]`)
  const cover = chip?.querySelector<HTMLElement>('[data-slot="appshot-thumb"]')
  // The thumbnail of whichever layout is on screen: the wide and flat chips put it in different rects.
  const thumb = cover?.querySelector<HTMLElement>('[data-slot="attachment-thumb"]')
  const image = thumb?.querySelector('img')

  return chip && cover && thumb && image?.naturalWidth && thumb.getBoundingClientRect().width
    ? { chip, cover, thumb, image }
    : null
}

function flash(ease: string) {
  const veil = document.createElement('div')
  veil.className = FLASH_CLASS
  veil.setAttribute('aria-hidden', 'true')
  document.body.append(veil)

  const animation = veil.animate(
    [{ opacity: 0, easing: 'ease-in' }, { opacity: 0.85, offset: 0.76, easing: ease }, { opacity: 0 }],
    FLASH_MS
  )

  animation.onfinish = animation.oncancel = () => veil.remove()
}

function flyCard({ cover, image, thumb }: ChipThumb, ease: string) {
  const rect = thumb.getBoundingClientRect()
  const ratio = image.naturalHeight / image.naturalWidth
  // About 63% of the window wide, never taller than 60% of it, centred, its bottom on the chip's.
  const width = Math.min(innerWidth * 0.63, (innerHeight * 0.6) / ratio)
  const height = width * ratio
  const from = `translate(${(innerWidth - width) / 2}px, ${Math.max(0, rect.bottom - height)}px)`
  const to = `translate(${rect.x}px, ${rect.y}px) scale(${rect.width / width}, ${rect.height / height})`
  const card = document.createElement('img')
  card.alt = ''
  card.className = CARD_CLASS
  card.src = image.currentSrc || image.src
  Object.assign(card.style, { width: `${width}px`, height: `${height}px` })
  document.body.append(card)

  const fly = card.animate(
    [
      { opacity: 0, transform: from },
      { opacity: 0, offset: CARD_IN, transform: from },
      // A light tint that fades as the card lands: stronger washes a light-theme window out.
      { opacity: 1, offset: CARD_IN + 0.06, transform: from, filter: 'brightness(1.15)' },
      { opacity: 1, offset: CARD_HOLD, transform: from, filter: 'brightness(1.12)', easing: ease },
      { opacity: 1, transform: to, filter: 'brightness(1)' }
    ],
    TOTAL_MS
  )

  // The thumbnail (and its badge) appears as the card lands on it.
  const hide = cover.animate([{ opacity: 0 }, { opacity: 0, offset: 0.97 }, { opacity: 1 }], TOTAL_MS)

  fly.onfinish = fly.oncancel = () => {
    card.remove()
    hide.cancel()
  }
}

/** Play the capture motion for appshot `id` once its chip is on screen; give up quietly if it never is. */
export function animateAppshot(id: string) {
  if (!isAppshotId(id) || !Element.prototype.animate) {
    return
  }

  const start = performance.now()

  const play = () => {
    const found = chipThumb(id)

    if (!found) {
      if (performance.now() - start < FIND_MS) {
        requestAnimationFrame(play)
      }

      return
    }

    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      found.chip.animate([{ opacity: 0 }, { opacity: 1 }], FLASH_MS)

      return
    }

    // The redesign's one easing (a quick settle), when its tokens are on the page.
    const ease = getComputedStyle(document.documentElement).getPropertyValue('--portal-ease').trim() || 'ease-out'
    flash(ease)
    flyCard(found, ease)
  }

  requestAnimationFrame(play)
}
