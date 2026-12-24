import { describe, expect, it } from 'vitest'

import { sentAttachmentRefs } from '@/lib/chat-runtime'
import type { ComposerAttachment } from '@/store/composer'

import { countRedactionSentinels, redactLinkTarget } from '../../electron/redact-secrets'

import {
  appshotIdFromPath,
  appshotIncludedParts,
  appshotLabel,
  appshotRedactions,
  appshotStamp,
  appshotUrlHost,
  carriesAppshotRead,
  formatAppshotWithout,
  groupAppshotRefs,
  groupComposerAttachments,
  isAppshotId,
  newAppshotId
} from './appshot'
import { type AppshotText, BARE_APPSHOT, formatAppshotText, parseAppshotText } from './appshot-context'

const STAMP = '2026-12-22_11-12-28'

const helium: AppshotText = {
  context: { app: 'Helium', process: 'helium.exe', title: 'YouTube - Helium', url: 'www.youtube.com/watch?v=abc' },
  text: 'Video page text',
  truncated: true
}

const image = (id: string, extra: Partial<ComposerAttachment> = {}): ComposerAttachment => ({
  appshot: { id, part: 'image' },
  id: `image:/tmp/appshot_${STAMP}_${id}_abcdef.png`,
  kind: 'image',
  label: `appshot_${STAMP}_${id}_abcdef.png`,
  path: `/tmp/appshot_${STAMP}_${id}_abcdef.png`,
  ...extra
})

const text = (id: string): ComposerAttachment => ({
  appshot: { id, stamp: STAMP, part: 'text', read: helium, removed: [] },
  id: `file:/home/composer-pastes/appshot_helium_${STAMP}_${id}.txt`,
  kind: 'file',
  label: 'Helium window text (1 KB)',
  path: `/home/composer-pastes/appshot_helium_${STAMP}_${id}.txt`
})

const file: ComposerAttachment = { id: 'file:notes.md', kind: 'file', label: 'notes.md', path: 'notes.md' }

it('keeps link targets independent from text and page URL, recounts after removal and never adds fetch advice to info', () => {
  const links = [{ name: 'Docs', url: 'https://example.test/?key=«redacted:query:key»' }]
  const read = { ...helium, links, redactions: 1 }
  expect(parseAppshotText(formatAppshotWithout(read, ['text', 'url']))).toMatchObject({ links, redactions: 1, text: '' })
  expect(formatAppshotWithout(read, ['links'])).not.toMatch(/Docs|redacted/)
  expect(formatAppshotWithout({ ...helium, infoOnly: true, text: '' }, [])).not.toContain('fetched')
})

describe('appshot ids and names', () => {
  it('makes fresh 8-hex ids', () => {
    const ids = new Set(Array.from({ length: 50 }, newAppshotId))

    expect([...ids].every(isAppshotId)).toBe(true)
    expect(ids.size).toBe(50)
  })

  it('stamps a capture in local time, each field padded', () => {
    expect(appshotStamp(new Date(2026, 0, 2, 3, 4, 5))).toBe('2026-01-02_03-04-05')
    expect(appshotStamp(new Date(2026, 11, 22, 23, 12, 28, 999))).toBe('2026-12-22_23-12-28')
  })

  it('reads the appshot from a screenshot or window text file name, wherever it sits', () => {
    expect(appshotIdFromPath('C:\\Users\\me\\AppData\\composer-images\\appshot_2026-12-22_11-12-28_0a1b2c3d_abcdef.png')).toEqual({
      id: '0a1b2c3d',
      part: 'image'
    })
    expect(appshotIdFromPath('attachments/appshot_microsoft-word_2026-12-22_11-12-28_0a1b2c3d.txt')).toEqual({
      id: '0a1b2c3d',
      part: 'text',
      slug: 'microsoft-word'
    })
    // Saved without an app: the name says none.
    expect(appshotIdFromPath('/tmp/appshot_2026-12-22_11-12-28_0a1b2c3d-2.txt')).toEqual({ id: '0a1b2c3d', part: 'text' })

    for (const path of [
      '/tmp/appshot_0a1b2c3d.png',
      '/tmp/appshot_0a1b2c3d_abcdef.png',
      '/tmp/helium_appshot_0a1b2c3d_2026-12-20_10-00-00-000_abcdef.txt',
      '/tmp/appshot_2026-12-22_11-12-28_0a1b2c3d.png',
      '/tmp/composer_2026_abcdef.png',
      '/tmp/notepad_window_text_2026_abcdef.txt',
      '/tmp/pasted_content_2026_abcdef.txt',
      '/tmp/upload_1234_shot.png'
    ]) {
      expect(appshotIdFromPath(path), path).toBeNull()
    }
  })
})

describe('appshot labels', () => {
  it('names the app with the URL host (scheme optional, www. dropped), else the window title, else nothing', () => {
    expect(appshotLabel('Helium', appshotIncludedParts(helium))).toEqual({ app: 'Helium', detail: 'youtube.com' })
    expect(appshotLabel('Helium', { url: 'https://www.example.org:8080/a?b' })).toEqual({
      app: 'Helium',
      detail: 'example.org'
    })
    expect(appshotLabel('Notepad', { title: 'notes.txt - Notepad', url: undefined })).toEqual({
      app: 'Notepad',
      detail: 'notes.txt'
    })
    expect(appshotLabel('Notepad', { title: undefined, url: undefined })).toEqual({ app: 'Notepad', detail: undefined })
    expect(appshotLabel('Notepad')).toEqual({ app: 'Notepad', detail: undefined })
  })

  it.each([
    ['Modrinth App', 'Modrinth App', undefined],
    ['Modrinth App', ' modrinth app ', undefined],
    ['Notepad', ' - Notepad', undefined],
    ['Notepad', 'Notes - Notepad', 'Notes'],
    ['notepad', 'Notes  -  NOTEPAD', 'Notes'],
    ['Modrinth App', 'Fabric – Modrinth App', 'Fabric'],
    ['Notepad', 'Notepad — draft.txt', 'draft.txt'],
    ['Mail', 'Inbox | Mail', 'Inbox'],
    ['Notepad++', 'todo.md - Notepad++', 'todo.md'],
    ['Notepad', 'Notepad++', 'Notepad++'],
    ['Notes', 'Notesbook', 'Notesbook'],
    ['Code', 'Codebase - Visual Studio Code', 'Codebase - Visual Studio Code'],
    ['Notepad', 'My Notepad notes', 'My Notepad notes'],
    ['Notepad', 'Notepad - Notepad', undefined],
    ['Notepad', 'todo.md - Notepad++', 'todo.md - Notepad++'],
    ['Notepad', 'my-notepad', 'my-notepad']
  ])('for %s, shows the window title "%s" as %s', (app, title, detail) => {
    expect(appshotLabel(app, { title })).toEqual({ app, detail })
  })

  it('takes a host from what the address bar shows, even when it is not a parseable URL', () => {
    expect(appshotUrlHost('localhost:3000/app')).toBe('localhost')
    expect(appshotUrlHost('file:///C:/notes.html')).toBeUndefined()
    expect(appshotUrlHost('   ')).toBeUndefined()
  })
})

describe('appshot parts', () => {
  it('lists what a read still includes and rewrites it without the removed parts', () => {
    expect(appshotIncludedParts(helium, ['url'])).toEqual({
      app: 'Helium',
      text: 'Video page text',
      title: 'YouTube - Helium',
      url: undefined
    })

    const withoutText = formatAppshotWithout(helium, ['text'])
    expect(withoutText).not.toContain('not available')
    expect(parseAppshotText(withoutText)).toEqual({
      context: { app: 'Helium', title: 'YouTube - Helium', url: 'www.youtube.com/watch?v=abc' },
      text: '',
      truncated: false
    })

    expect(parseAppshotText(formatAppshotWithout(helium, ['url', 'title']))).toEqual({
      context: { app: 'Helium', title: '' },
      text: 'Video page text',
      truncated: true
    })
  })

  it('drops only the App line when the app is removed', () => {
    const withoutApp = formatAppshotWithout(helium, ['app'])

    expect(withoutApp.split('\n').slice(2, 4)).toEqual(['Window: YouTube - Helium', 'URL: www.youtube.com/watch?v=abc'])
    expect(withoutApp).not.toMatch(/Helium \(|helium\.exe|^App:/m)
    expect(parseAppshotText(withoutApp)).toStrictEqual({
      context: { title: 'YouTube - Helium', url: 'www.youtube.com/watch?v=abc' },
      text: 'Video page text',
      truncated: true
    })
    expect(appshotIncludedParts(helium, ['app'])).toEqual({ ...appshotIncludedParts(helium), app: undefined })
  })

  it('keeps nothing of the window once the last part beside its app is removed, whatever the order', () => {
    const bare = formatAppshotText(BARE_APPSHOT)
    const redacted = { ...helium, redactions: 3 }

    for (const removed of [['text', 'title', 'url'], ['url', 'app', 'text', 'title']] as const) {
      expect(carriesAppshotRead(appshotIncludedParts(redacted, removed))).toBe(false)
      expect(formatAppshotWithout(redacted, removed)).toBe(bare)
    }

    // All a password manager gives: kept while the person took nothing away.
    const nameOnly: AppshotText = { context: { app: 'KeePassXC', title: '' }, text: '', truncated: false, infoOnly: true }
    expect(appshotIncludedParts(nameOnly).app).toBe('KeePassXC')
    expect(formatAppshotWithout(nameOnly, ['app'])).toBe(bare)
  })

  it('counts a redaction in the app name only while the app is included', () => {
    const read: AppshotText = {
      context: { app: 'Helium «redacted:github-token»', process: 'helium.exe', title: 'Inbox', url: 'example.com/?code=«redacted:query:code»' },
      text: 'Video page text',
      truncated: false,
      redactions: 2
    }

    expect(appshotRedactions(read, ['text'])).toBe(2)
    expect(appshotRedactions(read, ['app'])).toBe(1)
    expect(appshotRedactions(read, ['app', 'url'])).toBe(0)
    expect(parseAppshotText(formatAppshotWithout(read, ['app']))?.redactions).toBe(1)
    expect(formatAppshotWithout(read, ['app', 'url'])).not.toContain('redacted')
  })

  it('counts only the redactions in the parts still included, in the detail and in the file', () => {
    const read: AppshotText = {
      context: {
        app: 'Helium',
        process: 'helium.exe',
        title: '«redacted:github-token» - Helium',
        url: 'example.com/r?token=«redacted:query:token»'
      },
      text: 'key «redacted:api-key» and «redacted:jwt»',
      truncated: false,
      redactions: 4
    }

    expect(appshotRedactions(read)).toBe(4)
    expect(appshotRedactions(read, ['url'])).toBe(3)
    expect(appshotRedactions(read, ['text', 'title'])).toBe(1)
    expect(appshotRedactions(read, ['text', 'title', 'url'])).toBe(0)
    expect(appshotRedactions({ ...helium, redactions: 0 }, ['url'])).toBe(0)
    // A sentinel the window itself showed never raises main's count.
    expect(appshotRedactions({ ...read, redactions: 1 }, ['url'])).toBe(1)

    expect(parseAppshotText(formatAppshotWithout(read, ['text']))?.redactions).toBe(2)
    expect(formatAppshotWithout(read, ['text', 'title', 'url'])).not.toContain('redacted.')
  })

  // Main sums each link's count into the read's (command-screenshot-text.ts `redactedRead`).
  const linkRead = (urls: string[], text = ''): AppshotText => {
    const redacted = urls.map(url => redactLinkTarget(url))

    return {
      ...helium,
      text,
      links: redacted.map(({ text: url }) => ({ name: 'Open', url })),
      redactions: countRedactionSentinels(text) + redacted.reduce((sum, { count }) => sum + count, 0)
    }
  }

  it('never counts a link path token as a hidden secret, before or after a removal, nor notes it to the model', () => {
    const read = linkRead(['https://example.com/reset/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'])

    expect(read.links?.[0]?.url).toBe('https://example.com/reset/«redacted:path-token»')
    expect(appshotRedactions(read)).toBe(0)
    expect(formatAppshotText(read)).not.toContain('credential-like')

    const withKey = linkRead(read.links!.map(link => link.url), 'key «redacted:api-key»')
    expect(appshotRedactions(withKey)).toBe(1)
    expect(appshotRedactions(withKey, ['url'])).toBe(1)
    expect(appshotRedactions(withKey, ['text'])).toBe(0)
    expect(parseAppshotText(formatAppshotWithout(withKey, ['url']))?.redactions).toBe(1)
  })

  it('still counts a real credential in a link', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9' + '.eyJzdWIiOiIxMjM0NTY3ODkwIn0' + '.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
    const read = linkRead([`https://deploy:Hunter22@ci.example.com/job/42`, `https://example.com/auth/${jwt}`])

    expect(appshotRedactions(read)).toBe(2)
    expect(appshotRedactions(read, ['text'])).toBe(2)
    expect(appshotRedactions(read, ['links'])).toBe(0)
    expect(formatAppshotText(read)).toContain('Note: 2 credential-like values were redacted.')
  })
})

describe('groupComposerAttachments', () => {
  it('makes one appshot item, in the screenshot place, of a tagged screenshot and its text', () => {
    const items = groupComposerAttachments([file, image('0a1b2c3d'), text('0a1b2c3d')])

    expect(items).toEqual([
      { kind: 'attachment', attachment: file },
      { kind: 'appshot', id: '0a1b2c3d', image: image('0a1b2c3d'), text: text('0a1b2c3d') }
    ])
  })

  it('makes a tagged screenshot an appshot from the first, never a plain image chip, with or without text or app', () => {
    const bare = image('0a1b2c3d')
    expect(groupComposerAttachments([bare])).toEqual([{ kind: 'appshot', id: '0a1b2c3d', image: bare }])

    const named = image('0a1b2c3d', { appshot: { app: 'Helium', id: '0a1b2c3d', part: 'image' } })
    expect(groupComposerAttachments([named])).toEqual([{ kind: 'appshot', id: '0a1b2c3d', image: named }])
  })

  it('groups by the in-memory tag only: names alone, other ids and a lone text stay separate chips', () => {
    const untagged = { ...image('0a1b2c3d'), appshot: undefined }
    const items = groupComposerAttachments([text('11111111'), untagged, image('22222222'), text('0a1b2c3d')])

    expect(items).toEqual([
      { kind: 'attachment', attachment: text('11111111') },
      { kind: 'attachment', attachment: untagged },
      { kind: 'appshot', id: '22222222', image: image('22222222') },
      { kind: 'attachment', attachment: text('0a1b2c3d') }
    ])
  })
})

// What a remote gateway makes of the two uploads: the picture under its own prefix, the text under the
// uploaded name in the session's attachments (`-2` once that name is taken).
const GATEWAY_IMAGE_DIR = '/home/hermes/.hermes/images'
const gatewayImage = (id: string) => `${GATEWAY_IMAGE_DIR}/dashboard_20261222_111240_c6fc49b7_appshot_${STAMP}_${id}_efc5fc.png`

describe('groupAppshotRefs', () => {
  const imageRef = '@image:/home/me/.config/Hermes/composer-images/appshot_2026-12-22_11-12-28_0a1b2c3d_abcdef.png'
  const textRef = '@file:attachments/appshot_helium_2026-12-22_11-12-28_0a1b2c3d.txt'

  it('pairs a sent screenshot and window text by the id in their names, in either order', () => {
    const plain = '@file:notes.md'

    expect(groupAppshotRefs([textRef, plain, imageRef])).toEqual({
      appshots: [
        {
          id: '0a1b2c3d',
          imageRef,
          imageSource: '/home/me/.config/Hermes/composer-images/appshot_2026-12-22_11-12-28_0a1b2c3d_abcdef.png',
          slug: 'helium',
          textPath: 'attachments/appshot_helium_2026-12-22_11-12-28_0a1b2c3d.txt',
          textRef
        }
      ],
      rest: [plain]
    })
  })

  it('reads the optimistic bubble shapes: a quoted path and a markdown object-URL image', () => {
    const quoted = '@file:`C:\\Users\\Jo Doe\\.hermes\\composer-pastes\\appshot_helium_2026-12-22_11-12-28_0a1b2c3d.txt`'
    const blob = `![${encodeURIComponent('appshot_2026-12-22_11-12-28_0a1b2c3d_abcdef.png')}](blob:hermes/1)`
    const { appshots, rest } = groupAppshotRefs([blob, quoted])

    expect(rest).toEqual([])
    expect(appshots[0]).toMatchObject({
      imageSource: 'blob:hermes/1',
      textPath: 'C:\\Users\\Jo Doe\\.hermes\\composer-pastes\\appshot_helium_2026-12-22_11-12-28_0a1b2c3d.txt'
    })
  })

  it('pairs a message sent to a remote gateway, from the refs its bubble shows', () => {
    const uploaded = (previewUrl?: string) => [
      { ...image('0a1b2c3d'), path: gatewayImage('0a1b2c3d'), previewUrl },
      { ...text('0a1b2c3d'), refText: `@file:.hermes/attachments/appshot_helium_${STAMP}_0a1b2c3d.txt` }
    ]

    // The picture still shows its object URL (named for the PC's file), or loads from the gateway.
    for (const refs of [sentAttachmentRefs(uploaded('blob:hermes/1')), sentAttachmentRefs(uploaded())]) {
      expect(refs).toHaveLength(2)
      expect(groupAppshotRefs(refs)).toMatchObject({
        appshots: [{ id: '0a1b2c3d', slug: 'helium', textPath: `.hermes/attachments/appshot_helium_${STAMP}_0a1b2c3d.txt` }],
        rest: []
      })
    }
  })

  it('pairs reloaded gateway history by id: two appshots of one app, one text file renamed on a collision', () => {
    const first = `@file:.hermes/attachments/appshot_helium_${STAMP}_0a1b2c3d-2.txt`
    const second = `@file:.hermes/attachments/appshot_helium_${STAMP}_9e8d7c6b.txt`
    const images = [`@image:${gatewayImage('9e8d7c6b')}`, `@image:${gatewayImage('0a1b2c3d')}`]
    const { appshots, rest } = groupAppshotRefs([first, second, ...images])

    expect(rest).toEqual([])
    expect(appshots.map(({ id, imageRef: shot, textRef: read }) => [id, shot, read])).toEqual([
      ['9e8d7c6b', images[0], second],
      ['0a1b2c3d', images[1], first]
    ])
  })

  it('pairs an appshot re-sent from gateway history: a second picture prefix, a second text suffix', () => {
    const refs = [
      `@image:${GATEWAY_IMAGE_DIR}/dashboard_20261222_111502_0b1c2d3e_dashboard_20261222_111240_c6fc49b7_appshot_${STAMP}_0a1b2c3d_efc5fc.png`,
      `@file:.hermes/attachments/appshot_helium_${STAMP}_0a1b2c3d-2-2.txt`
    ]

    expect(groupAppshotRefs(refs)).toMatchObject({ appshots: [{ id: '0a1b2c3d', slug: 'helium' }], rest: [] })
  })

  it('pairs an appshot whose app was removed, and names no app', () => {
    const refs = [`@image:${gatewayImage('0a1b2c3d')}`, `@file:.hermes/attachments/appshot_${STAMP}_0a1b2c3d-2.txt`]
    const { appshots, rest } = groupAppshotRefs(refs)

    expect(rest).toEqual([])
    expect(appshots).toHaveLength(1)
    expect(appshots[0]!.slug).toBeUndefined()
  })

  it('leaves look-alike names as the files they are', () => {
    const shot = `@image:${gatewayImage('0a1b2c3d')}`

    for (const name of [
      'Helium window text (6.0 KB)',
      'Helium window text (6-2.0 KB)',
      `appshot_helium_${STAMP}_0a1b2c3.txt`,
      `appshot_helium_${STAMP}_0a1b2c3d4.txt`,
      `appshot_helium_${STAMP}_0A1B2C3D.txt`,
      'appshot_helium_0a1b2c3d.txt',
      `appshot_Helium_${STAMP}_0a1b2c3d.txt`,
      `my_appshot_helium_${STAMP}_0a1b2c3d.txt`,
      `dashboard_20261222_111240_c6fc49b7_appshot_helium_${STAMP}_0a1b2c3d.txt`,
      `appshot_helium_${STAMP}_0a1b2c3d.txt.md`
    ]) {
      const refs = [shot, `@file:\`.hermes/attachments/${name}\``]
      expect(groupAppshotRefs(refs), name).toEqual({ appshots: [], rest: refs })
    }

    const read = `@file:.hermes/attachments/appshot_helium_${STAMP}_0a1b2c3d.txt`

    for (const name of [
      `upload_20261222_111240_c6fc49b7_appshot_${STAMP}_0a1b2c3d_efc5fc.png`,
      `dashboard_c6fc49b7_appshot_${STAMP}_0a1b2c3d_efc5fc.png`,
      `appshot_helium_${STAMP}_0a1b2c3d_efc5fc.png`,
      `appshot_${STAMP}_0a1b2c3d.png`,
      'appshot_0a1b2c3d_efc5fc.png'
    ]) {
      const refs = [`@image:${GATEWAY_IMAGE_DIR}/${name}`, read]
      const { appshots, rest } = groupAppshotRefs(refs)
      expect(rest, name).toEqual([refs[0]])
      expect(appshots, name).toEqual([{ id: '0a1b2c3d', slug: 'helium', textPath: read.slice('@file:'.length), textRef: read }])
    }
  })

  it('leaves a lone screenshot and renamed files as they were', () => {
    const refs = [imageRef, '@image:/tmp/upload_1_shot.png', '@file:upload_2_helium-window-text.txt', '@file:notes.txt']

    expect(groupAppshotRefs(refs)).toEqual({ appshots: [], rest: refs })
  })

  it('keeps an appshot whose picture is gone, without one, beside another appshot’s lone picture', () => {
    const lone = '@file:attachments/appshot_helium_2026-12-22_11-12-28_ffffffff.txt'
    const { appshots, rest } = groupAppshotRefs([imageRef, lone])

    expect(rest).toEqual([imageRef])
    expect(appshots).toEqual([{ id: 'ffffffff', slug: 'helium', textPath: lone.slice('@file:'.length), textRef: lone }])
  })

  it('takes the picture a legacy upload renamed only when no other could be meant', () => {
    const upload = '@image:/home/me/.hermes/images/upload_k3x_9a0b.png'
    const other = '@image:/home/me/.hermes/images/upload_zzzz9a0b.png'
    const second = '@file:attachments/appshot_code_2026-12-22_11-12-28_9e8d7c6b.txt'

    expect(groupAppshotRefs([upload, textRef])).toMatchObject({ appshots: [{ id: '0a1b2c3d', imageRef: upload }], rest: [] })

    // A pasted picture too, or two appshots: any pairing would be a guess, and none is called missing.
    for (const [refs, count] of [
      [[upload, other, textRef], 1],
      [[upload, other, textRef, second], 2],
      [[upload, textRef, second], 2]
    ] as const) {
      const { appshots, rest } = groupAppshotRefs(refs)
      expect(rest).toEqual(refs.filter(ref => ref.startsWith('@image:')))
      expect(appshots).toHaveLength(count)
      expect(appshots.every(group => group.pictureUnidentified && !group.imageSource)).toBe(true)
    }

    // The appshot already has its own.
    expect(groupAppshotRefs([imageRef, upload, textRef])).toMatchObject({ appshots: [{ imageRef }], rest: [upload] })
    // No appshot text: an ordinary picture and file.
    expect(groupAppshotRefs([upload, '@file:notes.txt'])).toEqual({ appshots: [], rest: [upload, '@file:notes.txt'] })
  })

  it('never takes a picture under a gateway’s short name, and never calls the appshot’s own missing beside one', () => {
    for (const path of [
      '/home/me/.hermes/cache/documents/files/apple-river-stone.png',
      '/home/me/.hermes/cache/documents/files/air-art-ash-back-ball-band-bank-bar.jpeg',
      String.raw`C:\Users\Jo\.hermes\cache\documents\files\apple-river-stone.png`
    ]) {
      const short = `@image:${path}`

      expect(groupAppshotRefs([short, textRef]), path).toMatchObject({
        appshots: [{ id: '0a1b2c3d', pictureUnidentified: true }],
        rest: [short]
      })
      expect(groupAppshotRefs([short, textRef]).appshots[0]!.imageSource).toBeUndefined()
      expect(groupAppshotRefs([short, imageRef, textRef])).toMatchObject({ appshots: [{ imageRef }], rest: [short] })
      // It could be the appshot's as well as the legacy upload could.
      const upload = '@image:/home/me/.hermes/images/upload_k3x_9a0b.png'
      expect(groupAppshotRefs([short, upload, textRef])).toMatchObject({
        appshots: [{ pictureUnidentified: true }],
        rest: [short, upload]
      })
    }

    for (const path of [
      '/home/me/pictures/apple-river-stone.png',
      '/home/me/.hermes/cache/documents/files/apple-river.png',
      '/home/me/.hermes/cache/documents/files/holiday_photo-one-two.png'
    ]) {
      expect(groupAppshotRefs([`@image:${path}`, textRef]).appshots[0]!.pictureUnidentified, path).toBeUndefined()
    }
  })
})
