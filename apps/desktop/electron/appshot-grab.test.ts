import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createAppshotGrabs, type GrabFs } from './appshot-grab'

const ROOT = path.join(path.sep, 'tmp', 'hermes-appshot')
const DIR = path.join(ROOT, String(process.pid))
const NAME = `${'0123456789abcdef'.repeat(2)}.png`
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

/** An in-memory directory that records every path the grabs open or delete. */
function memoryFs(files: Record<string, Uint8Array> = {}) {
  const store = new Map(Object.entries(files).map(([name, bytes]) => [path.join(DIR, name), bytes]))
  const opened: string[] = []
  let dir = false

  const fs: GrabFs = {
    mkdirSync: vi.fn((_dir: string, _options: { recursive: true }) => {
      dir = true
    }),
    readdirSync: () => [...store.keys()].map(file => path.basename(file)),
    rmSync: vi.fn((file: string) => void store.delete(file)),
    rmdirSync: vi.fn(() => {
      if (store.size > 0) {
        throw new Error('ENOTEMPTY')
      }

      dir = false
    }),
    stat: async file => {
      opened.push(file)
      const bytes = store.get(file)

      if (!bytes) {
        throw new Error('ENOENT')
      }

      return { size: bytes.length }
    },
    readFile: async file => {
      opened.push(file)

      return store.get(file)!
    },
    rm: vi.fn(async (file: string) => void store.delete(file))
  }

  return { fs, store, opened, hasDir: () => dir }
}

const decodes = (width = 800, height = 600) => vi.fn((_png: Uint8Array) => ({ width, height }))

afterEach(() => {
  vi.useRealTimers()
})

describe('appshot grabs', () => {
  it('hands a valid grab to the request waiting for it and deletes the file', async () => {
    const { fs, store } = memoryFs({ [NAME]: PNG })
    const grabs = createAppshotGrabs({ root: ROOT, fs, decode: decodes() })
    const result = grabs.expect(7)

    await grabs.arrive({ type: 'grab', seq: 7, file: NAME })

    expect(await result).toEqual({ png: PNG })
    expect(store.size).toBe(0)
  })

  it.each([
    ['not a PNG', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), decodes()],
    ['undecodable', PNG, vi.fn(() => null)],
    ['an edge of 0', PNG, decodes(0, 600)],
    ['an edge over 4096', PNG, decodes(4097, 600)]
  ])('rejects a grab that is %s, and still deletes it', async (_case, bytes, decode) => {
    const { fs, store } = memoryFs({ [NAME]: bytes })
    const grabs = createAppshotGrabs({ root: ROOT, fs, decode })
    const result = grabs.expect(1)

    await grabs.arrive({ type: 'grab', seq: 1, file: NAME })

    expect(await result).toEqual({ code: 'invalid' })
    expect(store.size).toBe(0)
  })

  it('rejects a grab over the byte cap without reading it', async () => {
    const { fs, store } = memoryFs({ [NAME]: PNG })
    const readFile = vi.spyOn(fs, 'readFile')
    vi.spyOn(fs, 'stat').mockResolvedValue({ size: 64 * 1024 * 1024 + 1 })
    const grabs = createAppshotGrabs({ root: ROOT, fs, decode: decodes() })
    const result = grabs.expect(1)

    await grabs.arrive({ type: 'grab', seq: 1, file: NAME })

    expect(await result).toEqual({ code: 'invalid' })
    expect(readFile).not.toHaveBeenCalled()
    expect(store.size).toBe(0)
  })

  it('never opens or deletes a name that is not its own form', async () => {
    const { fs, opened } = memoryFs()
    const grabs = createAppshotGrabs({ root: ROOT, fs, decode: decodes() })

    for (const file of ['../secret.png', `${NAME.toUpperCase()}`, `${NAME}.png`, 'C:\\x.png', `a/${NAME}`, '']) {
      const result = grabs.expect(3)
      await grabs.arrive({ type: 'grab', seq: 3, file })
      expect(await result).toEqual({ code: 'invalid' })
    }

    expect(opened).toEqual([])
    expect(fs.rm).not.toHaveBeenCalled()
  })

  it("passes the helper's failure code on", async () => {
    const grabs = createAppshotGrabs({ root: ROOT, fs: memoryFs().fs, decode: decodes() })
    const result = grabs.expect(4)

    await grabs.arrive({ type: 'grab', seq: 4, failed: 'blank' })

    expect(await result).toEqual({ code: 'blank' })
  })

  it('deletes a grab nobody waits for: unknown, late, or for a cleared request', async () => {
    vi.useFakeTimers()
    const { fs, store, opened } = memoryFs({ [NAME]: PNG })
    const grabs = createAppshotGrabs({ root: ROOT, fs, decode: decodes(), waitMs: 1500 })

    await grabs.arrive({ type: 'grab', seq: 99, file: NAME })
    expect(store.size).toBe(0)

    const late = grabs.expect(5)
    await vi.advanceTimersByTimeAsync(1500)
    expect(await late).toEqual({ code: 'timeout' })
    store.set(path.join(DIR, NAME), PNG)
    await grabs.arrive({ type: 'grab', seq: 5, file: NAME })
    expect(store.size).toBe(0)

    const cancelled = grabs.expect(6)
    grabs.clear()
    expect(await cancelled).toEqual({ cancelled: true })
    store.set(path.join(DIR, NAME), PNG)
    await grabs.arrive({ type: 'grab', seq: 6, file: NAME })
    expect(store.size).toBe(0)
    // Nothing was read for a grab nobody wanted.
    expect(opened).toEqual([])
  })

  it('clears leftovers at start, only of its own form, and removes the directory at dispose', () => {
    const { fs, store, hasDir } = memoryFs({ [NAME]: PNG, 'notes.txt': PNG })
    const grabs = createAppshotGrabs({ root: ROOT, fs, decode: decodes() })

    grabs.start()
    expect(hasDir()).toBe(true)
    expect([...store.keys()]).toEqual([path.join(DIR, 'notes.txt')])

    store.set(path.join(DIR, NAME), PNG)
    const waiting = grabs.expect(1)
    grabs.dispose()
    expect([...store.keys()]).toEqual([path.join(DIR, 'notes.txt')])
    // Not ours to delete: the directory stays with it.
    expect(hasDir()).toBe(true)
    store.clear()
    grabs.dispose()
    expect(hasDir()).toBe(false)

    return expect(waiting).resolves.toEqual({ cancelled: true })
  })
})

describe('the grab directories of several Hermes processes', () => {
  let root = ''

  beforeEach(() => {
    root = path.join(mkdtempSync(path.join(os.tmpdir(), 'hermes-grabs-')), 'hermes-appshot')
  })

  afterEach(() => {
    rmSync(path.dirname(root), { recursive: true, force: true })
  })

  const leave = (folder: string, name = NAME) => {
    mkdirSync(path.join(root, folder), { recursive: true })
    writeFileSync(path.join(root, folder, name), PNG)

    return path.join(root, folder, name)
  }

  it("lets a second copy start and quit without touching the first one's grabs", async () => {
    const first = createAppshotGrabs({ root, decode: decodes() })
    // Another process that is running: the one that started this test.
    const second = createAppshotGrabs({ root, pid: process.ppid, decode: decodes() })
    first.start()
    const result = first.expect(1)
    writeFileSync(path.join(first.dir, NAME), PNG)

    second.start()
    writeFileSync(path.join(second.dir, NAME), PNG)
    second.dispose()
    expect(existsSync(second.dir)).toBe(false)

    await first.arrive({ type: 'grab', seq: 1, file: NAME })
    expect(await result).toEqual({ png: expect.objectContaining({ length: PNG.length }) })
    first.dispose()
    expect(readdirSync(root)).toEqual([])
  })

  it('removes the directories of processes that are gone, and nothing else', () => {
    const { pid: gone } = spawnSync(process.execPath, ['--version'])
    leave(String(gone))
    const kept = [leave(String(process.ppid)), leave('notes'), leave(`${gone}.old`), leave('0')]
    writeFileSync(path.join(root, NAME), PNG)

    createAppshotGrabs({ root, decode: decodes() }).start()

    expect(existsSync(path.join(root, String(gone)))).toBe(false)
    expect([...kept, path.join(root, NAME)].filter(file => !existsSync(file))).toEqual([])
  })
})
