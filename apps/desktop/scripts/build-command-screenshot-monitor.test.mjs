import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(),
}))

const { execFileSync } = await import('node:child_process')
const { buildCommandScreenshotMonitor, uiAutomationReferences } = await import('./build-command-screenshot-monitor.mjs')

afterEach(() => {
  vi.mocked(execFileSync).mockReset()
})

// The helper shells out to xcrun; pin the argv contract (not the toolchain),
// so a non-macOS CI host still proves what the macOS build will run.
describe('buildCommandScreenshotMonitor argv', () => {
  it('uses the paired sysroot or delegates SDK selection to xcrun', () => {
    for (const sysroot of ['/Developer/SDKs/MacOSX.sdk', null]) {
      const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-argv-'))
      const staging = path.resolve(distDir, `native/command-screenshot-monitor.${process.pid}.tmp/command-screenshot-monitor`)
      fs.mkdirSync(path.dirname(staging), { recursive: true })
      fs.writeFileSync(staging, 'staged')

      try {
        const out = buildCommandScreenshotMonitor({ distDir, platform: 'darwin', sysroot })
        const [cmd, argv] = vi.mocked(execFileSync).mock.lastCall
        expect(cmd).toBe('xcrun')
        expect(argv.slice(0, 3)).toEqual(sysroot
          ? ['clang', '-isysroot', sysroot]
          : ['--sdk', 'macosx', 'clang'])
        expect(out).toBe(path.resolve(distDir, 'native/command-screenshot-monitor'))
      } finally {
        fs.rmSync(distDir, { recursive: true, force: true })
      }
    }
  })

  it('is a no-op off macOS', () => {
    const distDir = path.join(os.tmpdir(), 'csm-never')

    expect(buildCommandScreenshotMonitor({ distDir, platform: 'linux' })).toBeNull()
    expect(execFileSync).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')('leaves the Windows helper to a Windows host', () => {
    const distDir = path.join(os.tmpdir(), 'csm-never')

    expect(buildCommandScreenshotMonitor({ distDir, platform: 'win32' })).toBeNull()
    expect(execFileSync).not.toHaveBeenCalled()
  })
})

// The in-box csc does not search its WPF folder, where the UIA client lives.
describe('uiAutomationReferences', () => {
  it('references the UIA client assemblies next to the chosen compiler', () => {
    expect(uiAutomationReferences('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe')).toEqual([
      '/reference:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF\\UIAutomationClient.dll',
      '/reference:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF\\UIAutomationTypes.dll',
      '/reference:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF\\WindowsBase.dll',
    ])
  })
})
