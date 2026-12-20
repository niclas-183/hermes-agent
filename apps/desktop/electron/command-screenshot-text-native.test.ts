import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

import { test } from 'vitest'

import { uiAutomationReferences, WINDOWS_HELPER_SOURCES } from '../scripts/build-command-screenshot-monitor.mjs'
import { resolveWindowsFrameworkCompiler } from '../scripts/build-hud-modifier-monitor.mjs'

import { parseWindowTextResult, WINDOW_TEXT_DENIED_NAME_RULES } from './command-screenshot-text'

// command-screenshot-text-win.cs is the per-gesture UI Automation reader. Build
// it from the build's own sources, flags and references, plus a driver for its
// pure parts (fed the name samples command-screenshot-text.test.ts also checks),
// and run both where the in-box csc ships: Windows. No GUI target is needed: a
// handle that is no window must still yield one parseable line.
test.skipIf(process.platform !== 'win32')(
  'Windows window-text helper compiles, rejects bad arguments and prints one ASCII JSON line',
  () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'hermes-screenshot-text-'))

    try {
      const compiler = resolveWindowsFrameworkCompiler()
      const source = (name: string) => resolve(import.meta.dirname, 'native', name)
      const flags = ['/nologo', '/target:exe', '/platform:anycpu', '/optimize+', '/warnaserror+']
      const helper = resolve(dir, 'command-screenshot-text.exe')
      const driver = resolve(dir, 'command-screenshot-text-test.exe')

      const compile = (args: string[]) => {
        const build = spawnSync(compiler, [...flags, ...uiAutomationReferences(compiler), ...args], {
          encoding: 'utf8',
          timeout: 120_000
        })

        // csc reports compile errors on stdout.
        assert.equal(build.status, 0, `${build.stdout}${build.stderr}`)
      }

      const sources = WINDOWS_HELPER_SOURCES['command-screenshot-text'].map(source)
      compile([`/out:${helper}`, ...sources])
      compile([
        `/out:${driver}`,
        '/main:CommandScreenshotTextTest',
        ...sources,
        source('command-screenshot-text.test.cs')
      ])

      const checks = spawnSync(driver, [source('denied-names.samples.tsv'), WINDOW_TEXT_DENIED_NAME_RULES.join(',')], {
        encoding: 'utf8',
        timeout: 5_000
      })
      assert.equal(checks.status, 0, `${checks.stdout}${checks.stderr}`)
      assert.match(checks.stdout, /all assertions passed/)

      for (const args of [
        [],
        ['--dump-text'],
        ['--dump-text', 'abc'],
        ['--dump-text', '0'],
        ['--dump-text', '1', '--max-chars', '0'],
        ['--dump-text', '1', '--frobnicate', 'x']
      ]) {
        const run = spawnSync(helper, args, { encoding: 'utf8', timeout: 5_000 })
        assert.notEqual(run.status, 0, `accepted ${args.join(' ')}`)
        assert.equal(run.stdout, '')
      }

      // Handle 1 is never a window.
      const run = spawnSync(
        helper,
        ['--dump-text', '0x1', '--deny', 'keepassxc.exe', '--deny-names', WINDOW_TEXT_DENIED_NAME_RULES.join(',')],
        { encoding: 'utf8', timeout: 5_000 }
      )
      assert.equal(run.status, 0, run.stderr)
      assert.equal(run.stdout, '{"status":"unavailable","reason":"no-window"}\n')
      assert.deepEqual(parseWindowTextResult(run.stdout), { status: 'unavailable', reason: 'no-window' })
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  },
  300_000
)
