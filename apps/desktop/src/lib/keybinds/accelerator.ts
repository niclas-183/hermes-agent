import { comboTokens } from './combo'

// Electron accelerators for a global shortcut on Windows: from a key press, and back to key caps.
// A global shortcut goes by virtual-key code, which `keyCode` is there, not by the character a
// layout types. So a recorded one is always the key that was pressed.

const NAMED_KEYS: Record<number, string> = {
  8: 'Backspace',
  9: 'Tab',
  13: 'Enter',
  32: 'Space',
  33: 'PageUp',
  34: 'PageDown',
  35: 'End',
  36: 'Home',
  37: 'Left',
  38: 'Up',
  39: 'Right',
  40: 'Down',
  45: 'Insert',
  46: 'Delete',
  106: 'nummult',
  107: 'numadd',
  109: 'numsub',
  110: 'numdec',
  111: 'numdiv'
}

// Windows gives these three to the same character on every layout.
const FIXED_PUNCTUATION: Record<number, string> = { 188: ',', 189: '-', 190: '.' }

// Electron names these by their US character, plain and with Shift. Elsewhere the key types something
// else (German Ü is US ;), and the caps would show a key nobody pressed.
const US_PUNCTUATION: Record<number, readonly [string, string]> = {
  186: [';', ':'],
  187: ['=', '+'],
  191: ['/', '?'],
  192: ['`', '~'],
  219: ['[', '{'],
  220: ['\\', '|'],
  221: [']', '}'],
  222: ["'", '"']
}

const MODIFIER_KEYS = new Set(['Alt', 'AltGraph', 'Control', 'Meta', 'Shift'])

function acceleratorKey({ key, keyCode, shiftKey }: KeyboardEvent): string | null {
  if ((keyCode >= 48 && keyCode <= 57) || (keyCode >= 65 && keyCode <= 90)) {
    return String.fromCharCode(keyCode)
  }

  if (keyCode >= 96 && keyCode <= 105) {
    return `num${keyCode - 96}`
  }

  if (keyCode >= 112 && keyCode <= 135) {
    return `F${keyCode - 111}`
  }

  return US_PUNCTUATION[keyCode]?.[shiftKey ? 1 : 0] === key
    ? US_PUNCTUATION[keyCode][0]
    : (NAMED_KEYS[keyCode] ?? FIXED_PUNCTUATION[keyCode] ?? null)
}

/**
 * The accelerator a key press stands for: undefined while only modifiers are down (or an IME, or a held key's
 * repeat, is speaking), null for a key no accelerator can name. AltGr is Ctrl+Alt to Windows, however
 * Chromium reports it.
 */
export function acceleratorFromEvent(event: KeyboardEvent): string | null | undefined {
  if (event.repeat || event.isComposing || event.key === 'Process' || MODIFIER_KEYS.has(event.key)) {
    return undefined
  }

  const key = acceleratorKey(event)
  const altGr = event.getModifierState('AltGraph')

  return (
    key &&
    [
      ...(event.ctrlKey || altGr ? ['Control'] : []),
      ...(event.metaKey ? ['Super'] : []),
      ...(event.altKey || altGr ? ['Alt'] : []),
      ...(event.shiftKey ? ['Shift'] : []),
      key
    ].join('+')
  )
}

// `Super` has no combo token: Hermes's own bindings fold it into `mod`, a global shortcut must not.
const COMBO_MODIFIERS: Record<string, string> = { Control: 'mod', Super: 'Win', Alt: 'alt', Shift: 'shift' }

const split = (accelerator: string) => {
  const modifiers = accelerator.split('+')
  const key = modifiers.pop() ?? ''

  return { key, modifiers: modifiers.map(modifier => COMBO_MODIFIERS[modifier] ?? modifier) }
}

/** The Hermes combo the same keys make (`comboFromEvent`), so the two can be compared. */
export function comboFromAccelerator(accelerator: string): string {
  const { key, modifiers } = split(accelerator)

  return [...modifiers, key.toLowerCase().replace(/^num(?=\d$)/, '')].join('+')
}

/** Per-key display tokens, as `comboTokens` gives them for a combo. */
export function acceleratorTokens(accelerator: string): string[] {
  const { key, modifiers } = split(accelerator)
  const tokens = comboTokens([...modifiers, key.toLowerCase()].join('+'))

  // A key combos have no label for keeps its own name: Home, num0.
  return tokens.at(-1) === key.toLowerCase() ? [...tokens.slice(0, -1), key] : tokens
}

/** Ctrl+Alt with a character key: what AltGr types with on many layouts, for example @ on a German keyboard. */
export function typesWithAltGr(accelerator: string): boolean {
  const { key, modifiers } = split(accelerator)

  return modifiers.includes('mod') && modifiers.includes('alt') && key.length === 1
}

/** Shift alone with a character key: how that character is typed, for example a capital A. */
export function typesWithShift(accelerator: string): boolean {
  const { key, modifiers } = split(accelerator)

  return modifiers.join() === 'shift' && key.length === 1
}
