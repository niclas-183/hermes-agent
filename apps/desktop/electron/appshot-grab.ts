/**
 * The Windows early grab's files, main's side. When its gate allows it, the resident helper grabs the
 * chord's window itself and writes it as `<32 hex>.png` into this private directory (WindowGrabber in
 * command-screenshot-monitor-win.cs), then names the file on a grab line. Main never takes a path from
 * the helper: it joins only a name of that exact form onto its own directory, validates the PNG, and
 * deletes the file whatever happens, as soon as the line arrives, so no grab outlives its line. What a
 * killed helper left behind goes when the monitor next starts, and at dispose.
 */
import { mkdirSync, readdirSync, rmdirSync, rmSync } from 'node:fs'
import { readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'

export const GRAB_FILE = /^[0-9a-f]{32}\.png$/

/** The helper's failure codes, a fixed set: never a title, a path or text. */
export const GRAB_FAILURES = ['moved', 'printwindow', 'blank', 'encode', 'write'] as const
export type GrabFailure = (typeof GRAB_FAILURES)[number]

/** What an `appshot grab:` line says: the helper's code, a file main rejected, no line in time, or a stale policy. */
export type GrabCode = GrabFailure | 'invalid' | 'timeout' | 'stale'

/** One grab line: a file name, or why there is none. */
export interface GrabMessage {
  type: 'grab'
  seq: number
  file?: string
  failed?: GrabFailure
  /** When the file was written, on the chord's clock (`inputNs`). */
  grabNs?: number
}

export type GrabResult = { png: Uint8Array } | { code: GrabCode } | { cancelled: true }

/** How long a request waits for its grab line, from the chord, before it takes the fallback capture. */
export const GRAB_WAIT_MS = 1500
/** The longest edge, as the fallback capture bounds it (`captureSelectedWindow`'s `maxEdge`). */
const MAX_EDGE = 4096
const MAX_BYTES = 64 * 1024 * 1024
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** The file system the grabs touch: sync around the helper's start and at quit, async per grab. */
export interface GrabFs {
  mkdirSync(dir: string, options: { recursive: true; mode: number }): unknown
  readdirSync(dir: string): string[]
  rmSync(file: string, options: { force: true }): void
  rmdirSync(dir: string): void
  stat(file: string): Promise<{ size: number }>
  readFile(file: string): Promise<Uint8Array>
  rm(file: string, options: { force: true }): Promise<void>
}

const nodeFs: GrabFs = {
  mkdirSync,
  readdirSync: dir => readdirSync(dir),
  rmSync,
  rmdirSync,
  stat,
  readFile,
  rm
}

export interface AppshotGrabsDeps {
  /** Main's own directory; the helper gets it as `--grab-dir`. */
  dir: string
  /** The PNG's size in pixels, or null when it does not decode (Electron's nativeImage in production). */
  decode(png: Uint8Array): { width: number; height: number } | null
  fs?: GrabFs
  waitMs?: number
}

export interface AppshotGrabs {
  /** Before the helper starts: the directory exists (owner only) and holds no leftover grab. */
  start(): void
  /** The chord `seq`'s grab: settles on its line, or with `timeout` after `waitMs`. */
  expect(seq: number): Promise<GrabResult>
  /** A grab line: read when a request waits for it, and the file deleted in every case. */
  arrive(grab: GrabMessage): Promise<void>
  /** Every waiting request settles `cancelled`; their lines, when they come, only delete their files. */
  clear(): void
  /** At quit: no waiter, no leftover, no directory. */
  dispose(): void
}

const edge = (value: number) => Number.isInteger(value) && value >= 1 && value <= MAX_EDGE

export function createAppshotGrabs({ dir, decode, fs = nodeFs, waitMs = GRAB_WAIT_MS }: AppshotGrabsDeps): AppshotGrabs {
  const waiting = new Map<number, (result: GrabResult) => void>()

  const clearLeftovers = () => {
    for (const name of fs.readdirSync(dir)) {
      if (GRAB_FILE.test(name)) {
        fs.rmSync(path.join(dir, name), { force: true })
      }
    }
  }

  // A PNG within the byte cap whose pixels decode to 1..4096 on both edges, else null.
  const read = async (file: string): Promise<Uint8Array | null> => {
    try {
      const { size } = await fs.stat(file)

      if (size < PNG_SIGNATURE.length || size > MAX_BYTES) {
        return null
      }

      const png = await fs.readFile(file)
      const image = PNG_SIGNATURE.every((byte, index) => png[index] === byte) ? decode(png) : null

      return image && edge(image.width) && edge(image.height) ? png : null
    } catch {
      // Gone, unreadable or undecodable: the fallback capture runs.
      return null
    }
  }

  const clear = () => {
    for (const settle of [...waiting.values()]) {
      settle({ cancelled: true })
    }
  }

  return {
    start() {
      clear()

      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        clearLeftovers()
      } catch {
        // The helper finds no directory and never grabs early: every appshot takes main's path.
      }
    },

    expect(seq) {
      return new Promise(resolve => {
        let timer: ReturnType<typeof setTimeout> | undefined

        const settle = (result: GrabResult) => {
          clearTimeout(timer)

          if (waiting.get(seq) === settle) {
            waiting.delete(seq)
          }

          resolve(result)
        }

        waiting.get(seq)?.({ cancelled: true })
        waiting.set(seq, settle)
        timer = setTimeout(() => settle({ code: 'timeout' }), waitMs)
        timer.unref?.()
      })
    },

    async arrive({ seq, file, failed }) {
      const settle = waiting.get(seq)

      if (failed) {
        settle?.({ code: failed })

        return
      }

      // Never joined, never opened: only a name of the helper's own form is a file of ours.
      if (!file || !GRAB_FILE.test(file)) {
        settle?.({ code: 'invalid' })

        return
      }

      const target = path.join(dir, file)
      let png: Uint8Array | null = null

      try {
        if (settle) {
          png = await read(target)
        }
      } finally {
        // Gone before anyone gets the image; a failed delete is swept when the monitor next starts.
        await fs.rm(target, { force: true }).catch(() => undefined)
      }

      settle?.(png ? { png } : { code: 'invalid' })
    },

    clear,

    dispose() {
      clear()

      try {
        clearLeftovers()
        fs.rmdirSync(dir)
      } catch {
        // Already gone, or holds files that are not ours: left as it is.
      }
    }
  }
}
