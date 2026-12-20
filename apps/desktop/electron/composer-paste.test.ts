import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { COMPOSER_PASTES_DIRNAME, deleteComposerPaste, writeComposerPaste } from './composer-paste'

const scratch: string[] = []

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

  it('names the window text of an appshot after its app (an ASCII slug) and its id, and a plain paste as pasted content', async () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)

    const names = await Promise.all(
      ['Microsoft Word', 'Grüße / ../Ärger!!', '日本語', 'A'.repeat(80), undefined].map(async app =>
        path.basename(
          await writeComposerPaste(hermesHome, 'window body', app === undefined ? undefined : { app, id: '0a1b2c3d' })
        )
      )
    )

    expect(names[0]).toMatch(/^microsoft-word_appshot_0a1b2c3d_[\w-]+\.txt$/)
    expect(names[1]).toMatch(/^gr-e-rger_appshot_0a1b2c3d_[\w-]+\.txt$/)
    expect(names[2]).toMatch(/^window_appshot_0a1b2c3d_[\w-]+\.txt$/)
    expect(names[3]).toMatch(new RegExp(`^${'a'.repeat(40)}_appshot_0a1b2c3d_[\\w-]+\\.txt$`))
    expect(names[4]).toMatch(/^pasted_content_[\w-]+\.txt$/)

    for (const name of names) {
      expect(fs.readFileSync(path.join(hermesHome, COMPOSER_PASTES_DIRNAME, name), 'utf8')).toBe('window body')
    }
  })

  it('refuses an appshot id that is not 8 lower-case hex chars, and writes nothing', async () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)

    for (const id of ['', '0A1B2C3D', '0a1b2c3', '0a1b2c3d4', '../../x1', '0a1b2c3g']) {
      await expect(writeComposerPaste(hermesHome, 'body', { app: 'Notepad', id }), id).rejects.toMatchObject({
        code: 'invalid-appshot-id'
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
    const windowText = await writeComposerPaste(hermesHome, 'window body', { app: 'Notepad', id: '0a1b2c3d' })
    const paste = await writeComposerPaste(hermesHome, 'pasted body')

    await expect(deleteComposerPaste(hermesHome, windowText)).resolves.toBe(true)
    await expect(deleteComposerPaste(hermesHome, paste)).resolves.toBe(true)
    expect(fs.existsSync(windowText) || fs.existsSync(paste)).toBe(false)
    await expect(deleteComposerPaste(hermesHome, windowText)).resolves.toBe(false)
  })

  it('refuses any path but a generated file directly in composer-pastes, and leaves it on disk', async () => {
    const hermesHome = home()
    const dir = path.join(hermesHome, COMPOSER_PASTES_DIRNAME)
    const kept = await writeComposerPaste(hermesHome, 'kept')
    const outside = path.join(hermesHome, 'notes_appshot_0a1b2c3d_2026_abcdef.txt')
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
      path.join(dir, 'notes_appshot_0A1B2C3D_2026_abcdef.txt'),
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
