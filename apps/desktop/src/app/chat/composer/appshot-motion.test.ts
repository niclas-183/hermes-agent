// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  APPSHOT_HOLD_CAP_MS,
  enterAppshot,
  fadeAppshotSwap,
  fadeInAppshot,
  findAppshotThumb,
  forgetAppshot,
  holdAppshot,
  playAppshotEntrance,
  settleAppshot
} from './appshot-motion'
import { $appshotEntries, $readingAppshots, setAppshotReading } from './appshot-presence'

const ID = '0a1b2c3d'

interface FakeAnimation {
  target: Element
  keyframes: Keyframe[]
  options: number | KeyframeAnimationOptions
}

let animations: FakeAnimation[] = []
let frames: FrameRequestCallback[] = []
let reducedMotion = false

/** The composer's row with appshot `ID`'s chip: its thumbnail (with or without a decoded image), its "+" badge and its label. */
function stageChip({ decoded = true } = {}) {
  document.body.innerHTML = `<div data-slot="composer-attachments"><div data-appshot-id="${ID}"><button><span data-slot="appshot-thumb"><span data-slot="attachment-thumb"><img alt="" src="data:image/png;base64,AA=="></span><span data-slot="appshot-extras"></span></span><span data-slot="appshot-label">Notepad</span></button></div></div>`
  const thumb = document.querySelector<HTMLElement>('[data-slot="attachment-thumb"]')!
  const image = thumb.querySelector('img')!
  thumb.getBoundingClientRect = () => new DOMRect(40, 600, 52, 32)
  Object.defineProperty(image, 'naturalWidth', { configurable: true, value: decoded ? 1600 : 0 })

  return {
    chip: document.querySelector<HTMLElement>(`[data-appshot-id="${ID}"]`)!,
    cover: document.querySelector<HTMLElement>('[data-slot="appshot-thumb"]')!,
    image,
    label: document.querySelector<HTMLElement>('[data-slot="appshot-label"]')!
  }
}

function runFrames() {
  for (let guard = 0; frames.length && guard < 100; guard += 1) {
    frames.shift()!(performance.now())
  }
}

const entry = () => $appshotEntries.get()[ID]
const snapshot = () => document.body.innerHTML

beforeEach(() => {
  animations = []
  frames = []
  reducedMotion = false
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reducedMotion && query.includes('reduce') }))
  Element.prototype.animate = vi.fn(function (this: Element, keyframes: Keyframe[], options: number | KeyframeAnimationOptions) {
    animations.push({ target: this, keyframes, options })

    return {} as Animation
  }) as unknown as Element['animate']
})

afterEach(() => {
  forgetAppshot(ID)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(Element.prototype, 'animate')
  document.body.innerHTML = ''
  $appshotEntries.set({})
  $readingAppshots.set({})
})

describe('appshot landing in the composer', () => {
  it('finds the held thumbnail once its image is decoded, without touching it', async () => {
    const { image } = stageChip({ decoded: false })
    holdAppshot(ID)
    const found = findAppshotThumb(ID)
    runFrames()
    vi.advanceTimersByTime(100)
    Object.defineProperty(image, 'naturalWidth', { value: 1600 })
    runFrames()

    expect(await found).toEqual(new DOMRect(40, 600, 52, 32))
    expect(entry()).toBe('held')
    expect(animations).toEqual([])
  })

  it('finds a held chip whose composer mounts only after the search began (a revealed draft), within its bound', async () => {
    holdAppshot(ID)
    const found = findAppshotThumb(ID)
    runFrames()
    vi.advanceTimersByTime(250)
    // The revealed draft's composer mounts with the chip, held from its first render.
    stageChip()
    runFrames()

    expect(await found).toEqual(new DOMRect(40, 600, 52, 32))
    expect(entry()).toBe('held')
  })

  it('keeps the chip held until the copy lands, then shows it, settling the thumbnail and fading the label in', () => {
    const { chip, cover, label } = stageChip()
    const before = snapshot()
    holdAppshot(ID)
    settleAppshot(ID, 230)

    vi.advanceTimersByTime(229)
    expect(entry()).toBe('held')
    expect(animations).toEqual([])

    vi.advanceTimersByTime(1)
    expect(entry()).toBeUndefined()
    expect(animations.map(animation => animation.target)).toEqual([chip, cover, label])
    // The chip is whole within the copy's 60 ms land fade (no dip, no pop), the thumbnail settles
    // over 150 ms, and the label follows.
    expect(animations[0]!.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }])
    expect(animations[0]!.options).toMatchObject({ duration: 60 })
    expect(animations[1]!.keyframes).toEqual([{ transform: 'scale(0.94)' }, { transform: 'scale(1)' }])
    expect(animations[1]!.options).toMatchObject({ duration: 150 })
    expect(animations[2]!.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }])
    expect(animations[2]!.options).toMatchObject({ delay: 60, duration: 150, fill: 'backwards' })
    // No node added, no style left on the chip.
    expect(snapshot()).toBe(before)
  })

  it('fades a held chip in when no landing comes, once', () => {
    const { chip } = stageChip()
    holdAppshot(ID)

    fadeInAppshot(ID)
    fadeInAppshot(ID)
    settleAppshot(ID, 0)
    vi.advanceTimersByTime(APPSHOT_HOLD_CAP_MS)

    expect(entry()).toBeUndefined()
    expect(animations).toEqual([{ target: chip, keyframes: [{ opacity: 0 }, { opacity: 1 }], options: expect.objectContaining({ duration: 170 }) }])
  })

  it('shows a held chip by itself after the cap if the landing never comes', () => {
    const { chip } = stageChip()
    holdAppshot(ID)

    vi.advanceTimersByTime(APPSHOT_HOLD_CAP_MS - 1)
    expect(entry()).toBe('held')

    vi.advanceTimersByTime(1)
    expect(entry()).toBeUndefined()
    expect(animations.map(animation => animation.target)).toEqual([chip])
  })

  it('never animates a chip that was not held, and plays an entering chip’s fade-in once, on its first commit', () => {
    const { chip } = stageChip()
    fadeInAppshot(ID)
    settleAppshot(ID, 0)
    vi.advanceTimersByTime(0)
    expect(animations).toEqual([])

    enterAppshot(ID)
    playAppshotEntrance(ID, chip)
    playAppshotEntrance(ID, chip)

    expect(entry()).toBeUndefined()
    expect(animations).toEqual([{ target: chip, keyframes: [{ opacity: 0 }, { opacity: 1 }], options: expect.objectContaining({ duration: 170 }) }])
  })

  it('gives up quietly when the chip never shows, and forgets an appshot that left the draft', async () => {
    holdAppshot(ID)
    setAppshotReading(ID, true)
    const found = findAppshotThumb(ID)
    vi.advanceTimersByTime(10_000)
    runFrames()

    expect(await found).toBeNull()
    expect(frames).toEqual([])

    forgetAppshot(ID)
    vi.advanceTimersByTime(APPSHOT_HOLD_CAP_MS)
    expect($appshotEntries.get()).toEqual({})
    expect($readingAppshots.get()).toEqual({})
    expect(animations).toEqual([])
    expect(document.body.innerHTML).toBe('')
  })

  it('fades what the window text changed in place, and nothing under reduced motion', () => {
    const { label } = stageChip()
    fadeAppshotSwap(label)
    expect(animations).toEqual([{ target: label, keyframes: [{ opacity: 0 }, { opacity: 1 }], options: expect.objectContaining({ duration: 150 }) }])

    reducedMotion = true
    fadeAppshotSwap(label)
    expect(animations).toHaveLength(1)
  })
})
