import { EventEmitter } from 'node:events'

import { expect, it, vi } from 'vitest'

import { createAppshotShortcut, windowsAccelerator } from './appshot-shortcut'

it.each([
  ['CommandOrControl+Shift+k', 'Control+Shift+K'],
  ['shift+ctrl+K', 'Control+Shift+K'],
  ['Command+Alt+S', 'Super+Alt+S'],
  ['Option+Return', 'Alt+Enter'],
  // Electron drops AltGr on Windows, which would register the bare key everywhere.
  ['AltGr+Q', 'Control+Alt+Q'],
  ['Control+AltGr+Q', 'Control+Alt+Q'],
  ['K', null],
  ['Control+Escape', null],
  ['Control', null],
  [42, null]
])('names %s %s on Windows', (raw, accelerator) => {
  expect(windowsAccelerator(raw)).toBe(accelerator)
})

it("lets Hermes's shortcuts through only while the recording window is in front", () => {
  const setSuspended = vi.fn()
  const win = new EventEmitter()
  const globalShortcut = { isRegistered: () => false, register: () => true, unregister: () => undefined, setSuspended }
  const keys = createAppshotShortcut({ globalShortcut, quickEntryShortcut: () => null, onTrigger: () => undefined })

  keys.record(win)
  expect(setSuspended.mock.calls).toEqual([[true]])
  win.emit('blur')
  expect(setSuspended.mock.calls).toEqual([[true], [false]])
  // Already over: nothing left to undo.
  win.emit('closed')
  keys.record(null)
  keys.dispose()
  expect(setSuspended).toHaveBeenCalledTimes(2)
  expect(win.listenerCount('blur') + win.listenerCount('closed')).toBe(0)
})
