#!/usr/bin/env node
// Build-time only: the shipped app never needs clang, Xcode tools or a .NET SDK.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { retryHeld } from '../../../scripts/build/frontend-common.mjs'
import { resolveWindowsFrameworkCompiler } from './build-hud-modifier-monitor.mjs'
import { macosSysroot, xcrunClangArgv } from './macos-sysroot.mjs'

const script = fileURLToPath(import.meta.url)
const root = resolve(dirname(script), '..')

// `platform` and `sysroot` are injectable so tests can exercise the branches
// without redefining process.platform or shelling out to xcode-select.
export function buildCommandScreenshotMonitor({
  source = resolve(root, '../..'),
  distDir = resolve(source, 'apps/desktop/dist'),
  platform = process.platform,
  sysroot,
} = {}) {
  if (platform === 'win32') return buildWindows({ source, distDir })
  if (platform !== 'darwin') return null
  const output = resolve(distDir, 'native/command-screenshot-monitor')
  // ld64 signs the Mach-O ad hoc with its output FILE NAME as the identifier, so a pid-suffixed
  // staging name made every build's bytes differ and the native-deps input never compared
  // equal. Stage under the final name inside a private directory instead.
  const stagingDir = `${output}.${process.pid}.tmp`
  const staging = join(stagingDir, basename(output))
  mkdirSync(stagingDir, { recursive: true })
  const sdk = sysroot === undefined ? macosSysroot() : sysroot
  try {
    execFileSync('xcrun', [
      ...xcrunClangArgv(sdk),
      '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=11.0',
      '-fobjc-arc', '-fblocks', '-O2', '-Wall', '-Wextra',
      '-framework', 'Cocoa', '-framework', 'CoreGraphics',
      resolve(source, 'apps/desktop/electron/native/command-screenshot-monitor.m'), '-o', staging,
    ], { stdio: 'inherit', timeout: 120_000 })
    chmodSync(staging, 0o755)
    renameSync(staging, output)
    // electron-builder signs this Mach-O with the app; dist/** is already asarUnpack.
    console.log(`built ${output} (arm64 + x86_64)`)
    return output
  } finally {
    rmSync(stagingDir, { recursive: true, force: true })
  }
}

// The managed UI Automation client ships with WPF, in the WPF folder next to
// the in-box csc, which does not search there by default.
export function uiAutomationReferences(compiler) {
  return ['UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll']
    .map(name => `/reference:${win32.join(win32.dirname(compiler), 'WPF', name)}`)
}

// The resident monitor's assemblies: Windows Forms for its message window, System.Drawing for
// the early grab's PNG and UI Automation for its address-bar check before that grab.
export function monitorReferences(compiler) {
  return ['/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', ...uiAutomationReferences(compiler)]
}

// The C# files csc compiles into each Windows helper, from electron/native. The
// native tests build from this same table, and every file in it is an input of
// the prepared native build (prepared-native-deps.mjs, desktop_build_cache.py).
export const WINDOWS_HELPER_SOURCES = {
  'command-screenshot-monitor': [
    'raw-input-win.cs', 'window-identity-win.cs', 'denied-names-win.cs', 'address-bar-win.cs',
    'command-screenshot-monitor-win.cs', 'command-screenshot-gesture.cs',
  ],
  'command-screenshot-text': [
    'window-identity-win.cs', 'denied-names-win.cs', 'address-bar-win.cs', 'command-screenshot-text-win.cs',
  ],
}

// Windows' in-box .NET Framework compiler, the same flags as the HUD helper. A
// cross-host Windows package is refused by the HUD builder, so skip it here.
function buildWindows({ source, distDir }) {
  if (process.platform !== 'win32') return null
  const compiler = resolveWindowsFrameworkCompiler()
  const nativeSource = name => resolve(source, 'apps/desktop/electron/native', name)
  const compile = (name, args) => {
    const output = resolve(distDir, `native/${name}.exe`)
    const stagingDir = `${output}.${process.pid}.tmp`
    const staging = join(stagingDir, basename(output))
    mkdirSync(stagingDir, { recursive: true })
    try {
      execFileSync(compiler, [
        '/nologo', '/target:exe', '/platform:anycpu', '/optimize+', '/warnaserror+', `/out:${staging}`, ...args,
      ], { stdio: 'inherit', timeout: 120_000 })
      // A scanner opens the exe the compiler just wrote; wait it out like publication does.
      retryHeld(() => renameSync(staging, output))
      console.log(`built ${output}`)
      return output
    } finally {
      rmSync(stagingDir, { recursive: true, force: true })
    }
  }
  const sources = name => WINDOWS_HELPER_SOURCES[name].map(nativeSource)
  const output = compile('command-screenshot-monitor', [
    ...monitorReferences(compiler), ...sources('command-screenshot-monitor'),
  ])
  // One short-lived process per gesture with window text on, killable by main.
  compile('command-screenshot-text', [
    ...uiAutomationReferences(compiler), ...sources('command-screenshot-text'),
  ])
  return output
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 2 || args[0] !== '--out-dir')) {
    throw new Error('Usage: build-command-screenshot-monitor.mjs [--out-dir PATH]')
  }
  buildCommandScreenshotMonitor(args.length ? { distDir: resolve(args[1]) } : {})
}
