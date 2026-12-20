import { isAppshotId } from '@/lib/appshot'

/** Cosmetic only. Animate a local preview, never another capture or OS overlay. */
export function animateAppshot(id: string) {
  if (!isAppshotId(id) || !Element.prototype.animate) {return}
  const start = performance.now()
  function show() {
    const chip = document.querySelector<HTMLElement>(`[data-slot="composer-attachments"] [data-appshot-id="${id}"]`)
    const thumb = chip?.querySelector('img')
    const rect = thumb?.getBoundingClientRect()
    if (!chip || !thumb || !rect?.width || !thumb.naturalWidth) {
      if (performance.now() - start < 500) {requestAnimationFrame(show)}
      return
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      chip.animate([{ opacity: 0 }, { opacity: 1 }], 150)
      return
    }
    const flash = document.createElement('div')
    flash.className = 'pointer-events-none fixed inset-0 z-50 bg-white'
    flash.setAttribute('aria-hidden', 'true')
    const card = document.createElement('img')
    card.src = thumb.src
    card.alt = ''
    card.className = 'pointer-events-none fixed z-50 origin-top-left rounded-lg object-cover shadow-lg'
    const width = Math.min(innerWidth * 0.63, (innerHeight * 0.6 * thumb.naturalWidth) / thumb.naturalHeight)
    const height = (width * thumb.naturalHeight) / thumb.naturalWidth
    Object.assign(card.style, { width: `${width}px`, height: `${height}px`, top: '0', left: '0' })
    const from = `translate(${(innerWidth - width) / 2}px, ${Math.max(0, rect.bottom - height)}px)`
    const to = `translate(${rect.x}px, ${rect.y}px) scale(${rect.width / width}, ${rect.height / height})`
    document.body.append(flash, card)
    const burst = flash.animate([{ opacity: 0 }, { opacity: 0.9, offset: 0.77 }, { opacity: 0 }], 170)
    const fly = card.animate(
      [
        { opacity: 0, transform: from },
        { opacity: 0, offset: 0.54, transform: from },
        { opacity: 1, offset: 0.62, transform: from, filter: 'brightness(1.4)' },
        { opacity: 1, offset: 0.74, transform: from, filter: 'brightness(1)' },
        { opacity: 1, transform: to }
      ],
      300
    )
    burst.onfinish = burst.oncancel = () => flash.remove()
    fly.onfinish = fly.oncancel = () => card.remove()
  }
  requestAnimationFrame(show)
}
