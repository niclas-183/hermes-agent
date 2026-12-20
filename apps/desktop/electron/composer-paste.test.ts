import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { COMPOSER_PASTES_DIRNAME, writeComposerPaste } from './composer-paste'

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
