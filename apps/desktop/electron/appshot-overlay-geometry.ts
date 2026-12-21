/**
 * Where the appshot capture overlay draws (Windows): the source window's rect, the Hermes
 * composer's attachment slot, and which displays to cover, all in screen DIPs. Pure: the
 * physical → DIP mapping is Electron's `screen.screenToDipRect(null, rect)`, injected.
 */

export interface OverlayRect {
  x: number
  y: number
  width: number
  height: number
}

export interface OverlayDisplay {
  id: number
  /** The display's bounds in screen DIPs. */
  bounds: OverlayRect
}

/** The largest slot rect (CSS px) the renderer may report: a chip thumbnail is far smaller. */
export const LAND_RECT_MAX = 512
// Sub-pixel layout and a scrollbar may put the slot a little outside the content box.
const LAND_RECT_SLACK = 4

const finite = (...values: unknown[]) => values.every(value => typeof value === 'number' && Number.isFinite(value))

function isRect(value: unknown): value is OverlayRect {
  if (!value || typeof value !== 'object') {
    return false
  }

  const { x, y, width, height } = value as Record<string, unknown>

  return finite(x, y, width, height)
}

/** The helper's window rect (physical px, per-monitor DPI aware) in screen DIPs, or null when it is not a usable rect. */
export function sourceRectToDip(
  physical: unknown,
  screenToDipRect: (rect: OverlayRect) => OverlayRect
): OverlayRect | null {
  if (!isRect(physical) || physical.width <= 0 || physical.height <= 0) {
    return null
  }

  const dip = screenToDipRect({ x: physical.x, y: physical.y, width: physical.width, height: physical.height })

  return isRect(dip) && dip.width > 0 && dip.height > 0 ? dip : null
}

/**
 * The renderer's slot rect (CSS px, from `getBoundingClientRect()`) in screen DIPs: the window's
 * content origin plus the rect scaled by its zoom. Null unless it is a small rect inside the
 * window's content: the renderer only ever names its own chip thumbnail.
 */
export function slotRectToScreen(rect: unknown, content: OverlayRect, zoom: number): OverlayRect | null {
  if (!isRect(rect) || !finite(zoom) || zoom <= 0) {
    return null
  }

  const { x, y, width, height } = rect
  const inside =
    x >= -LAND_RECT_SLACK &&
    y >= -LAND_RECT_SLACK &&
    x + width <= content.width / zoom + LAND_RECT_SLACK &&
    y + height <= content.height / zoom + LAND_RECT_SLACK

  if (width <= 0 || height <= 0 || width > LAND_RECT_MAX || height > LAND_RECT_MAX || !inside) {
    return null
  }

  return { x: content.x + x * zoom, y: content.y + y * zoom, width: width * zoom, height: height * zoom }
}

const intersects = (a: OverlayRect, b: OverlayRect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** Every display the motion can cross: those meeting the source rect, the Hermes window or the slot. */
export function displaysToCover<T extends OverlayDisplay>(displays: readonly T[], rects: readonly OverlayRect[]): T[] {
  return displays.filter(display => rects.some(rect => intersects(display.bounds, rect)))
}

/** A global DIP rect relative to `display`'s top-left, as its overlay window draws it. */
export function toDisplayLocal(rect: OverlayRect, display: OverlayRect): OverlayRect {
  return { x: rect.x - display.x, y: rect.y - display.y, width: rect.width, height: rect.height }
}
