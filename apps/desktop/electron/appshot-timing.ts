/**
 * One desktop.log line per Windows appshot with when each phase happened, so the flash's latency
 * can be measured on a real machine. Integer milliseconds from the chord's input: the helper's
 * `inputNs` is QPC time, which on Windows is the clock `process.hrtime.bigint()` reads (ChordClock
 * in command-screenshot-monitor-win.cs), so main measures its own phases against it directly. An
 * implausible helper time (in the future, or older than 10 s) falls back to main's receipt.
 *
 * `painted=-` means the overlay failed, or its first frame came after the line was written (say,
 * after `landed` with no text pending).
 *
 * Numbers and fixed keys only: never a title, path, text, process name or reason word.
 */
export const APPSHOT_TIMING_KEYS = ['detect', 'main', 'policy', 'image', 'text', 'overlay', 'painted', 'slot', 'landed'] as const
export type AppshotTimingKey = (typeof APPSHOT_TIMING_KEYS)[number]
type Values = Partial<Record<AppshotTimingKey, number>>

const NS_PER_MS = 1_000_000n
const PLAUSIBLE_AGE_NS = 10_000_000_000n
// Requests are one at a time; a few are left only by a renderer that never asked.
const RECORDS_MAX = 8

/** `-` for a phase that did not happen. */
export function appshotTimingLine(values: Values): string {
  const fields = APPSHOT_TIMING_KEYS.map(key => `${key}=${values[key] === undefined ? '-' : Math.max(0, Math.round(values[key]))}`)

  return `[screenshot] appshot timing: ${fields.join(' ')}`
}

interface Timers {
  set(callback: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const defaultTimers: Timers = {
  set: (callback, ms) => {
    const handle = setTimeout(callback, ms)
    handle.unref?.()

    return handle
  },
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export interface AppshotTimingDeps {
  log(line: string): void
  /** Monotonic nanoseconds: `process.hrtime.bigint()`. */
  now?: () => bigint
  /** The request's lifetime: the line is written by then, whatever is still missing. */
  ttlMs: number
  timers?: Timers
}

export interface AppshotTiming {
  /** The chord reached main: the helper's `inputNs` and `lineNs` (its capture line, after the gate). */
  begin(id: string, helper: { inputNs?: number; lineNs?: number }): void
  /** A phase happened now; the first time counts. */
  mark(id: string, key: Exclude<AppshotTimingKey, 'detect' | 'main' | 'landed'>): void
  /** A text read started: the line waits for it to settle. */
  text(id: string, read: Promise<unknown>): void
  /** The overlay's copy lands in `inMs`: the flight is over. */
  landed(id: string, inMs: number): void
  /** No flight now or ever (no overlay, Hermes stayed behind, no image). */
  flightDone(id: string): void
  /** The flight ends by `ms` from now at the latest (the overlay's own cap). */
  flightBy(id: string, ms: number): void
  /** Drops every record without a line (settings changed, aborted, disposed). */
  clear(): void
}

interface TimingRecord {
  origin: bigint
  values: Values
  text: 'none' | 'pending' | 'done'
  flown: boolean
  timers: unknown[]
}

export function createAppshotTiming({ log, now = () => process.hrtime.bigint(), ttlMs, timers = defaultTimers }: AppshotTimingDeps): AppshotTiming {
  const records = new Map<string, TimingRecord>()

  const ms = (record: TimingRecord, at: bigint) => Number((at - record.origin) / NS_PER_MS)

  const drop = (id: string) => {
    records.get(id)?.timers.forEach(timers.clear)
    records.delete(id)
  }

  const write = (id: string) => {
    const record = records.get(id)

    if (record) {
      drop(id)
      log(appshotTimingLine(record.values))
    }
  }

  const settle = (id: string) => {
    const record = records.get(id)

    if (record?.flown && record.text !== 'pending') {
      write(id)
    }
  }

  const flightDone = (id: string) => {
    const record = records.get(id)

    if (record) {
      record.flown = true
      settle(id)
    }
  }

  // A helper time on main's clock: not in the future, and not older than 10 s.
  const plausible = (value: number | undefined, received: bigint) => {
    if (value === undefined) {
      return undefined
    }

    const at = BigInt(value)

    return at <= received && received - at <= PLAUSIBLE_AGE_NS ? at : undefined
  }

  return {
    begin(id, { inputNs, lineNs }) {
      drop(id)

      for (const old of records.keys()) {
        if (records.size < RECORDS_MAX) {
          break
        }

        write(old)
      }

      const received = now()
      const input = plausible(inputNs, received)
      const line = input === undefined ? undefined : plausible(lineNs, received)
      const record: TimingRecord = { origin: input ?? received, values: {}, text: 'none', flown: false, timers: [] }
      record.values.main = ms(record, received)

      if (line !== undefined && input !== undefined && line >= input) {
        record.values.detect = ms(record, line)
      }

      records.set(id, record)
      record.timers.push(timers.set(() => write(id), ttlMs))
    },

    mark(id, key) {
      const record = records.get(id)

      if (record && record.values[key] === undefined) {
        record.values[key] = ms(record, now())
      }
    },

    text(id, read) {
      const record = records.get(id)

      if (!record) {
        return
      }

      record.text = 'pending'
      void read.then(() => {
        if (records.get(id) === record) {
          record.values.text ??= ms(record, now())
          record.text = 'done'
          settle(id)
        }
      })
    },

    landed(id, inMs) {
      const record = records.get(id)

      if (record) {
        record.values.landed ??= ms(record, now()) + inMs
        record.flown = true
        settle(id)
      }
    },

    flightDone,

    flightBy(id, after) {
      records.get(id)?.timers.push(timers.set(() => flightDone(id), after))
    },

    clear() {
      for (const id of [...records.keys()]) {
        drop(id)
      }
    }
  }
}
