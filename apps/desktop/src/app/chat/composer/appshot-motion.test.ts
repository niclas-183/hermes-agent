// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fadeInAppshot, findAppshotThumb, settleAppshot } from './appshot-motion'

const ID = '0a1b2c3d'

interface FakeAnimation {
  target: Element
  keyframes: Keyframe[]
  options: number | KeyframeAnimationOptions
  cancel: () => void
  cancelled: boolean
  onfinish: (() => void) | null
}

let animations: FakeAnimation[] = []
let frames: FrameRequestCallback[] = []
let reducedMotion = false

/** The composer's row with appshot `ID`'s chip: its thumbnail laid out with a loaded image, its "+" badge and its label. */
function stageChip() {
  document.body.innerHTML = `<div data-slot="composer-attachments"><div data-appshot-id="${ID}"><button><span data-slot="appshot-thumb"><span data-slot="attachment-thumb"><img alt="" src="data:image/png;base64,AA=="></span><span data-slot="appshot-extras"></span></span><span data-slot="appshot-label">Notepad</span></button></div></div>`
  const thumb = document.querySelector<HTMLElement>('[data-slot="attachment-thumb"]')!
  const image = thumb.querySelector('img')!
  thumb.getBoundingClientRect = () => new DOMRect(40, 600, 52, 32)
  Object.defineProperties(image, { naturalWidth: { value: 1600 }, naturalHeight: { value: 1000 } })

  return {
    chip: document.querySelector<HTMLElement>(`[data-appshot-id="${ID}"]`)!,
    cover: document.querySelector<HTMLElement>('[data-slot="appshot-thumb"]')!,
    label: document.querySelector<HTMLElement>('[data-slot="appshot-label"]')!
  }
}

function runFrames() {
  for (let guard = 0; frames.length && guard < 100; guard += 1) {
    frames.shift()!(performance.now())
  }
}

// What is hidden right now: running animations that hold an element at opacity 0 throughout.
const hidden = () =>
  animations
    .filter(animation => !animation.cancelled && animation.keyframes.every(frame => frame.opacity === 0))
    .map(animation => animation.target)

const snapshot = () => document.body.innerHTML

beforeEach(() => {
  animations = []
  frames = []
  reducedMotion = false
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reducedMotion && query.includes('reduce') }))
  Element.prototype.animate = vi.fn(function (this: Element, keyframes: Keyframe[], options: number | KeyframeAnimationOptions) {
    const animation: FakeAnimation = {
      target: this,
      keyframes,
      options,
      onfinish: null,
      cancelled: false,
      cancel: () => {
        animation.cancelled = true
      }
    }
    animations.push(animation)

    return animation as unknown as Animation
  }) as unknown as Element['animate']
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(Element.prototype, 'animate')
  document.body.innerHTML = ''
})

describe('appshot landing in the composer', () => {
  it('finds the thumbnail and hides it, badge and label together, for the landing', async () => {
    const { cover, label } = stageChip()
    const found = findAppshotThumb(ID)
    runFrames()

    expect(await found).toEqual(new DOMRect(40, 600, 52, 32))
    expect(hidden()).toEqual([cover, label])
  })

  it('keeps the thumbnail hidden until the copy lands, then settles it and fades the label in', async () => {
    const { cover, label } = stageChip()
    const before = snapshot()
    const found = findAppshotThumb(ID)
    runFrames()
    await found

    settleAppshot(ID, 230)
    runFrames()
    vi.advanceTimersByTime(229)
    expect(hidden()).toEqual([cover, label])

    vi.advanceTimersByTime(1)
    expect(hidden()).toEqual([])
    const settle = animations.filter(animation => !animation.cancelled)
    expect(settle.map(animation => animation.target)).toEqual([cover, label])
    expect(settle[0]!.keyframes).toEqual([
      { opacity: 0, transform: 'scale(0.92)' },
      { opacity: 1, transform: 'scale(1)' }
    ])
    expect(settle[1]!.options).toMatchObject({ delay: 120, fill: 'backwards' })
    // No node added, no style left on the chip.
    expect(snapshot()).toBe(before)
  })

  it('hides the thumbnail itself when it was not found before the landing', () => {
    const { cover, label } = stageChip()
    settleAppshot(ID, 100)
    runFrames()

    expect(hidden()).toEqual([cover, label])
    vi.advanceTimersByTime(100)
    expect(hidden()).toEqual([])
  })

  it('only fades the chip in under reduced motion, or without a landing', async () => {
    reducedMotion = true
    let { chip } = stageChip()
    settleAppshot(ID, 200)
    runFrames()
    expect(animations.map(animation => animation.target)).toEqual([chip])
    expect(animations[0]!.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }])

    reducedMotion = false
    animations = []
    ;({ chip } = stageChip())
    const found = findAppshotThumb(ID)
    runFrames()
    await found
    fadeInAppshot(ID)
    runFrames()
    expect(hidden()).toEqual([])
    expect(animations.at(-1)).toMatchObject({ target: chip, keyframes: [{ opacity: 0 }, { opacity: 1 }] })
  })

  it('shows a held thumbnail again by itself if the landing never comes', async () => {
    stageChip()
    const found = findAppshotThumb(ID)
    runFrames()
    await found

    animations[0]!.onfinish?.()
    expect(hidden()).toEqual([])
  })

  it('gives up quietly when the chip never shows', async () => {
    const found = findAppshotThumb(ID)
    frames.shift()!(0)
    vi.advanceTimersByTime(10_000)
    runFrames()
    settleAppshot(ID, 100)
    vi.advanceTimersByTime(10_000)
    runFrames()

    expect(await found).toBeNull()
    expect(frames).toEqual([])
    expect(animations).toEqual([])
    expect(document.body.innerHTML).toBe('')
  })
})
