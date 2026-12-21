import { afterEach, describe, expect, it, vi } from 'vitest'

import { appshotTimingLine, createAppshotTiming } from './appshot-timing'

// Numbers and the fixed keys, in order, and nothing else.
const LINE = /^\[screenshot\] appshot timing:( (detect|main|policy|image|text|overlay|painted|slot|landed)=(\d+|-)){9}$/

const MS = 1_000_000n
// The chord's key at 5 s of uptime, on the helper's (and main's) clock.
const INPUT = 5_000n * MS

function setup() {
  const log = vi.fn<(line: string) => void>()
  let clock = INPUT
  const timing = createAppshotTiming({ log, now: () => clock, ttlMs: 10_000 })
  const at = (ms: number) => {
    clock = INPUT + BigInt(ms) * MS
  }

  return { log, timing, at }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('appshot timing', () => {
  it('writes one numbers-only line once the flight and the text are both done', async () => {
    const { log, timing, at } = setup()
    const text = Promise.withResolvers<void>()

    at(30)
    timing.begin('a', { inputNs: Number(INPUT), lineNs: Number(INPUT + 12n * MS) })
    timing.mark('a', 'policy')
    at(31)
    timing.text('a', text.promise)
    at(95)
    timing.mark('a', 'image')
    at(96)
    timing.mark('a', 'overlay')
    at(128)
    timing.mark('a', 'painted')
    at(400)
    timing.mark('a', 'slot')
    timing.landed('a', 180)
    // The text is still being read.
    expect(log).not.toHaveBeenCalled()

    at(700)
    text.resolve()
    await text.promise
    await Promise.resolve()

    expect(log.mock.calls).toEqual([['[screenshot] appshot timing: detect=12 main=30 policy=30 image=95 text=700 overlay=96 painted=128 slot=400 landed=580']])
    expect(log.mock.calls[0]![0]).toMatch(LINE)
    // Once only.
    timing.flightDone('a')
    timing.mark('a', 'slot')
    expect(log).toHaveBeenCalledOnce()
  })

  it('writes at once without a text read, with - for what did not happen', () => {
    const { log, timing, at } = setup()

    timing.begin('b', { inputNs: Number(INPUT) })
    at(800)
    timing.mark('b', 'image')
    timing.flightDone('b')

    expect(log.mock.calls).toEqual([['[screenshot] appshot timing: detect=- main=0 policy=- image=800 text=- overlay=- painted=- slot=- landed=-']])
  })

  it.each([
    ['in the future', Number(INPUT + 1n * MS)],
    ['more than 10 s old', Number(INPUT - 10_001n * MS)],
    ['missing', undefined]
  ])("counts from main's receipt when the helper's input time is %s", (_case, inputNs) => {
    const { log, timing, at } = setup()

    timing.begin('c', { inputNs, lineNs: Number(INPUT) })
    at(50)
    timing.mark('c', 'image')
    timing.flightDone('c')

    expect(log.mock.calls).toEqual([['[screenshot] appshot timing: detect=- main=0 policy=- image=50 text=- overlay=- painted=- slot=- landed=-']])
  })

  it("writes what it has at the request's lifetime, and ends the flight at the overlay's cap", async () => {
    vi.useFakeTimers()
    const { log, timing } = setup()

    timing.begin('d', {})
    timing.flightBy('d', 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(log).toHaveBeenCalledOnce()

    timing.begin('e', {})
    timing.text('e', new Promise(() => undefined))
    timing.flightDone('e')
    await vi.advanceTimersByTimeAsync(9_999)
    expect(log).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(log).toHaveBeenCalledTimes(2)
    expect(log.mock.calls.every(([line]) => LINE.test(line))).toBe(true)
  })

  it('drops every record without a line on clear, and keeps no more than a few', async () => {
    vi.useFakeTimers()
    const { log, timing } = setup()

    timing.begin('f', {})
    timing.clear()
    timing.flightDone('f')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(log).not.toHaveBeenCalled()

    for (let index = 0; index < 20; index += 1) {
      timing.begin(`g${index}`, {})
    }

    // The oldest were written early to make room, never more than one line each.
    expect(log.mock.calls.length).toBe(12)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(log.mock.calls.length).toBe(20)
  })

  it('formats an empty record', () => {
    expect(appshotTimingLine({})).toMatch(LINE)
  })
})
