import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type AppshotRaise, mayRaiseForAppshot, raiseForAppshot, type RaiseWindow } from './appshot-raise'
import type { NativeRaiseResult } from './command-screenshot-monitor'

const HWND = 0x1234
const PID = 4242

// A window whose focus Windows grants (or not) when focus() runs; `calls` records the order.
function fakeWindow({ minimized = false, focusable = true } = {}) {
  const calls: string[] = []
  let focused = false
  let destroyed = false

  const win: RaiseWindow = {
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    restore: () => void calls.push('restore'),
    show: () => void calls.push('show'),
    focus: () => {
      calls.push('focus')
      focused = focusable
    },
    isFocused: () => focused,
    flashFrame: flag => void calls.push(`flash:${flag}`)
  }

  return { win, calls, destroy: () => (destroyed = true), focusLater: () => (focused = true) }
}

function setup(win: RaiseWindow, overrides: Partial<AppshotRaise> = {}) {
  const nativeRaise = vi.fn(async (_hwnd: number, _pid: number): Promise<NativeRaiseResult> => 'ok')
  const log = vi.fn<(line: string) => void>()
  const options: AppshotRaise = {
    win,
    after: 'forward',
    chordAt: 10_000,
    now: 11_000,
    handle: HWND,
    pid: PID,
    nativeRaise,
    log,
    ...overrides
  }

  return { nativeRaise, log, run: () => raiseForAppshot(options) }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('raiseForAppshot', () => {
  it('forward right after the chord: restores, shows, raises natively with its own handle and pid, then focuses', async () => {
    const { win, calls } = fakeWindow({ minimized: true })
    const { nativeRaise, log, run } = setup(win)
    nativeRaise.mockImplementation(async () => {
      calls.push('native')

      return 'ok'
    })

    await expect(run()).resolves.toBe('front')
    expect(calls).toEqual(['restore', 'show', 'native', 'focus'])
    expect(nativeRaise).toHaveBeenCalledExactlyOnceWith(HWND, PID)
    expect(log).not.toHaveBeenCalled()
  })

  it('accepts a window that becomes focused during the check', async () => {
    const { win, focusLater } = fakeWindow({ focusable: false })
    const { run } = setup(win)
    const result = run()
    await vi.advanceTimersByTimeAsync(90)
    focusLater()
    await vi.advanceTimersByTimeAsync(30)

    await expect(result).resolves.toBe('front')
  })

  it('falls back to the taskbar flash, with one bounded log line, when Hermes never comes to the front', async () => {
    const { win, calls } = fakeWindow({ focusable: false })
    const { log, nativeRaise, run } = setup(win)
    nativeRaise.mockResolvedValue('refused')
    let settled: unknown = 'pending'
    void run().then(value => (settled = value))

    await vi.advanceTimersByTimeAsync(270)
    expect(settled).toBe('pending')
    await vi.advanceTimersByTimeAsync(30)
    expect(settled).toBe('background')
    expect(calls).toEqual(['show', 'focus', 'flash:true'])
    expect(log.mock.calls).toEqual([['appshot raise: refused']])

    await vi.advanceTimersByTimeAsync(2000)
    expect(calls.at(-1)).toBe('flash:false')
  })

  it('says not-foreground when the native raise went through but focus did not stick', async () => {
    const { win } = fakeWindow({ focusable: false })
    const { log, run } = setup(win)
    const result = run()
    await vi.advanceTimersByTimeAsync(300)

    await expect(result).resolves.toBe('background')
    expect(log.mock.calls).toEqual([['appshot raise: not-foreground']])
    expect(log.mock.calls.flat().join('')).not.toContain(String(HWND))
  })

  it('never raises natively outside the window after the chord, but still shows, focuses and checks', async () => {
    for (const chordAt of [7_999, undefined, 11_001]) {
      const { win, calls } = fakeWindow({ focusable: false })
      const { nativeRaise, log, run } = setup(win, { chordAt, now: 11_000 })
      const result = run()
      await vi.advanceTimersByTimeAsync(300)

      await expect(result).resolves.toBe('background')
      expect(nativeRaise).not.toHaveBeenCalled()
      expect(calls.slice(0, 2)).toEqual(['show', 'focus'])
      expect(log.mock.calls).toEqual([['appshot raise: not-foreground']])
    }

    const { win } = fakeWindow()
    const { nativeRaise, run } = setup(win, { chordAt: 8_000, now: 11_000 })
    await expect(run()).resolves.toBe('front')
    expect(nativeRaise).toHaveBeenCalledOnce()
  })

  it('background: flashes the taskbar only, never shows, focuses or raises', async () => {
    const { win, calls } = fakeWindow({ minimized: true })
    const { nativeRaise, log, run } = setup(win, { after: 'background' })

    await expect(run()).resolves.toBe('background')
    expect(calls).toEqual(['flash:true'])
    expect(nativeRaise).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(calls).toEqual(['flash:true', 'flash:false'])
    expect(log).not.toHaveBeenCalled()
  })

  it('returns false for a destroyed window, before or during the raise', async () => {
    const gone = fakeWindow()
    gone.destroy()
    const before = setup(gone.win)
    await expect(before.run()).resolves.toBe(false)
    expect(before.nativeRaise).not.toHaveBeenCalled()
    expect(gone.calls).toEqual([])

    const closing = fakeWindow()
    const during = setup(closing.win)
    during.nativeRaise.mockImplementation(async () => {
      closing.destroy()

      return 'ok'
    })
    await expect(during.run()).resolves.toBe(false)
    expect(closing.calls).toEqual(['show'])

    const later = fakeWindow({ focusable: false })
    const waiting = setup(later.win)
    const result = waiting.run()
    await vi.advanceTimersByTimeAsync(60)
    later.destroy()
    await vi.advanceTimersByTimeAsync(30)
    await expect(result).resolves.toBe(false)
    expect(later.calls).not.toContain('flash:true')
  })
})

describe('mayRaiseForAppshot', () => {
  it('allows the native raise only for forward, within 3 s after a known chord', () => {
    expect(mayRaiseForAppshot('forward', 1_000, 4_000)).toBe(true)
    expect(mayRaiseForAppshot('forward', 1_000, 1_000)).toBe(true)
    expect(mayRaiseForAppshot('forward', 1_000, 4_001)).toBe(false)
    expect(mayRaiseForAppshot('forward', 1_000, 999)).toBe(false)
    expect(mayRaiseForAppshot('forward', undefined, 1_000)).toBe(false)
    expect(mayRaiseForAppshot('background', 1_000, 1_001)).toBe(false)
  })
})
