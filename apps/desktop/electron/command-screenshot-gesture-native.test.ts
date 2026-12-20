import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

import { test } from 'vitest'

import { WINDOWS_HELPER_SOURCES } from '../scripts/build-command-screenshot-monitor.mjs'
import { resolveWindowsFrameworkCompiler, WINDOWS_HUD_SOURCES } from '../scripts/build-hud-modifier-monitor.mjs'

// command-screenshot-gesture.cs is the chord state machine the Windows helper
// runs. Compile it with a script-replaying driver, using the in-box csc and the
// helper's own flags, and run it where that compiler ships: Windows.
test.skipIf(process.platform !== 'win32').each([
  { driver: 'CommandScreenshotGestureTest', sources: WINDOWS_HELPER_SOURCES['command-screenshot-monitor'], file: 'command-screenshot-gesture.test.cs' },
  { driver: 'HudModifierGestureTest', sources: WINDOWS_HUD_SOURCES, file: 'hud-modifier-gesture.test.cs' }
])(
  '$driver: Windows gestures fire only on their own clean chord',
  ({ driver, sources, file }) => {
    const dir = mkdtempSync(resolve(tmpdir(), 'hermes-screenshot-gesture-'))

    try {
      const binary = resolve(dir, 'gesture.exe')
      const source = (name: string) => resolve(import.meta.dirname, 'native', name)

      const build = spawnSync(
        resolveWindowsFrameworkCompiler(),
        [
          '/nologo',
          '/target:exe',
          '/platform:anycpu',
          '/optimize+',
          '/warnaserror+',
          `/out:${binary}`,
          '/reference:System.Windows.Forms.dll',
          `/main:${driver}`,
          ...sources.map(source),
          source(file)
        ],
        { encoding: 'utf8', timeout: 120_000 }
      )

      // csc reports compile errors on stdout.
      assert.equal(build.status, 0, `${build.stdout}${build.stderr}`)

      const run = spawnSync(binary, [], { encoding: 'utf8', timeout: 5_000 })

      assert.equal(run.status, 0, `${run.stdout}${run.stderr}`)
      assert.match(run.stdout, /assertions passed/)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  },
  150_000
)
