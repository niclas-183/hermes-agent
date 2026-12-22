import assert from 'node:assert/strict'
import { type SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { test, vi } from 'vitest'

import {
  type CommandScreenshotCapture,
  CommandScreenshotMonitor,
  type CommandScreenshotStatus,
  resolveCommandScreenshotMonitorPath
} from './command-screenshot-monitor'
import {
  PASSWORD_MANAGER_NAME_RULES,
  PASSWORD_MANAGER_PROCESSES,
  SYSTEM_WINDOW_NAME_RULES,
  SYSTEM_WINDOW_PROCESSES
} from './command-screenshot-text'

class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = null
  kill = vi.fn((_signal?: NodeJS.Signals) => true)
}

test('launches the unpacked helper without prompting and delivers only validated capture messages', () => {
  const child = new FakeChild()
  const spawn = vi.fn((_command: string, _args: string[], _options: SpawnOptions) => child)
  const captures: CommandScreenshotCapture[] = []
  const statuses: CommandScreenshotStatus[] = []

  const monitor = new CommandScreenshotMonitor({
    platform: 'darwin',
    appPath: '/Applications/Hermes.app/Contents/Resources/app.asar',
    spawn
  })

  monitor.start(
    value => captures.push(value),
    value => statuses.push(value)
  )
  assert.equal(spawn.mock.calls.length, 1)
  assert.deepEqual(spawn.mock.calls[0], [
    '/Applications/Hermes.app/Contents/Resources/app.asar.unpacked/dist/native/command-screenshot-monitor',
    [],
    { stdio: ['pipe', 'pipe', 'ignore'], shell: false, detached: false, windowsHide: true }
  ])
  child.stdout.write('{"type":"capture","windowId":2,"width":100,"height":200}\n')
  assert.deepEqual(captures, []) // No capture until readiness is established.
  child.stdout.write('{"type":"rea')
  child.stdout.write('dy"}\nnot json\n{"type":"key","key":"private"}\n')
  child.stdout.write('{"type":"capture","windowId":0,"width":100,"height":200}\n')
  child.stdout.write('{"type":"capture","windowId":2,"width":-1,"height":200}\n')
  child.stdout.write('{"type":"capture","windowId":2,"width":100,"height":200,"private":"discard"}\n')
  assert.deepEqual(captures, [{ type: 'capture', windowId: 2, width: 100, height: 200 }])
  assert.deepEqual(statuses, [{ type: 'starting' }, { type: 'ready' }])
  monitor.stop()
  child.emit('close', 0, null)
  assert.equal(child.kill.mock.calls[0]?.[0], 'SIGTERM')
  assert.equal(child.stdout.listenerCount('data'), 0)
  assert.deepEqual(statuses.at(-1), { type: 'stopped' })
  assert.equal(resolveCommandScreenshotMonitorPath('/tmp/dev'), '/tmp/dev/dist/native/command-screenshot-monitor')
})

test('bounds startup and termination, preserves permission failures, and isolates restarts', () => {
  vi.useFakeTimers()

  try {
    const first = new FakeChild()
    const second = new FakeChild()
    const spawn = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
    const statuses: CommandScreenshotStatus[] = []
    const captures: CommandScreenshotCapture[] = []

    const monitor = new CommandScreenshotMonitor({
      platform: 'darwin',
      spawn,
      startupTimeoutMs: 100,
      stopTimeoutMs: 50
    })

    monitor.start(
      value => captures.push(value),
      value => statuses.push(value),
      true
    )
    assert.deepEqual(spawn.mock.calls[0][1], ['--request-permission'])
    first.stdout.write('{"type":"error","code":"permission-required"}\n')
    assert.deepEqual(statuses.at(-1), { type: 'error', code: 'permission-required' })
    assert.equal(first.stdin.writableEnded, true)
    monitor.start(
      value => captures.push(value),
      value => statuses.push(value)
    )
    first.stdout.write('{"type":"ready"}\n{"type":"capture","windowId":1,"width":1,"height":1}\n')
    assert.deepEqual(captures, [])
    vi.advanceTimersByTime(50)
    assert.deepEqual(first.kill.mock.calls, [['SIGTERM'], ['SIGKILL']])
    first.emit('close', null, 'SIGKILL')
    assert.deepEqual(statuses.at(-1), { type: 'starting' })
    vi.advanceTimersByTime(50)
    assert.deepEqual(statuses.at(-1), { type: 'error', code: 'unavailable' })
    assert.equal(second.kill.mock.calls[0]?.[0], 'SIGTERM')
    second.emit('close', 0, null)
    assert.equal(vi.getTimerCount(), 0)
    assert.equal(second.listenerCount('error'), 0)
  } finally {
    vi.useRealTimers()
  }
})

test('stopping from the starting callback cancels the child before it can become ready', () => {
  const child = new FakeChild()
  const statuses: CommandScreenshotStatus[] = []
  const monitor = new CommandScreenshotMonitor({ platform: 'darwin', spawn: () => child })
  monitor.start(
    () => assert.fail('stopped monitor delivered a capture'),
    status => {
      statuses.push(status)

      if (status.type === 'starting') {
        monitor.stop()
      }
    }
  )
  assert.equal(child.kill.mock.calls[0]?.[0], 'SIGTERM')
  child.stdout.write('{"type":"ready"}\n')
  child.emit('close', 0, null)
  assert.deepEqual(statuses, [{ type: 'starting' }, { type: 'stopped' }])
})

test('runs the unpacked Windows helper and keeps only a valid chord and owner pid', () => {
  const child = new FakeChild()
  const spawn = vi.fn((_command: string, _args: string[], _options: SpawnOptions) => child)
  const captures: CommandScreenshotCapture[] = []
  const statuses: CommandScreenshotStatus[] = []
  const appPath = 'C:\\Program Files\\Hermes\\resources\\app.asar'
  const helper = 'C:\\Program Files\\Hermes\\resources\\app.asar.unpacked\\dist\\native\\command-screenshot-monitor.exe'

  assert.equal(resolveCommandScreenshotMonitorPath(appPath, 'win32'), helper)
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath, spawn })
  monitor.start(
    value => captures.push(value),
    value => statuses.push(value),
    true
  )
  assert.equal(spawn.mock.calls[0]?.[0], helper)
  child.stdout.write('{"type":"ready"}\n')
  child.stdout.write('{"type":"capture","chord":"shift","windowId":2,"width":100,"height":200,"pid":7}\n')
  child.stdout.write('{"type":"capture","chord":"alt","windowId":2,"width":100,"height":200,"pid":0}\n')
  child.stdout.write('{"type":"capture","chord":"alt","windowId":2,"width":100,"height":200,"pid":1.5}\n')
  child.stdout.write('{"type":"capture","chord":"ctrl","windowId":2,"width":100,"height":200,"pid":4294967296}\n')
  child.stdout.write('{"type":"capture","chord":"alt","windowId":3,"width":100,"height":200,"pid":"7"}\n')
  child.stdout.write('{"type":"capture","chord":"alt","windowId":4,"width":100,"height":200,"pid":7,"title":"x"}\n')
  child.stdout.write('{"type":"capture","chord":"ctrl","windowId":5,"width":10,"height":20,"pid":4294967295}\n')
  child.stdout.write('{"type":"capture","windowId":6,"width":10,"height":20}\n')
  const target = { type: 'capture', windowId: 7, width: 10, height: 20, pid: 7, ownerPid: 8, process: 'SIGNAL.exe', x: -40, y: 0 }
  for (const extra of [{ process: '../app' }, { ownerPid: 0 }, { x: null }, { y: 0.1 }, {}]) {
    child.stdout.write(`${JSON.stringify({ ...target, ...extra })}\n`)
  }
  assert.deepEqual(captures, [
    { type: 'capture', chord: 'alt', windowId: 4, width: 100, height: 200, pid: 7 },
    { type: 'capture', chord: 'ctrl', windowId: 5, width: 10, height: 20, pid: 4294967295 },
    { type: 'capture', windowId: 6, width: 10, height: 20 },
    { type: 'capture', windowId: 7, width: 10, height: 20, pid: 7, ownerPid: 8, process: 'signal.exe', bounds: { x: -40, y: 0, width: 10, height: 20 } }
  ])
  assert.deepEqual(statuses, [{ type: 'starting' }, { type: 'ready' }])
  monitor.stop()
  child.emit('close', 0, null)
})

test("keeps the window's app name only as a bounded label: a bad one is dropped, the capture kept", () => {
  const child = new FakeChild()
  const captures: CommandScreenshotCapture[] = []
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes\\app', spawn: () => child })
  monitor.start(
    value => captures.push(value),
    () => undefined
  )
  child.stdout.write('{"type":"ready"}\n')
  const apps = ['Helium', 'Caf\u00e9 \u65e5\u672c \ud83d\ude00', 'a'.repeat(128), 'a'.repeat(129), '', '   ', 'Bad\u0007App', 'Tab\tApp', 'C1\u0085', 42, null]
  for (const app of apps) {
    child.stdout.write(`${JSON.stringify({ type: 'capture', windowId: 9, width: 10, height: 20, pid: 7, app })}\n`)
  }

  assert.equal(captures.length, apps.length)
  assert.deepEqual(
    captures.map(capture => capture.app),
    ['Helium', 'Caf\u00e9 \u65e5\u672c \ud83d\ude00', 'a'.repeat(128), ...Array(8).fill(undefined)]
  )
  assert.deepEqual(captures[0], { type: 'capture', windowId: 9, width: 10, height: 20, pid: 7, app: 'Helium' })
  assert.equal(Object.hasOwn(captures[3]!, 'app'), false)
  monitor.stop()
  child.emit('close', 0, null)
})

test('reports the gesture unavailable on platforms without a helper', () => {
  const spawn = vi.fn()
  const statuses: CommandScreenshotStatus[] = []
  new CommandScreenshotMonitor({ platform: 'linux', spawn }).start(
    () => assert.fail('unsupported platform delivered a capture'),
    value => statuses.push(value)
  )
  assert.equal(spawn.mock.calls.length, 0)
  assert.deepEqual(statuses, [{ type: 'error', code: 'unavailable' }])
})

test('Windows: watches an unfocused consent prompt over stdin and routes only its content-free events', () => {
  const child = new FakeChild()
  const write = vi.spyOn(child.stdin, 'write')
  const written = () => write.mock.calls.map(call => String(call[0]))
  const captures: CommandScreenshotCapture[] = []
  const events: string[] = []
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes', spawn: () => child })
  monitor.start(
    value => captures.push(value),
    () => undefined
  )

  // Nothing goes to a helper that is not ready yet.
  const early = monitor.watchConsent(0x1234, 0x5678, event => events.push(`early:${event}`))
  early()
  child.stdout.write('{"type":"ready"}\n')
  assert.deepEqual(written(), [])

  for (const [prompt, target] of [[0, 1], [1, 1], [1.5, 2], [0x100000000, 2]]) {
    monitor.watchConsent(prompt, target, () => assert.fail('an invalid handle was watched'))()
  }
  assert.deepEqual(written(), [])

  child.stdout.write('{"type":"consent","event":"key"}\n')
  assert.equal(events.length, 0)

  const stop = monitor.watchConsent(0x1234, 0x5678, event => events.push(event))
  assert.deepEqual(written(), ['watch 4660 22136\n'])
  child.stdout.write('{"type":"consent","event":"key"}\n{"type":"consent","event":"outside"}\n')
  child.stdout.write('{"type":"consent","event":"away"}\n{"type":"consent","event":"other"}\n')
  child.stdout.write('{"type":"consent","key":"q"}\n')
  assert.deepEqual(events, ['key', 'outside', 'away'])
  assert.deepEqual(captures, [])

  // A newer watch replaces this one; the older stop no longer unwatches it.
  const next = monitor.watchConsent(0x1234, 0x9abc, event => events.push(`next:${event}`))
  stop()
  child.stdout.write('{"type":"consent","event":"away"}\n')
  next()
  next()
  child.stdout.write('{"type":"consent","event":"key"}\n')
  assert.deepEqual(written(), ['watch 4660 22136\n', 'watch 4660 39612\n', 'unwatch\n'])
  assert.deepEqual(events, ['key', 'outside', 'away', 'next:away'])

  monitor.stop()
  monitor.watchConsent(0x1234, 0x5678, () => assert.fail('a stopped helper was watched'))()
  assert.equal(written().length, 3)
  child.emit('close', 0, null)
})

test('macOS: the helper never gets a consent watch line', () => {
  const child = new FakeChild()
  const write = vi.spyOn(child.stdin, 'write')
  const written = () => write.mock.calls.map(call => String(call[0]))
  const monitor = new CommandScreenshotMonitor({ platform: 'darwin', spawn: () => child })
  monitor.start(
    () => undefined,
    () => undefined
  )
  child.stdout.write('{"type":"ready"}\n')

  monitor.watchConsent(0x1234, 0x5678, () => assert.fail('macOS reported a consent event'))()
  child.stdout.write('{"type":"consent","event":"key"}\n')

  assert.deepEqual(written(), [])
  monitor.stop()
  child.emit('close', 0, null)
})

test('Windows: asks the helper to raise Hermes over stdin and settles only on a well-formed reply', async () => {
  vi.useFakeTimers()

  try {
    const child = new FakeChild()
    const write = vi.spyOn(child.stdin, 'write')
    const written = () => write.mock.calls.map(call => String(call[0]))
    const captures: CommandScreenshotCapture[] = []
    const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes', spawn: () => child })
    monitor.start(
      value => captures.push(value),
      () => undefined
    )

    // Nothing goes to a helper that is not ready yet.
    assert.equal(await monitor.raise(0x1234, 42), 'unavailable')
    child.stdout.write('{"type":"ready"}\n')

    for (const [hwnd, pid] of [[0, 42], [1.5, 42], [0x100000000, 42], [0x1234, 0], [0x1234, -1]]) {
      assert.equal(await monitor.raise(hwnd, pid), 'unavailable')
    }
    assert.deepEqual(written(), [])

    const raised = monitor.raise(0x1234, 42)
    assert.deepEqual(written(), ['raise 4660 42\n'])
    child.stdout.write('{"type":"raised","ok":true,"reason":"ok"}\n')
    assert.equal(await raised, 'ok')

    const refused = monitor.raise(0x1234, 42)
    child.stdout.write('{"type":"raised","ok":false,"reason":"refused"}\n')
    assert.equal(await refused, 'refused')

    // Malformed replies are dropped: the raise times out at its deadline.
    const malformed = monitor.raise(0x1234, 42, 100)
    let settled: string | undefined
    void malformed.then(value => (settled = value))
    for (const line of [
      { type: 'raised', ok: 'true', reason: 'ok' },
      { type: 'raised', ok: true, reason: 'stale' },
      { type: 'raised', ok: false, reason: 'ok' },
      { type: 'raised', ok: false, reason: 'Notepad' },
      { type: 'raised', ok: false },
      { type: 'raised', reason: 'stale' }
    ]) {
      child.stdout.write(`${JSON.stringify(line)}\n`)
    }
    await vi.advanceTimersByTimeAsync(99)
    assert.equal(settled, undefined)
    await vi.advanceTimersByTimeAsync(1)
    assert.equal(settled, 'timeout')

    // One raise at a time: a newer one settles the last as a timeout.
    const first = monitor.raise(0x1234, 42)
    const second = monitor.raise(0x1234, 42)
    assert.equal(await first, 'timeout')
    child.stdout.write('{"type":"raised","ok":false,"reason":"stale"}\n')
    assert.equal(await second, 'stale')

    // An answer nobody waits for changes nothing.
    child.stdout.write('{"type":"raised","ok":true,"reason":"ok"}\n')
    assert.deepEqual(captures, [])
    assert.equal(vi.getTimerCount(), 0)

    monitor.stop()
    assert.equal(await monitor.raise(0x1234, 42), 'unavailable')
    child.emit('close', 0, null)
  } finally {
    vi.useRealTimers()
  }
})

test('Windows: asks the helper for no open transition on a window, and hands on only a fixed answer', () => {
  const child = new FakeChild()
  const write = vi.spyOn(child.stdin, 'write')
  const written = () => write.mock.calls.map(call => String(call[0]))
  const captures: CommandScreenshotCapture[] = []
  const codes: string[] = []
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes', spawn: () => child })
  monitor.onStill(code => codes.push(code))
  monitor.start(
    value => captures.push(value),
    () => undefined
  )

  // Nothing goes to a helper that is not ready yet.
  assert.equal(monitor.still(0x1234, 42), false)
  child.stdout.write('{"type":"ready"}\n')

  for (const [hwnd, pid] of [[0, 42], [1.5, 42], [0x100000000, 42], [0x1234, 0], [0x1234, -1]]) {
    assert.equal(monitor.still(hwnd, pid), false)
  }
  assert.deepEqual(written(), [])

  assert.equal(monitor.still(0x1234, 42), true)
  assert.deepEqual(written(), ['still 4660 42\n'])

  for (const line of [
    { ok: true, code: 'ok' },
    { ok: false, code: 'window' },
    { ok: false, code: '0x80070005' },
    { ok: false, code: 'Notepad' },
    { ok: false, code: '0x8007' },
    { ok: false, code: '0x80070005 Notepad' },
    { ok: false, code: 'ok' },
    { ok: true, code: 'window' },
    { ok: 'true', code: 'ok' },
    { ok: false },
    { code: 'window' }
  ]) {
    child.stdout.write(`${JSON.stringify({ type: 'still', ...line })}\n`)
  }
  assert.deepEqual(codes, ['ok', 'window', '0x80070005'])
  assert.deepEqual(captures, [])
  monitor.stop()
  child.emit('close', 0, null)
})

test("Windows: hands the helper main's grab directory and its policy, never before it is ready", () => {
  const child = new FakeChild()
  const write = vi.spyOn(child.stdin, 'write')
  const written = () => write.mock.calls.map(call => String(call[0]))
  const spawn = vi.fn((_command: string, _args: string[], _options: SpawnOptions) => child)
  const grabDir = 'C:\\Users\\me\\AppData\\Local\\Temp\\hermes-appshot'
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes', spawn, grabDir })
  const policy = {
    chord: 'alt' as const,
    hermesPid: 4321,
    pending: ['signal.exe', 'web.whatsapp.com', 'discord.com/channels'],
    browsers: ['chrome.exe', 'msedge.exe']
  }
  monitor.start(
    () => undefined,
    () => undefined,
    true
  )

  // An argument, never through a shell: a path with spaces stays one argument.
  assert.deepEqual(spawn.mock.calls[0]?.[1].slice(-3), ['--grab-dir', grabDir, '--request-permission'])
  assert.equal(spawn.mock.calls[0]?.[2].shell, false)
  assert.equal(monitor.policy(1, policy), false)
  child.stdout.write('{"type":"ready"}\n')

  for (const gen of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
    assert.equal(monitor.policy(gen, policy), false)
  }
  for (const bad of [{ chord: 'shift' }, { hermesPid: 0 }, { hermesPid: 1.5 }, { hermesPid: 0x100000000 }]) {
    assert.equal(monitor.policy(3, { ...policy, ...bad } as typeof policy), false)
  }
  assert.equal(monitor.policy(3, policy), true)
  assert.equal(monitor.policy(4, { chord: 'ctrl', hermesPid: 1, pending: [], browsers: [] }), true)
  assert.equal(monitor.policy(5, { chord: 'custom', hermesPid: 1, pending: [], browsers: [] }), true)
  assert.deepEqual(written(), [
    'policy 3\talt\t4321\tsignal.exe|web.whatsapp.com|discord.com/channels\tchrome.exe|msedge.exe\n',
    'policy 4\tctrl\t1\t\t\n',
    'policy 5\tcustom\t1\t\t\n'
  ])
  monitor.stop()
  child.emit('close', 0, null)
})

test("a custom shortcut's press goes to a ready Windows helper only, whose capture line says so", () => {
  for (const platform of ['win32', 'darwin'] as const) {
    const child = new FakeChild()
    const write = vi.spyOn(child.stdin, 'write')
    const captures: CommandScreenshotCapture[] = []
    const monitor = new CommandScreenshotMonitor({ platform, appPath: '/Hermes', spawn: () => child })
    monitor.start(
      value => captures.push(value),
      () => undefined
    )
    assert.equal(monitor.fire(), false)
    child.stdout.write('{"type":"ready"}\n')
    assert.equal(monitor.fire(), platform === 'win32')
    assert.deepEqual(write.mock.calls.map(call => String(call[0])), platform === 'win32' ? ['fire\n'] : [])

    for (const chord of ['custom', 'Custom', 'shift']) {
      child.stdout.write(`${JSON.stringify({ type: 'capture', windowId: 9, width: 10, height: 20, pid: 7, chord })}\n`)
    }
    assert.deepEqual(captures.map(({ chord }) => chord), ['custom'])
    monitor.stop()
    assert.equal(monitor.fire(), false)
    child.emit('close', 0, null)
  }
})

test('Windows: starts the helper with every deny list by class, before it can report a chord', () => {
  const child = new FakeChild()
  const spawn = vi.fn((_command: string, _args: string[], _options: SpawnOptions) => child)
  // Without a grab directory too: the class decides about main's own capture as well.
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes', spawn })
  monitor.start(
    () => undefined,
    () => undefined
  )
  const args = spawn.mock.calls[0]![1]
  // Each list as the helper splits it: no entry may hold the separator.
  const lists = Object.fromEntries(args.flatMap((flag, i) => (i % 2 ? [] : [[flag, args[i + 1]!.split(',')]])))

  assert.deepEqual(lists, {
    '--deny-passwords': PASSWORD_MANAGER_PROCESSES,
    '--deny-system': SYSTEM_WINDOW_PROCESSES,
    '--deny-password-names': PASSWORD_MANAGER_NAME_RULES,
    '--deny-system-names': SYSTEM_WINDOW_NAME_RULES
  })
  monitor.stop()
  child.emit('close', 0, null)
})

test("Windows: passes on the helper's guard, and drops a line whose guard it does not know", () => {
  const child = new FakeChild()
  const captures: CommandScreenshotCapture[] = []
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes', spawn: () => child })
  monitor.start(
    value => captures.push(value),
    () => undefined
  )
  child.stdout.write('{"type":"ready"}\n')
  const base = { type: 'capture', windowId: 9, width: 10, height: 20, pid: 7 }
  for (const guard of ['password', 'system', 'other', '', true, null, undefined]) {
    child.stdout.write(`${JSON.stringify({ ...base, guard })}\n`)
  }

  assert.deepEqual(captures, [{ ...base, guard: 'password' }, { ...base, guard: 'system' }, base])
  monitor.stop()
  child.emit('close', 0, null)
})

test('Windows: a window counts as protected only when the helper says exactly true', () => {
  const child = new FakeChild()
  const captures: CommandScreenshotCapture[] = []
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes', spawn: () => child })
  monitor.start(
    value => captures.push(value),
    () => undefined
  )
  child.stdout.write('{"type":"ready"}\n')
  const base = { type: 'capture', windowId: 9, width: 10, height: 20, pid: 7 }
  child.stdout.write(`${JSON.stringify({ ...base, protected: true, gate: 'protected', gen: 3, seq: 4 })}\n`)
  for (const unknown of [false, 'true', 1, null, undefined]) {
    child.stdout.write(`${JSON.stringify({ ...base, protected: unknown })}\n`)
  }

  assert.deepEqual(captures, [{ ...base, protected: true, gate: 'protected', gen: 3, seq: 4 }, ...Array(5).fill(base)])
  monitor.stop()
  child.emit('close', 0, null)
})

test('macOS: the helper gets no grab directory and no policy line', () => {
  const child = new FakeChild()
  const write = vi.spyOn(child.stdin, 'write')
  const spawn = vi.fn((_command: string, _args: string[], _options: SpawnOptions) => child)
  const monitor = new CommandScreenshotMonitor({ platform: 'darwin', spawn, grabDir: '/tmp/hermes-appshot' })
  monitor.start(
    () => undefined,
    () => undefined
  )
  child.stdout.write('{"type":"ready"}\n')

  assert.deepEqual(spawn.mock.calls[0]?.[1], [])
  assert.equal(monitor.policy(1, { chord: 'alt', hermesPid: 1, pending: [], browsers: [] }), false)
  assert.equal(write.mock.calls.length, 0)
  monitor.stop()
  child.emit('close', 0, null)
})

test("Windows: keeps the gate's answer whole or not at all, and the chord's times only when well-formed", () => {
  const child = new FakeChild()
  const captures: CommandScreenshotCapture[] = []
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes', spawn: () => child })
  monitor.start(
    value => captures.push(value),
    () => undefined
  )
  child.stdout.write('{"type":"ready"}\n')
  const base = { type: 'capture', windowId: 9, width: 10, height: 20, pid: 7 }
  const times = { inputNs: 8_640_000_000_000_000, lineNs: 8_640_000_012_000_000 }
  const lines = [
    { gate: 'allowed', gen: 3, seq: 7, ...times },
    { gate: 'consent', gen: 0, seq: 1 },
    { gate: 'skip', gen: 3, seq: 2 },
    { gate: 'maybe', gen: 3, seq: 7 },
    { gate: 'allowed', gen: 3 },
    { gate: 'allowed', gen: -1, seq: 7 },
    { gate: 'allowed', gen: 3, seq: 0 },
    { gate: 'allowed', gen: '3', seq: 7 },
    { inputNs: -1, lineNs: 1.5 }
  ]
  for (const extra of lines) {
    child.stdout.write(`${JSON.stringify({ ...base, ...extra })}\n`)
  }

  assert.deepEqual(
    captures.map(({ gate, gen, seq, inputNs, lineNs }) => ({ gate, gen, seq, inputNs, lineNs })),
    [
      { gate: 'allowed', gen: 3, seq: 7, ...times },
      { gate: 'consent', gen: 0, seq: 1, inputNs: undefined, lineNs: undefined },
      { gate: 'skip', gen: 3, seq: 2, inputNs: undefined, lineNs: undefined },
      ...Array(6).fill({ gate: undefined, gen: undefined, seq: undefined, inputNs: undefined, lineNs: undefined })
    ]
  )
  monitor.stop()
  child.emit('close', 0, null)
})

test('Windows: routes only well-formed grab lines, a file name or a fixed failure code, to the grab listener', () => {
  const child = new FakeChild()
  const captures: CommandScreenshotCapture[] = []
  const grabs: unknown[] = []
  const monitor = new CommandScreenshotMonitor({ platform: 'win32', appPath: 'C:\\Hermes', spawn: () => child })
  monitor.start(
    value => captures.push(value),
    () => undefined
  )
  child.stdout.write('{"type":"grab","seq":1,"failed":"blank"}\n')
  const off = monitor.onGrab(grab => grabs.push(grab))
  child.stdout.write('{"type":"ready"}\n')
  const name = `${'ab'.repeat(16)}.png`
  for (const line of [
    { seq: 1, file: name, grabNs: 5 },
    { seq: 2, failed: 'blank' },
    { seq: 3, failed: 'printwindow' },
    { seq: 4, failed: 'Notepad' },
    { seq: 5, file: name, failed: 'blank' },
    { seq: 0, file: name },
    { seq: 6 },
    { seq: 7, file: 'x'.repeat(65) },
    { seq: 8, file: name, grabNs: -3, title: 'secret' }
  ]) {
    child.stdout.write(`${JSON.stringify({ type: 'grab', ...line })}\n`)
  }
  off()
  child.stdout.write(`{"type":"grab","seq":9,"failed":"moved"}\n`)

  assert.deepEqual(grabs, [
    { type: 'grab', seq: 1, file: name, grabNs: 5 },
    { type: 'grab', seq: 2, failed: 'blank' },
    { type: 'grab', seq: 3, failed: 'printwindow' },
    { type: 'grab', seq: 8, file: name }
  ])
  assert.deepEqual(captures, [])
  monitor.stop()
  child.emit('close', 0, null)
})

test('macOS: the helper never gets a raise or a still line', async () => {
  const child = new FakeChild()
  const write = vi.spyOn(child.stdin, 'write')
  const monitor = new CommandScreenshotMonitor({ platform: 'darwin', spawn: () => child })
  monitor.start(
    () => undefined,
    () => undefined
  )
  child.stdout.write('{"type":"ready"}\n')

  assert.equal(await monitor.raise(0x1234, 42), 'unavailable')
  assert.equal(monitor.still(0x1234, 42), false)
  assert.equal(write.mock.calls.length, 0)
  monitor.stop()
  child.emit('close', 0, null)
})
