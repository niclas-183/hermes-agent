import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(),
}))

const { execFileSync } = await import('node:child_process')
const { buildCommandScreenshotMonitor, monitorReferences, uiAutomationReferences, WINDOWS_HELPER_SOURCES } =
  await import('./build-command-screenshot-monitor.mjs')
const native = await import('./prepared-native-deps.mjs')
const { WINDOWS_HUD_SOURCES } = await import('./build-hud-modifier-monitor.mjs')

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

// A prepared build reused after one of a helper's sources changed would ship a stale helper.
describe('WINDOWS_HELPER_SOURCES', () => {
  it('are all prepared native inputs: changing any one asks for preparation again', () => {
    const source = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-inputs-'))

    try {
      const app = path.join(source, 'apps/desktop')
      const out = path.join(app, 'build/native-deps')
      fs.mkdirSync(path.join(out, 'node-pty'), { recursive: true })
      fs.writeFileSync(path.join(out, 'node-pty/package.json'), '{}')
      fs.cpSync(path.join(import.meta.dirname, '../electron/native'), path.join(app, 'electron/native'), { recursive: true })
      fs.writeFileSync(path.join(source, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
      fs.writeFileSync(path.join(app, 'package.json'), '{}')
      const selection = { source, nativeDeps: out, platform: 'win32', arch: 'x64' }
      native.recordNativeInputs({ ...selection, out })

      for (const name of new Set([...Object.values(WINDOWS_HELPER_SOURCES).flat(), ...WINDOWS_HUD_SOURCES])) {
        const file = path.join(app, 'electron/native', name)
        const original = fs.readFileSync(file)
        fs.appendFileSync(file, '\n// changed\n')
        expect(() => native.readNativeInputs(selection), name).toThrow(/run preparation again/)
        fs.writeFileSync(file, original)
        expect(native.readNativeInputs(selection)).toBe(fs.realpathSync(out))
      }
    } finally {
      fs.rmSync(source, { recursive: true, force: true })
    }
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

  // The resident monitor draws its early grab with GDI+ and reads an address bar with UIA.
  it('gives the resident monitor Windows Forms, System.Drawing and the UIA client', () => {
    const compiler = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'

    expect(monitorReferences(compiler)).toEqual([
      '/reference:System.Windows.Forms.dll',
      '/reference:System.Drawing.dll',
      ...uiAutomationReferences(compiler),
    ])
  })
})
