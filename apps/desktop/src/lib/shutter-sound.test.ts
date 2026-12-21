import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $appshotShutterSound } from '@/store/appshot-sound'
import { $hapticsMuted } from '@/store/haptics'

import { playShutterSound } from './shutter-sound'

const audio = vi.hoisted(() => ({ context: null as unknown }))

vi.mock('@/lib/audio-context', () => ({ getAudioContext: () => audio.context }))

// Minimal WebAudio doubles: enough to see which sources the click schedules and when they stop.
class FakeParam {
  setValueAtTime = vi.fn()
  exponentialRampToValueAtTime = vi.fn()
}

class FakeNode {
  connect = vi.fn()
}

class FakeSource extends FakeNode {
  start = vi.fn()
  stop = vi.fn()
}

class FakeContext {
  currentTime = 2
  sampleRate = 48_000
  destination = new FakeNode()
  sources: FakeSource[] = []
  noise: FakeSource[] = []
  filters: Array<FakeNode & { type: string; frequency: FakeParam; Q: FakeParam }> = []

  createGain = vi.fn(() => Object.assign(new FakeNode(), { gain: new FakeParam() }))

  createBuffer = vi.fn((_channels: number, length: number) => {
    const data = new Float32Array(length)

    return { getChannelData: () => data }
  })

  createBufferSource = vi.fn(() => {
    const source = Object.assign(new FakeSource(), { buffer: null as unknown })
    this.sources.push(source)
    this.noise.push(source)

    return source
  })

  createBiquadFilter = vi.fn(() => {
    const filter = Object.assign(new FakeNode(), { type: '', frequency: new FakeParam(), Q: new FakeParam() })
    this.filters.push(filter)

    return filter
  })

  createOscillator = vi.fn(() => {
    const osc = Object.assign(new FakeSource(), { type: '', frequency: new FakeParam() })
    this.sources.push(osc)

    return osc
  })
}

const created = (ac: FakeContext) =>
  [ac.createGain, ac.createBuffer, ac.createBufferSource, ac.createBiquadFilter, ac.createOscillator].reduce(
    (count, create) => count + create.mock.calls.length,
    0
  )

beforeEach(() => {
  $hapticsMuted.set(false)
  $appshotShutterSound.set(true)
})

afterEach(() => {
  audio.context = null
  $hapticsMuted.set(false)
  $appshotShutterSound.set(true)
})

describe('playShutterSound', () => {
  it('schedules two band-passed noise bursts and a thump into the speakers, each stopped within the click', () => {
    const ac = new FakeContext()
    audio.context = ac

    playShutterSound()

    expect(ac.noise).toHaveLength(2)
    expect(ac.createOscillator).toHaveBeenCalledOnce()
    expect(ac.filters.map(filter => filter.type)).toEqual(['bandpass', 'bandpass'])
    // The closing burst sits lower than the opening one.
    const [open, close] = ac.filters.map(filter => filter.frequency.setValueAtTime.mock.calls[0]![0] as number)
    expect(close).toBeLessThan(open!)
    expect(ac.createGain.mock.results[0]!.value.connect).toHaveBeenCalledWith(ac.destination)

    for (const source of ac.sources) {
      const [start] = source.start.mock.calls[0]!
      const [stop] = source.stop.mock.calls[0]!
      expect(start).toBeGreaterThanOrEqual(ac.currentTime)
      expect(stop).toBeGreaterThan(start)
      expect(stop - ac.currentTime).toBeLessThanOrEqual(0.2)
    }
  })

  it.each([
    ['sounds are muted', () => $hapticsMuted.set(true)],
    ['the shutter sound is turned off', () => $appshotShutterSound.set(false)]
  ])('creates nothing when %s', (_case, arrange) => {
    const ac = new FakeContext()
    audio.context = ac
    arrange()

    playShutterSound()

    expect(created(ac)).toBe(0)
  })

  it('stays quiet without throwing where WebAudio is unavailable', () => {
    audio.context = null

    expect(() => playShutterSound()).not.toThrow()
  })

  it('never throws when the context fails mid-call', () => {
    const ac = new FakeContext()
    ac.createBiquadFilter.mockImplementation(() => {
      throw new Error('context closed')
    })
    audio.context = ac

    expect(() => playShutterSound()).not.toThrow()
  })
})
