import { type SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  extractWindowText,
  isWindowTextDenied,
  parseWindowTextResult,
  resolveCommandScreenshotTextPath,
  toScreenshotTextResult,
  WINDOW_TEXT_DENIED_PROCESSES,
  windowTextSkipLog
} from './command-screenshot-text'

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  kill = vi.fn((_signal?: NodeJS.Signals) => true)
}

function helper(child = new FakeChild()) {
  const spawn = vi.fn((_command: string, _args: string[], _options: SpawnOptions) => child)

  return { child, spawn }
}

// The helper's real stdout: one line, pure ASCII.
const line = (value: object) =>
  `${JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\r\n`

const ok = {
  status: 'ok',
  process: 'notepad.exe',
  app: 'Notepad',
  text: 'Grüße\n\ud83d\ude00 done',
  truncated: false,
  partial: false,
  source: 'text-pattern'
}

afterEach(() => {
  vi.useRealTimers()
})

describe('parseWindowTextResult', () => {
  it('reads every helper shape', () => {
    expect(parseWindowTextResult(line(ok))).toEqual(ok)
    expect(parseWindowTextResult(line({ ...ok, source: 'mixed', partial: true, truncated: true }))).toMatchObject({
      status: 'ok',
      partial: true,
      truncated: true,
      source: 'mixed'
    })
    expect(parseWindowTextResult(line({ status: 'empty', process: 'calc.exe', app: 'Calculator' }))).toEqual({
      status: 'empty',
      process: 'calc.exe',
      app: 'Calculator'
    })
    expect(parseWindowTextResult(line({ status: 'denied', process: 'keepassxc.exe' }))).toEqual({
      status: 'denied',
      process: 'keepassxc.exe',
      app: 'keepassxc'
    })

    for (const reason of ['no-window', 'elevated', 'frame-host', 'uia-error', 'timeout']) {
      expect(parseWindowTextResult(line({ status: 'unavailable', reason }))).toEqual({ status: 'unavailable', reason })
    }

    expect(
      parseWindowTextResult(line({ status: 'unavailable', reason: 'frame-host', process: 'ApplicationFrameHost.exe' }))
    ).toEqual({
      status: 'unavailable',
      reason: 'frame-host',
      process: 'applicationframehost.exe'
    })
  })

  it('treats anything malformed as unavailable', () => {
    for (const stdout of [
      '',
      'not json',
      '[]',
      'null',
      `${line(ok)}${line(ok)}`,
      line({ ...ok, process: '' }),
      line({ ...ok, process: 'x'.repeat(261) }),
      line({ ...ok, text: 42 }),
      line({ ...ok, truncated: 'no' }),
      line({ ...ok, source: 'ocr' }),
      line({ status: 'unavailable', reason: 'because' }),
      line({ status: 'great', process: 'notepad.exe' })
    ]) {
      expect(parseWindowTextResult(stdout)).toEqual({ status: 'unavailable', reason: 'helper-error' })
    }

    // Whitespace-only text is no text.
    expect(parseWindowTextResult(line({ ...ok, text: ' \n ' }))).toEqual({
      status: 'empty',
      process: 'notepad.exe',
      app: 'Notepad'
    })
  })

  it('denies a password manager even when a stale helper returned its text', () => {
    expect(parseWindowTextResult(line({ ...ok, process: 'KeePassXC.exe', app: 'KeePassXC', text: 'hunter2' }))).toEqual(
      {
        status: 'denied',
        process: 'keepassxc.exe',
        app: 'KeePassXC'
      }
    )
    expect(parseWindowTextResult(line({ status: 'empty', process: 'bitwarden.exe', app: 'Bitwarden' }))).toEqual({
      status: 'denied',
      process: 'bitwarden.exe',
      app: 'Bitwarden'
    })
  })
})

describe('isWindowTextDenied', () => {
  it('matches password managers and credential prompts case-insensitively', () => {
    for (const process of [
      '1Password.exe',
      'Bitwarden.exe',
      'KeePass.exe',
      'keepassxc.exe',
      'CONSENT.EXE',
      'LogonUI.exe'
    ]) {
      expect(isWindowTextDenied(process)).toBe(true)
    }

    for (const process of ['notepad.exe', 'keepass', 'chrome.exe']) {
      expect(isWindowTextDenied(process)).toBe(false)
    }
  })
})

describe('extractWindowText', () => {
  it('passes the deny list and its own budget to the helper and resolves its line', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 0x1a2b, helperPath: 'C:\\Hermes\\text.exe', spawn })
    child.stdout.write(line(ok).slice(0, 10))
    child.stdout.write(line(ok).slice(10))
    child.emit('close', 0)

    await expect(pending).resolves.toEqual(ok)
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      'C:\\Hermes\\text.exe',
      [
        '--dump-text',
        '6699',
        '--max-chars',
        '200000',
        '--timeout-ms',
        '1500',
        '--deny',
        WINDOW_TEXT_DENIED_PROCESSES.join(',')
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true }
    )
    const deny = spawn.mock.calls[0]![1].at(-1)!.split(',')
    expect(deny).toEqual(
      expect.arrayContaining([
        '1password.exe',
        'bitwarden.exe',
        'keepass.exe',
        'keepassxc.exe',
        'credentialuibroker.exe'
      ])
    )
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('kills a helper still running at the deadline and resolves unavailable', async () => {
    vi.useFakeTimers()
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn, timeoutMs: 2000 })
    child.stdout.write('{"status":"ok"')
    await vi.advanceTimersByTimeAsync(1999)
    expect(child.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'timeout' })
    expect(child.kill).toHaveBeenCalledOnce()
    // A late line after the kill changes nothing.
    child.stdout.write(line(ok))
    child.emit('close', null)
    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'timeout' })
  })

  it('kills a helper whose output outgrows the bound', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn, maxChars: 10 })
    child.stdout.write('x'.repeat(10 * 6 + 64 * 1024 + 1))

    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'helper-error' })
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('marks truncated text visibly', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn })
    child.stdout.write(line({ ...ok, text: 'first part', truncated: true }))
    child.emit('close', 0)

    const result = await pending
    expect(result).toMatchObject({ status: 'ok', truncated: true })
    expect(result.status === 'ok' && result.text).toBe(
      'first part\n\n[Truncated by Hermes: the window had more than 200,000 characters of text.]'
    )
  })

  it('resolves unavailable when the helper cannot start, by throw or by error event', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'missing.exe', spawn })
    child.emit('error', Object.assign(new Error('spawn missing.exe ENOENT'), { code: 'ENOENT' }))
    child.emit('close', -2)
    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'helper-error' })

    const throwing = vi.fn(() => {
      throw new Error('EACCES')
    })
    await expect(extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn: throwing })).resolves.toEqual({
      status: 'unavailable',
      reason: 'helper-error'
    })
  })

  it('treats a bad-argument exit (no line) as unavailable', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn })
    child.emit('close', 2)
    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'helper-error' })
  })
})

describe('renderer result and log', () => {
  it('collapses helper reasons, tells the app for a denial and never logs text', () => {
    expect(toScreenshotTextResult({ ...ok, status: 'ok', source: 'tree' })).toEqual({
      ok: true,
      text: ok.text,
      app: 'Notepad',
      truncated: false
    })
    expect(toScreenshotTextResult({ status: 'denied', process: 'keepassxc.exe', app: 'KeePassXC' })).toEqual({
      ok: false,
      reason: 'denied',
      app: 'KeePassXC'
    })
    expect(toScreenshotTextResult({ status: 'empty', process: 'calc.exe', app: 'Calculator' })).toEqual({
      ok: false,
      reason: 'empty'
    })

    for (const reason of ['timeout', 'elevated', 'frame-host', 'uia-error', 'helper-error'] as const) {
      expect(toScreenshotTextResult({ status: 'unavailable', reason })).toEqual({ ok: false, reason: 'unavailable' })
    }

    expect(windowTextSkipLog({ ...ok, status: 'ok', source: 'tree' })).toBeNull()
    expect(windowTextSkipLog({ status: 'denied', process: 'keepassxc.exe', app: 'KeePassXC' })).toContain(
      'keepassxc.exe'
    )
    expect(windowTextSkipLog({ status: 'unavailable', reason: 'elevated', process: 'regedit.exe' })).toContain(
      'elevated'
    )
    expect(windowTextSkipLog({ status: 'empty', process: 'calc.exe', app: 'Calculator' })).toContain('calc.exe')
  })

  it('runs the unpacked helper, never one inside the ASAR', () => {
    expect(resolveCommandScreenshotTextPath('C:\\Program Files\\Hermes\\resources\\app.asar', 'win32')).toBe(
      'C:\\Program Files\\Hermes\\resources\\app.asar.unpacked\\dist\\native\\command-screenshot-text.exe'
    )
  })
})
