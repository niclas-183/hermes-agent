import assert from 'node:assert/strict'

import { test } from 'vitest'

import {
  COMPOSER_IMAGE_MAX_BYTES,
  COMPOSER_PASTE_MAX_BYTES,
  composerImageBufferFromIpc,
  composerPasteAppshotFromIpc,
  composerPasteAppshotIdFromIpc,
  composerPasteNameFromIpc,
  composerPastePathFromIpc,
  composerPasteTextFromIpc
} from './hardening'

const codeOf = (code: string) => (error: unknown) => (error as { code?: string })?.code === code

test('composerImageBufferFromIpc accepts the byte shapes the renderer sends', () => {
  const bytes = Uint8Array.from([137, 80, 78, 71])

  assert.deepEqual([...composerImageBufferFromIpc(bytes)], [137, 80, 78, 71])
  assert.deepEqual([...composerImageBufferFromIpc(Buffer.from(bytes))], [137, 80, 78, 71])
  assert.deepEqual([...composerImageBufferFromIpc(bytes.buffer)], [137, 80, 78, 71])
})

test('composerImageBufferFromIpc rejects missing, empty and non-byte payloads', () => {
  for (const data of [undefined, null, new Uint8Array(0), 'not bytes', { length: 1e12 }]) {
    assert.throws(() => composerImageBufferFromIpc(data), codeOf('invalid-image-data'))
  }
})

test('composerImageBufferFromIpc rejects a payload over the image cap', () => {
  assert.throws(() => composerImageBufferFromIpc(new Uint8Array(5), 4), codeOf('EFBIG'))
  assert.equal(composerImageBufferFromIpc(new Uint8Array(4), 4).byteLength, 4)
  // A view over a large buffer is sized by its own window, not the backing store.
  const big = new Uint8Array(COMPOSER_IMAGE_MAX_BYTES + 1)
  assert.throws(() => composerImageBufferFromIpc(big), codeOf('EFBIG'))
  assert.equal(composerImageBufferFromIpc(big.subarray(0, 8)).byteLength, 8)
})

test('composerPasteTextFromIpc caps the pasted text by its UTF-8 size', () => {
  assert.equal(composerPasteTextFromIpc('hello'), 'hello')
  assert.throws(() => composerPasteTextFromIpc(''), codeOf('invalid-text'))
  assert.throws(() => composerPasteTextFromIpc(42), codeOf('invalid-text'))
  assert.throws(() => composerPasteTextFromIpc('é'.repeat(3), 5), codeOf('EFBIG'))
  assert.throws(() => composerPasteTextFromIpc('a'.repeat(COMPOSER_PASTE_MAX_BYTES + 1)), codeOf('EFBIG'))
})

test('composerPasteNameFromIpc accepts an optional, bounded string name', () => {
  assert.equal(composerPasteNameFromIpc(undefined), undefined)
  assert.equal(composerPasteNameFromIpc(null), undefined)
  assert.equal(composerPasteNameFromIpc('Notepad'), 'Notepad')

  for (const name of ['', 42, {}, 'x'.repeat(257)]) {
    assert.throws(() => composerPasteNameFromIpc(name), codeOf('invalid-name'))
  }
})

test('composerPasteAppshotIdFromIpc accepts only an optional 8-char lower-case hex id', () => {
  assert.equal(composerPasteAppshotIdFromIpc(undefined), undefined)
  assert.equal(composerPasteAppshotIdFromIpc(null), undefined)
  assert.equal(composerPasteAppshotIdFromIpc('0a1b2c3d'), '0a1b2c3d')

  for (const id of ['', 42, {}, '0A1B2C3D', '0a1b2c3', '0a1b2c3d4', '../x_1234', '0a1b2c3d\n']) {
    assert.throws(() => composerPasteAppshotIdFromIpc(id), codeOf('invalid-appshot-id'))
  }
})

test('composerPasteAppshotFromIpc takes an appshot id and its capture stamp together, or neither', () => {
  const id = '0a1b2c3d'
  const stamp = '2026-12-22_11-12-28'

  assert.equal(composerPasteAppshotFromIpc(undefined), undefined)
  assert.equal(composerPasteAppshotFromIpc({ text: 'a plain paste' }), undefined)
  assert.deepEqual(composerPasteAppshotFromIpc({ appshotId: id, appshotStamp: stamp }), { app: undefined, id, stamp })
  assert.deepEqual(composerPasteAppshotFromIpc({ name: 'Notepad', appshotId: id, appshotStamp: stamp }), {
    app: 'Notepad',
    id,
    stamp
  })

  assert.throws(() => composerPasteAppshotFromIpc({ appshotId: id }), codeOf('invalid-appshot-stamp'))
  assert.throws(() => composerPasteAppshotFromIpc({ appshotStamp: stamp }), codeOf('invalid-appshot-id'))
  assert.throws(() => composerPasteAppshotFromIpc({ appshotId: '../x_1234', appshotStamp: stamp }), codeOf('invalid-appshot-id'))
  assert.throws(() => composerPasteAppshotFromIpc({ name: '', appshotId: id, appshotStamp: stamp }), codeOf('invalid-name'))

  for (const bad of [
    '',
    42,
    {},
    '2026-12-22',
    '2026-12-22T11-12-28',
    '2026-12-22_11-12-28-321',
    '2026-12-22_11-12-28\n',
    '2026-13-22_11-12-28',
    '2026-12-32_11-12-28',
    '2026-12-22_24-12-28',
    '2026-12-22_11-60-28',
    '../../x_11-12-28'
  ]) {
    assert.throws(() => composerPasteAppshotFromIpc({ appshotId: id, appshotStamp: bad }), codeOf('invalid-appshot-stamp'))
  }
})

test('composerPastePathFromIpc accepts only a bounded, NUL-free path string', () => {
  assert.equal(composerPastePathFromIpc('/home/me/.hermes/composer-pastes/a.txt'), '/home/me/.hermes/composer-pastes/a.txt')

  for (const filePath of [undefined, null, '', 42, {}, 'a\0b', 'x'.repeat(4097)]) {
    assert.throws(() => composerPastePathFromIpc(filePath), codeOf('invalid-path'))
  }
})
