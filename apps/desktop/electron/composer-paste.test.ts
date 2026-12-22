import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { COMPOSER_PASTES_DIRNAME, deleteComposerPaste, writeComposerPaste } from './composer-paste'

const scratch: string[] = []
const STAMP = '2026-12-22_11-12-28'
const ID = '0a1b2c3d'

afterEach(() => {
  for (const dir of scratch.splice(0)) {
    fs.rmSync(dir, { force: true, recursive: true })
  }
})

describe('writeComposerPaste', () => {
  it('lands the paste directly under <HERMES_HOME>/composer-pastes so the backend admits it', async () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)

    const filePath = await writeComposerPaste(hermesHome, 'pasted body')

    expect(path.dirname(filePath)).toBe(path.join(hermesHome, COMPOSER_PASTES_DIRNAME))
    expect(fs.readFileSync(filePath, 'utf8')).toBe('pasted body')
  })

  it('names the window text of an appshot after its app (an ASCII slug), capture time and id', async () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)
    const names: string[] = []

    for (const app of ['Microsoft Word', 'Grüße / ../Ärger!!', '日本語', 'A'.repeat(80), undefined]) {
      names.push(path.basename(await writeComposerPaste(hermesHome, 'window body', { app, id: ID, stamp: STAMP })))
    }

    expect(names).toEqual([
      `appshot_microsoft-word_${STAMP}_${ID}.txt`,
      `appshot_gr-e-rger_${STAMP}_${ID}.txt`,
      `appshot_window_${STAMP}_${ID}.txt`,
      `appshot_${'a'.repeat(40)}_${STAMP}_${ID}.txt`,
      // The app was removed (or none was known): the name says none either.
      `appshot_${STAMP}_${ID}.txt`
    ])

    for (const name of names) {
      expect(fs.readFileSync(path.join(hermesHome, COMPOSER_PASTES_DIRNAME, name), 'utf8')).toBe('window body')
    }
  })

  it('names a plain paste as pasted content, whatever the time', async () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 10, 12, 28, 321), toFake: ['Date'] })

    try {
      expect(path.basename(await writeComposerPaste(hermesHome, 'pasted body'))).toMatch(
        /^pasted_content_2026-12-22_10-12-28-321_[0-9a-f]{6}\.txt$/
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('writes a rewrite beside the file it replaces, never over it, also when two race', async () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)
    const appshot = { app: 'Helium', id: ID, stamp: STAMP }

    const first = await writeComposerPaste(hermesHome, 'first', appshot)
    const [second, third] = await Promise.all(['second', 'third'].map(body => writeComposerPaste(hermesHome, body, appshot)))

    expect(path.basename(first)).toBe(`appshot_helium_${STAMP}_${ID}.txt`)
    expect([second!, third!].map(file => path.basename(file)).sort()).toEqual([
      `appshot_helium_${STAMP}_${ID}-2.txt`,
      `appshot_helium_${STAMP}_${ID}-3.txt`
    ])
    expect([first, second!, third!].map(file => fs.readFileSync(file, 'utf8'))).toEqual(['first', 'second', 'third'])
  })

  it('gives up, overwriting nothing, when every name it may take is taken', async () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)
    const appshot = { id: ID, stamp: STAMP }
    const written: string[] = []

    const fill = async () => {
      for (let turn = 0; turn < 1000; turn += 1) {
        written.push(await writeComposerPaste(hermesHome, String(turn), appshot))
      }
    }

    await expect(fill()).rejects.toMatchObject({ code: 'EEXIST' })
    expect(written.map(file => fs.readFileSync(file, 'utf8'))).toEqual(written.map((_file, turn) => String(turn)))
    // The last name it may take is still one the delete knows.
    await expect(deleteComposerPaste(hermesHome, written.at(-1)!)).resolves.toBe(true)
  })

  it('refuses an id or a stamp that is not one, and writes nothing', async () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)

    for (const id of ['', '0A1B2C3D', '0a1b2c3', '0a1b2c3d4', '../../x1', '0a1b2c3g']) {
      await expect(writeComposerPaste(hermesHome, 'body', { app: 'Notepad', id, stamp: STAMP }), id).rejects.toMatchObject({
        code: 'invalid-appshot-id'
      })
    }

    for (const stamp of ['', '2026-12-22', '../../x_11-12-28']) {
      await expect(writeComposerPaste(hermesHome, 'body', { app: 'Notepad', id: ID, stamp }), stamp).rejects.toMatchObject({
        code: 'invalid-appshot-stamp'
      })
    }

    expect(fs.existsSync(path.join(hermesHome, COMPOSER_PASTES_DIRNAME))).toBe(false)
  })
})

describe('deleteComposerPaste', () => {
  const home = () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)

    return hermesHome
  }

  it('deletes a file writeComposerPaste wrote, and reports one already gone', async () => {
    const hermesHome = home()
    const written: string[] = []

    // The same appshot twice: the second is its `-2`.
    for (const appshot of [
      { app: 'Notepad', id: ID, stamp: STAMP },
      { app: 'Notepad', id: ID, stamp: STAMP },
      { app: 'A'.repeat(80), id: ID, stamp: STAMP },
      { app: `${'a'.repeat(39)} - Browser`, id: ID, stamp: STAMP },
      { app: '日本語', id: ID, stamp: STAMP },
      { id: ID, stamp: STAMP },
      undefined
    ]) {
      written.push(await writeComposerPaste(hermesHome, 'body', appshot))
    }

    for (const file of written) {
      await expect(deleteComposerPaste(hermesHome, file), file).resolves.toBe(true)
      expect(fs.existsSync(file)).toBe(false)
      await expect(deleteComposerPaste(hermesHome, file), file).resolves.toBe(false)
    }
  })

  it('refuses any path but a generated file directly in composer-pastes, and leaves it on disk', async () => {
    const hermesHome = home()
    const dir = path.join(hermesHome, COMPOSER_PASTES_DIRNAME)
    const kept = await writeComposerPaste(hermesHome, 'kept')
    const outside = path.join(hermesHome, `appshot_notes_${STAMP}_${ID}.txt`)
    fs.writeFileSync(outside, 'secret')
    const config = path.join(hermesHome, 'config.yaml')
    fs.writeFileSync(config, 'model: x')
    fs.mkdirSync(path.join(dir, 'nested'))
    const nested = path.join(dir, 'nested', 'pasted_content_2026_abcdef.txt')
    fs.writeFileSync(nested, 'nested')

    for (const filePath of [
      outside,
      config,
      nested,
      path.join(dir, '..', 'config.yaml'),
      `${dir}/../${path.basename(hermesHome)}/config.yaml`,
      path.join(dir, 'other.txt'),
      path.join(dir, 'notes_window_text_2026_abcdef.txt'),
      path.join(dir, `notes_appshot_${ID}_2026-12-22_10-12-28-321_abcdef.txt`),
      path.join(dir, `appshot_notes_${STAMP}_0A1B2C3D.txt`),
      path.join(dir, `appshot_notes_${ID}.txt`),
      path.join(dir, `appshot_Notes_${STAMP}_${ID}.txt`),
      path.join(dir, `appshot_notes_${STAMP}_${ID}-.txt`),
      path.join(dir, `appshot_${STAMP}_${ID}_abcdef.png`),
      ...['---', '-notes', 'notes-', 'my--notes', 'a'.repeat(41)].map(slug => path.join(dir, `appshot_${slug}_${STAMP}_${ID}.txt`)),
      path.join(dir, `appshot_notes_9999-99-99_99-99-99_${ID}.txt`),
      ...['-0', '-1', '-02', '-100', '-2-2'].map(copy => path.join(dir, `appshot_notes_${STAMP}_${ID}${copy}.txt`)),
      path.join(dir, `${path.basename(kept, '.txt')}.yaml`),
      path.relative(process.cwd(), kept),
      dir
    ]) {
      await expect(deleteComposerPaste(hermesHome, filePath), filePath).rejects.toMatchObject({ code: 'invalid-path' })
    }

    expect([outside, config, nested, kept].map(file => fs.readFileSync(file, 'utf8'))).toEqual([
      'secret',
      'model: x',
      'nested',
      'kept'
    ])
  })

  // A file symlink needs Developer Mode or admin rights on Windows.
  it.skipIf(process.platform === 'win32')('refuses a generated-looking symlink and keeps both ends', async () => {
    const hermesHome = home()
    await writeComposerPaste(hermesHome, 'creates the directory')
    const config = path.join(hermesHome, 'config.yaml')
    fs.writeFileSync(config, 'model: x')
    const link = path.join(hermesHome, COMPOSER_PASTES_DIRNAME, 'pasted_content_link_abcdef.txt')
    fs.symlinkSync(config, link)

    await expect(deleteComposerPaste(hermesHome, link)).rejects.toMatchObject({ code: 'invalid-path' })
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(config, 'utf8')).toBe('model: x')
  })
})
