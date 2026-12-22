// @vitest-environment jsdom
import { expect, it } from 'vitest'

import { acceleratorFromEvent, acceleratorTokens, comboFromAccelerator, typesWithAltGr, typesWithShift } from './accelerator'

const press = (init: KeyboardEventInit) => acceleratorFromEvent(new KeyboardEvent('keydown', init))
const ctrlShift = { ctrlKey: true, shiftKey: true }

it.each<[string, KeyboardEventInit, string | null | undefined]>([
  ['a letter', { key: 'K', code: 'KeyK', keyCode: 75, ...ctrlShift }, 'Control+Shift+K'],
  // German: Z sits where US has Y. Windows registers the key by what it types.
  ['a letter elsewhere on this layout', { key: 'z', code: 'KeyY', keyCode: 90, ctrlKey: true }, 'Control+Z'],
  ['the Windows key', { key: 's', keyCode: 83, metaKey: true, altKey: true }, 'Super+Alt+S'],
  ['a function key', { key: 'F9', keyCode: 120, altKey: true }, 'Alt+F9'],
  ['a digit with Shift', { key: '!', keyCode: 49, ...ctrlShift }, 'Control+Shift+1'],
  ['a keypad digit', { key: '4', keyCode: 100, ctrlKey: true }, 'Control+num4'],
  ['Space', { key: ' ', keyCode: 32, altKey: true }, 'Alt+Space'],
  ['US punctuation with Shift', { key: ':', keyCode: 186, ...ctrlShift }, 'Control+Shift+;'],
  ['a comma whose Shift types something else', { key: ';', keyCode: 188, ...ctrlShift }, 'Control+Shift+,'],
  ['a key Electron would name after another one (German Ü)', { key: 'ü', keyCode: 186, ctrlKey: true }, null],
  ['a key no accelerator has', { key: 'ContextMenu', keyCode: 93, ctrlKey: true }, null],
  // Whether Chromium says Ctrl+Alt or AltGraph for AltGr+Q, Windows registers the same keys.
  ['AltGr as Ctrl+Alt', { key: '@', keyCode: 81, ctrlKey: true, altKey: true }, 'Control+Alt+Q'],
  ['AltGr as AltGraph alone', { key: '@', keyCode: 81, modifierAltGraph: true }, 'Control+Alt+Q'],
  // Main refuses it, by Quick Entry's rules.
  ['a bare key', { key: 'k', keyCode: 75 }, 'K'],
  ['a modifier alone', { key: 'Control', keyCode: 17, ctrlKey: true }, undefined],
  ['a repeat', { key: 'K', keyCode: 75, repeat: true, ...ctrlShift }, undefined]
])('records %s', (_name, init, accelerator) => {
  expect(press(init)).toBe(accelerator)
})

it('shows an accelerator as caps, and compares it with a Hermes binding', () => {
  expect(acceleratorTokens('Control+Alt+Q')).toEqual(['Ctrl', 'Alt', 'Q'])
  expect(acceleratorTokens('Super+Shift+PageUp')).toEqual(['Win', 'Shift', 'PgUp'])
  expect(acceleratorTokens('Control+Home')).toEqual(['Ctrl', 'Home'])
  expect(comboFromAccelerator('Control+Shift+K')).toBe('mod+shift+k')
  // Hermes hears the keypad's digits as the row's.
  expect(comboFromAccelerator('Control+num0')).toBe('mod+0')
  // Win+K is not Ctrl+K.
  expect(comboFromAccelerator('Super+K')).not.toBe('mod+k')
})

it.each([
  ['Control+Alt+Q', true],
  ['Control+Alt+Shift+7', true],
  ['Control+Alt+F9', false],
  ['Control+Shift+Q', false]
])('AltGr types with %s: %s', (accelerator, types) => {
  expect(typesWithAltGr(accelerator)).toBe(types)
})

it.each([
  ['Shift+A', true],
  ['Shift+7', true],
  ['Shift+,', true],
  ['Shift+F9', false],
  ['Control+Shift+A', false],
  ['Alt+A', false]
])('Shift types with %s: %s', (accelerator, types) => {
  expect(typesWithShift(accelerator)).toBe(types)
})
