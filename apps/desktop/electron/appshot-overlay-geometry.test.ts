import { describe, expect, it } from 'vitest'

import {
  displaysToCover,
  type OverlayDisplay,
  type OverlayRect,
  slotRectToScreen,
  sourceRectToDip,
  toDisplayLocal
} from './appshot-overlay-geometry'

interface FakeMonitor {
  id: number
  physical: OverlayRect
  scale: number
  dip: OverlayRect
}

const overlap = (a: OverlayRect, b: OverlayRect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

/**
 * Windows' per-monitor DIP layout, as Electron's `screen.screenToDipRect(null, rect)` maps it: the
 * display the rect overlaps most, its physical offset divided by that display's scale.
 */
function windowsScreen(monitors: FakeMonitor[]) {
  const screenToDipRect = (rect: OverlayRect): OverlayRect => {
    const monitor = monitors.reduce((best, next) => (overlap(next.physical, rect) > overlap(best.physical, rect) ? next : best))

    return {
      x: monitor.dip.x + (rect.x - monitor.physical.x) / monitor.scale,
      y: monitor.dip.y + (rect.y - monitor.physical.y) / monitor.scale,
      width: rect.width / monitor.scale,
      height: rect.height / monitor.scale
    }
  }

  return { screenToDipRect, displays: monitors.map(({ id, dip }): OverlayDisplay => ({ id, bounds: dip })) }
}

const monitor = (id: number, scale: number, physical: OverlayRect, dipOrigin = { x: physical.x, y: physical.y }) => ({
  id,
  scale,
  physical,
  dip: { ...dipOrigin, width: physical.width / scale, height: physical.height / scale }
})

describe('the source window in screen DIPs', () => {
  it.each([
    [1, { x: 100, y: 50, width: 800, height: 600 }],
    [1.5, { x: 150, y: 75, width: 1200, height: 900 }],
    [2, { x: 200, y: 100, width: 1600, height: 1200 }]
  ])('maps the physical rect at %s× scaling to the same DIP rect', (scale, physical) => {
    const { screenToDipRect } = windowsScreen([monitor(1, scale, { x: 0, y: 0, width: 1920 * scale, height: 1080 * scale })])

    expect(sourceRectToDip(physical, screenToDipRect)).toEqual({ x: 100, y: 50, width: 800, height: 600 })
  })

  it('maps a window on a secondary display left of and above the primary to negative DIPs', () => {
    const { screenToDipRect } = windowsScreen([
      monitor(1, 1.5, { x: 0, y: 0, width: 2880, height: 1620 }),
      monitor(2, 1, { x: -1920, y: 0, width: 1920, height: 1080 }),
      monitor(3, 1.25, { x: 0, y: -1350, width: 2400, height: 1350 }, { x: 0, y: -1080 })
    ])

    expect(sourceRectToDip({ x: -1800, y: 100, width: 800, height: 600 }, screenToDipRect)).toEqual({
      x: -1800,
      y: 100,
      width: 800,
      height: 600
    })
    expect(sourceRectToDip({ x: 250, y: -1250, width: 1000, height: 750 }, screenToDipRect)).toEqual({
      x: 200,
      y: -1000,
      width: 800,
      height: 600
    })
  })

  it("uses each display's own scale when the primary is at 150% and the secondary at 100%", () => {
    const { screenToDipRect } = windowsScreen([
      monitor(1, 1.5, { x: 0, y: 0, width: 2880, height: 1620 }),
      // Windows lays the secondary out at the primary's DIP edge.
      monitor(2, 1, { x: 2880, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0 })
    ])

    expect(sourceRectToDip({ x: 300, y: 150, width: 1200, height: 900 }, screenToDipRect)).toEqual({
      x: 200,
      y: 100,
      width: 800,
      height: 600
    })
    expect(sourceRectToDip({ x: 2980, y: 100, width: 800, height: 600 }, screenToDipRect)).toEqual({
      x: 2020,
      y: 100,
      width: 800,
      height: 600
    })
  })

  it('refuses a rect that is not one', () => {
    const { screenToDipRect } = windowsScreen([monitor(1, 1, { x: 0, y: 0, width: 1920, height: 1080 })])

    for (const bad of [undefined, null, 'rect', { x: 0, y: 0, width: 0, height: 10 }, { x: Number.NaN, y: 0, width: 10, height: 10 }]) {
      expect(sourceRectToDip(bad, screenToDipRect)).toBeNull()
    }

    expect(sourceRectToDip({ x: 0, y: 0, width: 10, height: 10 }, () => ({ x: 0, y: 0, width: Infinity, height: 1 }))).toBeNull()
  })
})

describe("the composer slot in screen DIPs", () => {
  const content = { x: 100, y: 50, width: 1200, height: 800 }

  it("adds the window's content origin to the rect scaled by its zoom", () => {
    expect(slotRectToScreen({ x: 40, y: 600, width: 52, height: 32 }, content, 1.25)).toEqual({
      x: 150,
      y: 800,
      width: 65,
      height: 40
    })
    expect(slotRectToScreen({ x: 40, y: 600, width: 52, height: 32 }, content, 1)).toEqual({
      x: 140,
      y: 650,
      width: 52,
      height: 32
    })
  })

  it.each([
    ['NaN', { x: Number.NaN, y: 600, width: 52, height: 32 }],
    ['a string', { x: '40', y: 600, width: 52, height: 32 }],
    ['huge', { x: 0, y: 0, width: 900, height: 600 }],
    ['negative-size', { x: 40, y: 600, width: -52, height: 32 }],
    ['empty', { x: 40, y: 600, width: 0, height: 32 }],
    ['out of the window (right)', { x: 950, y: 600, width: 52, height: 32 }],
    ['out of the window (above)', { x: 40, y: -60, width: 52, height: 32 }],
    ['not an object', 42]
  ])('rejects a %s rect', (_name, rect) => {
    expect(slotRectToScreen(rect, content, 1.25)).toBeNull()
  })

  it('rejects a zoom that is not a positive number', () => {
    expect(slotRectToScreen({ x: 40, y: 600, width: 52, height: 32 }, content, 0)).toBeNull()
    expect(slotRectToScreen({ x: 40, y: 600, width: 52, height: 32 }, content, Number.NaN)).toBeNull()
  })
})

describe('the displays an appshot overlay covers', () => {
  const left = { id: 2, bounds: { x: -1920, y: 0, width: 1920, height: 1080 } }
  const primary = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }
  const above = { id: 3, bounds: { x: 0, y: -1080, width: 1920, height: 1080 } }

  it('covers the source display and the Hermes display, and nothing else', () => {
    const source = { x: -1500, y: 100, width: 800, height: 600 }
    const hermes = { x: 900, y: 200, width: 900, height: 700 }

    expect(displaysToCover([primary, left, above], [source, hermes])).toEqual([primary, left])
    expect(displaysToCover([primary, left, above], [hermes])).toEqual([primary])
  })

  it('covers both displays a window straddles', () => {
    expect(displaysToCover([primary, left, above], [{ x: -200, y: -100, width: 400, height: 300 }])).toEqual([
      primary,
      left,
      above
    ])
  })

  it("draws a global rect relative to the display's corner", () => {
    expect(toDisplayLocal({ x: -1500, y: 100, width: 800, height: 600 }, left.bounds)).toEqual({
      x: 420,
      y: 100,
      width: 800,
      height: 600
    })
    expect(toDisplayLocal({ x: 100, y: -980, width: 10, height: 10 }, above.bounds)).toEqual({ x: 100, y: 100, width: 10, height: 10 })
  })
})
