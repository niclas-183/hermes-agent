// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { animateAppshot } from './appshot-motion'

const ID = '0a1b2c3d'

interface FakeAnimation {
  target: Element
  cancel: () => void
  onfinish: (() => void) | null
  oncancel: (() => void) | null
}

let animations: FakeAnimation[] = []
let frames: FrameRequestCallback[] = []
let reducedMotion = false

/** The composer's row with appshot `ID`'s chip, its thumbnail laid out with a loaded image and its "+" badge. */
function stageChip(): HTMLElement {
  document.body.innerHTML = `<div data-slot="composer-attachments"><div data-appshot-id="${ID}"><button><span data-slot="appshot-thumb"><span data-slot="attachment-thumb"><img alt="" src="data:image/png;base64,AA=="></span><span data-slot="appshot-extras"></span></span></button></div></div>`
  const thumb = document.querySelector<HTMLElement>('[data-slot="attachment-thumb"]')!
  const image = thumb.querySelector('img')!
  thumb.getBoundingClientRect = () => new DOMRect(40, 600, 52, 32)
  Object.defineProperties(image, { naturalWidth: { value: 1600 }, naturalHeight: { value: 1000 } })

  return document.querySelector<HTMLElement>(`[data-appshot-id="${ID}"]`)!
}

function runFrames() {
  for (let guard = 0; frames.length && guard < 100; guard += 1) {
    frames.shift()!(performance.now())
  }
}

const overlays = () =>
  [...document.body.children].filter(node => node.getAttribute('data-slot') !== 'composer-attachments')

beforeEach(() => {
  animations = []
  frames = []
  reducedMotion = false
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reducedMotion && query.includes('reduce') }))
  Element.prototype.animate = vi.fn(function (this: Element) {
    const animation: FakeAnimation = { target: this, onfinish: null, oncancel: null, cancel: vi.fn() }
    animations.push(animation)

    return animation as unknown as Animation
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(Element.prototype, 'animate')
  document.body.innerHTML = ''
})

describe('appshot capture motion', () => {
  it('flashes and flies a card into the chip, then leaves no node behind', () => {
    stageChip()
    animateAppshot(ID)
    runFrames()

    expect(overlays()).toHaveLength(2)
    expect(overlays().every(node => node.classList.contains('pointer-events-none'))).toBe(true)

    animations.forEach(animation => animation.onfinish?.())
    expect(overlays()).toEqual([])
  })

  it('hides the "+" badge together with the thumbnail while the card flies in', () => {
    stageChip()
    animateAppshot(ID)
    runFrames()

    const badge = document.querySelector('[data-slot="appshot-extras"]')!
    const thumb = document.querySelector('[data-slot="attachment-thumb"]')!
    const hidden = animations.filter(({ target }) => target.contains(badge) && target.contains(thumb))

    expect(hidden).toHaveLength(1)
    expect(hidden[0].target.closest('[data-appshot-id]')).not.toBeNull()
  })

  it('cleans up as well when its animations are cancelled', () => {
    stageChip()
    animateAppshot(ID)
    runFrames()

    animations.forEach(animation => animation.oncancel?.())
    expect(overlays()).toEqual([])
  })

  it('only fades the chip in under reduced motion', () => {
    reducedMotion = true
    const chip = stageChip()
    animateAppshot(ID)
    runFrames()

    expect(overlays()).toEqual([])
    expect(animations.map(animation => animation.target)).toEqual([chip])
  })

  it('gives up quietly when the chip never shows', () => {
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(0)
    animateAppshot(ID)
    frames.shift()!(0)
    now.mockReturnValue(10_000)
    runFrames()

    expect(frames).toEqual([])
    expect(overlays()).toEqual([])
    expect(animations).toEqual([])
  })
})
