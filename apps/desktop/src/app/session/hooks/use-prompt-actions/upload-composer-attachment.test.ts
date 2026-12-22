// @vitest-environment jsdom
import { JsonRpcGatewayError } from '@hermes/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { uploadComposerAttachment } from '.'

// Per-file copy, matching the convention of the other shards in this directory
// (preview-open.test.tsx, session-tile-actions.test.ts): the id the desktop
// holds is the *runtime* session id from session.create.
const RUNTIME_SESSION_ID = 'rt-abc123'

// Kept byte-identical to index.test.tsx: both specifiers are alias-based and
// this file sits in the same directory, so the mocks resolve to the same
// modules the parent suite mocks.
vi.mock('@/hermes', () => ({
  getProfiles: vi.fn(async () => ({ profiles: [] })),
  getSession: vi.fn(),
  PROMPT_SUBMIT_REQUEST_TIMEOUT_MS: 1_800_000,
  setApiRequestProfile: vi.fn(),
  transcribeAudio: vi.fn()
}))

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestGatewayForAgent: vi.fn()
}))

describe('uploadComposerAttachment remote read failures', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('turns the raw 16MB IPC cap error into a friendly remote-gateway message', async () => {
    // electron/hardening.ts rejects the readFileDataUrl IPC with this exact
    // shape when a file exceeds the configured data-URL read cap.
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: {
        readFileDataUrl: vi.fn(async () => {
          throw new Error('File preview failed: file is too large (20971520 bytes; limit 16777216 bytes).')
        })
      }
    })

    const requestGateway = vi.fn(async () => ({}) as never)

    await expect(
      uploadComposerAttachment(
        { id: 'file:big', kind: 'file', label: 'huge.csv', path: '/abs/huge.csv' },
        { remote: true, requestGateway, sessionId: RUNTIME_SESSION_ID }
      )
    ).rejects.toThrow(/huge\.csv.*16 MB/)

    // The cap is hit before any gateway round-trip.
    expect(requestGateway).not.toHaveBeenCalled()
  })
})

describe('uploadComposerAttachment image cache contract', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('always re-reads the image from disk, even when a stale previewUrl is cached', async () => {
    // attachImagePath drops `previewUrl` as soon as a thumbnail exists, so a
    // populated `previewUrl` here does not mean it holds full-resolution
    // bytes (#93324) — the upload must never trust it and must always read
    // the on-disk file for the bytes the model receives.
    const readFileDataUrl = vi.fn(async () => 'data:image/png;base64,ZnJvbS1kaXNr')
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { readFileDataUrl }
    })

    const requestGateway = vi.fn(async (method: string) => {
      if (method === 'image.attach_bytes') {
        return { attached: true, path: '/gw/images/shot.png' } as never
      }

      return {} as never
    })

    const uploaded = await uploadComposerAttachment(
      {
        id: 'image:shot.png',
        kind: 'image',
        label: 'shot.png',
        path: '/local/shot.png',
        previewUrl: 'data:image/png;base64,c3RhbGUtY2FjaGVk'
      },
      { remote: true, requestGateway, sessionId: RUNTIME_SESSION_ID }
    )

    expect(readFileDataUrl).toHaveBeenCalledWith('/local/shot.png')
    expect(requestGateway).toHaveBeenCalledWith('image.attach_bytes', {
      content_base64: 'ZnJvbS1kaXNr',
      filename: 'shot.png',
      session_id: RUNTIME_SESSION_ID
    })
    expect(uploaded.path).toBe('/gw/images/shot.png')
  })
})

describe('uploadComposerAttachment local cross-platform staging', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('uses image.attach_bytes for a Windows image when the local backend cwd is POSIX', async () => {
    const readFileDataUrl = vi.fn(async () => 'data:image/jpeg;base64,aGVsbG8=')
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { readFileDataUrl }
    })

    const requestGateway = vi.fn(async (method: string) => {
      if (method === 'image.attach_bytes') {
        return { attached: true, path: '/root/tmp/photo.jpg' } as never
      }

      return {} as never
    })

    const uploaded = await uploadComposerAttachment(
      {
        id: 'image:photo.jpg',
        kind: 'image',
        label: 'photo.jpg',
        path: 'C:\\Users\\alice\\Pictures\\photo.jpg'
      },
      {
        backendCwd: '/root',
        remote: false,
        requestGateway,
        sessionId: RUNTIME_SESSION_ID
      }
    )

    expect(readFileDataUrl).toHaveBeenCalledWith('C:\\Users\\alice\\Pictures\\photo.jpg')
    expect(requestGateway).toHaveBeenCalledWith('image.attach_bytes', {
      content_base64: 'aGVsbG8=',
      filename: 'photo.jpg',
      session_id: RUNTIME_SESSION_ID
    })
    expect(requestGateway).not.toHaveBeenCalledWith('image.attach', expect.anything())
    expect(uploaded.path).toBe('/root/tmp/photo.jpg')
  })
})

describe('uploadComposerAttachment file names', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(window, 'hermesDesktop')
  })

  const APPSHOT_NAME = 'appshot_helium_2026-12-22_11-12-28_b58621cd.txt'

  // The person's label is no file name: a remote gateway would store "Helium window text (6-2.0 KB)", and
  // the sent message could not pair it with its screenshot. No tag: a copy from the queue or an edit.
  const appshotText = {
    id: 'file:appshot',
    kind: 'file' as const,
    label: 'Helium window text (6.0 KB)',
    path: `C:\\Users\\me\\.hermes\\composer-pastes\\${APPSHOT_NAME}`
  }

  const paste = {
    id: 'file:paste',
    kind: 'file' as const,
    label: 'Pasted content (4.0 KB)',
    path: '/home/me/.hermes/composer-pastes/pasted_content_2026-12-22_10-12-28-321_a22428.txt'
  }

  it.each([
    ['an appshot text under its own file name', appshotText, APPSHOT_NAME],
    ['an ordinary paste under its label', paste, 'Pasted content (4.0 KB)']
  ])('uploads %s to a remote gateway, and keeps the chip label', async (_case, attachment, name) => {
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { readFileDataUrl: vi.fn(async () => 'data:text/plain;base64,aGk=') }
    })
    const requestGateway = vi.fn(async () => ({ attached: true, ref_text: '@file:.hermes/attachments/stored' }) as never)

    const uploaded = await uploadComposerAttachment(attachment, { remote: true, requestGateway, sessionId: RUNTIME_SESSION_ID })

    expect(requestGateway).toHaveBeenCalledExactlyOnceWith(
      'file.attach',
      expect.objectContaining({ data_url: 'data:text/plain;base64,aGk=', name })
    )
    expect(uploaded.label).toBe(attachment.label)
  })

  it.each([
    ['an appshot text under its own file name', appshotText, APPSHOT_NAME],
    ['an ordinary paste under its label', paste, 'Pasted content (4.0 KB)']
  ])('sends the bytes of %s when the gateway may not read the path', async (_case, attachment, name) => {
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { readFileDataUrl: vi.fn(async () => 'data:text/plain;base64,aGk=') }
    })

    const requestGateway = vi.fn(async (_method: string, params?: Record<string, unknown>) => {
      if (params?.path) {
        throw new JsonRpcGatewayError('attachment is not readable', { data: { field: 'path', reason: 'permission_denied' } })
      }

      return { attached: true, ref_text: '@file:.hermes/attachments/stored' } as never
    })

    await uploadComposerAttachment(attachment, { remote: false, requestGateway, sessionId: RUNTIME_SESSION_ID })

    expect(requestGateway.mock.calls.map(([, params]) => [params?.name, params?.data_url])).toEqual([
      [name, undefined],
      [name, 'data:text/plain;base64,aGk=']
    ])
  })
})

describe('uploadComposerAttachment audio and video clips', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(window, 'hermesDesktop')
  })

  it('queues a local clip by path with media.attach, never as a file reference', async () => {
    const requestGateway = vi.fn(async () => ({ attached: true, kind: 'audio', path: '/abs/beeps.wav' }) as never)

    const next = await uploadComposerAttachment(
      { id: 'audio:/abs/beeps.wav', kind: 'audio', label: 'beeps.wav', path: '/abs/beeps.wav' },
      { remote: false, requestGateway, sessionId: RUNTIME_SESSION_ID }
    )

    expect(requestGateway).toHaveBeenCalledWith('media.attach', { path: '/abs/beeps.wav', session_id: RUNTIME_SESSION_ID })
    expect(next).toMatchObject({ attachedSessionId: RUNTIME_SESSION_ID, kind: 'audio', path: '/abs/beeps.wav' })
    expect(next.refText).toBeUndefined()
  })

  it('sends the clip bytes with media.attach_bytes to a remote gateway', async () => {
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true,
      value: { readFileDataUrl: vi.fn(async () => 'data:video/mp4;base64,Y2xpcA==') }
    })

    const requestGateway = vi.fn(async () => ({ attached: true, kind: 'video', path: '/gw/media/clip.mp4' }) as never)

    const next = await uploadComposerAttachment(
      { id: 'video:/abs/clip.mp4', kind: 'video', label: 'clip.mp4', path: '/abs/clip.mp4' },
      { remote: true, requestGateway, sessionId: RUNTIME_SESSION_ID }
    )

    expect(requestGateway).toHaveBeenCalledWith('media.attach_bytes', {
      content_base64: 'Y2xpcA==',
      filename: 'clip.mp4',
      session_id: RUNTIME_SESSION_ID
    })
    expect(next.path).toBe('/gw/media/clip.mp4')
  })

  it('reports the gateway refusal instead of dropping the clip', async () => {
    const requestGateway = vi.fn(async () => ({ attached: false, message: 'clip is longer than 20 minutes' }) as never)

    await expect(
      uploadComposerAttachment(
        { id: 'audio:/abs/long.mp3', kind: 'audio', label: 'long.mp3', path: '/abs/long.mp3' },
        { remote: false, requestGateway, sessionId: RUNTIME_SESSION_ID }
      )
    ).rejects.toThrow('clip is longer than 20 minutes')
  })
})
