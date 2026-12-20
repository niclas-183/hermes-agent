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

  it('names window text after its app as an ASCII slug, and a plain paste as pasted content', async () => {
    const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    scratch.push(hermesHome)

    const names = await Promise.all(
      ['Microsoft Word', 'Grüße / ../Ärger!!', '日本語', 'A'.repeat(80), undefined].map(async name =>
        path.basename(await writeComposerPaste(hermesHome, 'window body', name))
      )
    )

    expect(names[0]).toMatch(/^microsoft-word_window_text_[\w-]+\.txt$/)
    expect(names[1]).toMatch(/^gr-e-rger_window_text_[\w-]+\.txt$/)
    expect(names[2]).toMatch(/^window_window_text_[\w-]+\.txt$/)
    expect(names[3]).toMatch(new RegExp(`^${'a'.repeat(40)}_window_text_[\\w-]+\\.txt$`))
    expect(names[4]).toMatch(/^pasted_content_[\w-]+\.txt$/)

    for (const name of names) {
      expect(fs.readFileSync(path.join(hermesHome, COMPOSER_PASTES_DIRNAME, name), 'utf8')).toBe('window body')
    }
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
    const windowText = await writeComposerPaste(hermesHome, 'window body', 'Notepad')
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
    const outside = path.join(hermesHome, 'notes_window_text_2026_abcdef.txt')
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
