import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

import { test } from 'vitest'

import { monitorReferences, WINDOWS_HELPER_SOURCES } from '../scripts/build-command-screenshot-monitor.mjs'
import { resolveWindowsFrameworkCompiler, WINDOWS_HUD_SOURCES } from '../scripts/build-hud-modifier-monitor.mjs'

import { readOptions } from './appshot-policy'
import { WINDOW_GUARD_ARGS } from './command-screenshot-text'

const source = (name: string) => resolve(import.meta.dirname, 'native', name)

// command-screenshot-gesture.cs is the chord state machine the Windows helper
// runs. Compile it with a script-replaying driver, using the in-box csc and the
// helper's own flags and references, and run it where that compiler ships:
// Windows. The appshot driver also checks the early grab's gate against the
// site samples matchSite is checked against, with the default sensitive list,
// and the deny classes against the name samples, with main's own arguments.
test.skipIf(process.platform !== 'win32').each([
  {
    driver: 'CommandScreenshotGestureTest',
    sources: WINDOWS_HELPER_SOURCES['command-screenshot-monitor'],
    file: 'command-screenshot-gesture.test.cs',
    references: monitorReferences,
    args: () => [
      source('site-match.samples.tsv'),
      readOptions().sensitive.join('|'),
      source('denied-names.samples.tsv'),
      ...WINDOW_GUARD_ARGS
    ]
  },
  {
    driver: 'HudModifierGestureTest',
    sources: WINDOWS_HUD_SOURCES,
    file: 'hud-modifier-gesture.test.cs',
    references: () => ['/reference:System.Windows.Forms.dll'],
    args: () => []
  }
])(
  '$driver: Windows gestures fire only on their own clean chord',
  ({ driver, sources, file, references, args }) => {
    const dir = mkdtempSync(resolve(tmpdir(), 'hermes-screenshot-gesture-'))

    try {
      const binary = resolve(dir, 'gesture.exe')
      const compiler = resolveWindowsFrameworkCompiler()

      const build = spawnSync(
        compiler,
        [
          '/nologo',
          '/target:exe',
          '/platform:anycpu',
          '/optimize+',
          '/warnaserror+',
          `/out:${binary}`,
          ...references(compiler),
          `/main:${driver}`,
          ...sources.map(source),
          source(file)
        ],
        { encoding: 'utf8', timeout: 120_000 }
      )

      // csc reports compile errors on stdout.
      assert.equal(build.status, 0, `${build.stdout}${build.stderr}`)

      const run = spawnSync(binary, args(), { encoding: 'utf8', timeout: 5_000 })

      assert.equal(run.status, 0, `${run.stdout}${run.stderr}`)
      assert.match(run.stdout, /assertions passed/)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  },
  150_000
)
