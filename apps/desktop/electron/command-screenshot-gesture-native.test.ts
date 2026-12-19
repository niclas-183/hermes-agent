import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

import { test } from 'vitest'

import { resolveWindowsFrameworkCompiler } from '../scripts/build-hud-modifier-monitor.mjs'

// command-screenshot-gesture.cs is the chord state machine the Windows helper
// runs. Compile it with a script-replaying driver, using the in-box csc and the
// helper's own flags, and run it where that compiler ships: Windows.
test.skipIf(process.platform !== 'win32')(
  'Windows screenshot chord fires only on a clean, bounded pair of Alt or Ctrl keys',
  () => {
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
          source('command-screenshot-gesture.cs'),
          source('command-screenshot-gesture.test.cs')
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
