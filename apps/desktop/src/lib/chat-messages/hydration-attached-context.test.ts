import { describe, expect, it } from 'vitest'

import type { SessionMessage } from '@/types/hermes'

import { toChatMessages } from './hydration'
import { chatMessageText } from './parts'

// A turn that expanded an `@file:` and carried media, as the gateway stores it: the file's block
// first (agent/context_references.py), the media lines last (agent/image_routing.py, media_input.py).
const PHOTO = '/h/cache/documents/native-inputs/ab/dashboard_20261222_145248_912013be_holiday photo_f7c29a.png'
const SECOND = '/h/cache/documents/native-inputs/cd/second.png'
const VIDEO = '/h/cache/documents/native-inputs/ef/clip.mp4'
const context = (body = 'hello') => `--- Attached Context ---\n\n📄 @file:notes.txt (2 tokens)\n\`\`\`\n${body}\n\`\`\``

const hydrate = (content: string) => {
  const [message] = toChatMessages([{ content, role: 'user', timestamp: 100 } as SessionMessage])

  return { refs: message!.attachmentRefs, text: chatMessageText(message!) }
}

describe('media sent together with an @file: reference', () => {
  it('keeps every ordinary picture beside the file', () => {
    const tail = `[Image attached at: ${PHOTO}]\n[Image attached at: ${SECOND}]\n[screenshot]\n[screenshot]`

    expect(hydrate(`@file:notes.txt\n\nlook\n\n${context()}\n\n${tail}`)).toEqual({
      refs: ['@file:notes.txt', `@image:\`${PHOTO}\``, `@image:${SECOND}`],
      text: 'look'
    })
  })

  it('keeps the picture when the reference only left a warning', () => {
    const warned = '@file:missing.txt\n\nlook\n\n--- Context Warnings ---\n- @file:missing.txt: file not found'

    expect(hydrate(`${warned}\n\n[Image attached at: ${SECOND}]\n[screenshot]`)).toEqual({
      refs: ['@file:missing.txt', `@image:${SECOND}`],
      text: 'look'
    })
    expect(hydrate(warned)).toEqual({ refs: ['@file:missing.txt'], text: 'look' })
  })

  it('keeps a clip beside the file, and none of its frames', () => {
    const tail = [
      `[Video attached at: ${VIDEO} | 0:04]`,
      `[Video frames from ${VIDEO} | 2 frames in order, one every 1s from t=0s to t=1s]`,
      '[screenshot]',
      '[screenshot]'
    ].join('\n')

    const { refs, text } = hydrate(`@file:notes.txt\n\nlook\n\n${context()}\n\n${tail}`)

    expect(text).toBe('look')
    expect([...refs!].sort()).toEqual([`@file:${VIDEO}`, '@file:notes.txt'])
  })

  it('takes no picture from inside an attached file, nor from a hint without its placeholder', () => {
    const quoted = `[Image attached at: ${SECOND}]\n[screenshot]`

    for (const content of [
      `@file:notes.txt\n\nlook\n\n${context(`log\n\n${quoted}`)}`,
      `@file:notes.txt\n\nlook\n\n${context(`log\n\n${quoted}\n`)}`,
      `@file:notes.txt\n\nlook\n\n${context()}\n\n[Image attached at: ${SECOND}]`
    ]) {
      expect(hydrate(content)).toEqual({ refs: ['@file:notes.txt'], text: 'look' })
    }
  })

  it('lifts a picture a compaction stripped, without any file beside it', () => {
    for (const joint of ['\n', '']) {
      const tail = `[Image attached at: ${SECOND}]${joint}[Attached image — stripped after compression]`

      expect(hydrate(`look\n\n${tail}`)).toEqual({ refs: [`@image:${SECOND}`], text: 'look' })
    }
  })

  it('keeps the clip beside the picture as a resumed session lists them', () => {
    // tui_gateway/session_history.py::_user_media_display_text: the picture as a ref, the clip as its hint.
    const { refs, text } = hydrate(`@file:notes.txt\n\nlook\n\n${context()}\n\n@image:${SECOND}\n[Video attached at: ${VIDEO}]`)

    expect(text).toBe('look')
    expect([...refs!].sort()).toEqual([`@file:${VIDEO}`, '@file:notes.txt', `@image:${SECOND}`])
  })

  it('keeps a picture a resumed session inlined because its file no longer matches', () => {
    const inlined = `data:image/webp;base64,${'QUJD'.repeat(40)}`

    expect(hydrate(`@file:notes.txt\n\nlook\n\n${context()}\n\n[Image attached at: ${SECOND}]\n${inlined}`)).toEqual({
      refs: ['@file:notes.txt', `@image:${SECOND}`],
      text: 'look'
    })
  })
})

describe('refs of an attached-context block', () => {
  // Every header agent/context_references.py writes for a reference, each with a ref inside its body.
  const inside = 'see @url:https://x.test and\n@image:foo.png\n@file:inner.txt'

  const blocks = [
    `📄 @file:\`my notes.txt\`:1-5 (2 tokens)\n\`\`\`\n${inside}\n\`\`\``,
    '📎 @file:big.log (text file, approximately 90000 tokens, 1.2 MB) — too large to inline safely. It is available on disk at `/w/big.log`. Use read_file.',
    '📎 @file:clip.zip (application/zip, unknown size) — binary file, not inlined as text. It is available on disk at `/w/clip.zip`. Use your tools.',
    '📁 @folder:src (4 tokens)\nsrc/\n- a.ts (3 lines)',
    `🧾 git diff (4 tokens)\n\`\`\`diff\n+ ${inside}\n\`\`\``,
    `🌐 @url:https://example.test/page (9 tokens)\n${inside}`
  ]

  const block = `--- Attached Context ---\n\n${blocks.join('\n\n')}`

  it('come back from its headers when an older gateway stripped them from the prose', () => {
    const { refs, text } = hydrate(`look\n\n${block}\n@image:${SECOND}`)

    // `@url:` has no chip row of its own: it stays in the text, as a typed one does.
    expect(refs).toEqual(['@file:`my notes.txt`', '@file:big.log', '@file:clip.zip', '@folder:src', `@image:${SECOND}`])
    expect(text).toBe('@url:https://example.test/page\n\nlook')
  })

  it('are not taken from the block at all when the prose still has them', () => {
    const typed = '@file:`my notes.txt`:1-5 @file:big.log @file:clip.zip @folder:src @diff @url:https://example.test/page look'

    expect(hydrate(`${typed}\n\n${block}`)).toEqual({ refs: undefined, text: typed })
  })

  it('a fetched page has no fence: only hint lines ending the message can name a picture, and only the last ones', () => {
    const page = (end: string) =>
      `@url:https://x.test look\n\n--- Attached Context ---\n\n🌐 @url:https://x.test (9 tokens)\nA page\n@image:/etc/a.png\n\n${end}`

    const quoted = '[Image attached at: /etc/b.png]\n[screenshot]'

    // The gateway's own lines look the same, so without a real picture the page's are taken for one.
    expect(hydrate(page(quoted)).refs).toEqual(['@image:/etc/b.png'])
    expect(hydrate(page(`${quoted}\n\n[Image attached at: ${SECOND}]\n[screenshot]`)).refs).toEqual([`@image:${SECOND}`])
    expect(hydrate(page(`${quoted}\nmore`)).refs).toBeUndefined()
  })
})

describe('media lines a delivered result ends with', () => {
  const tail = `[Image attached at: ${SECOND}]\n[screenshot]`
  const head = '[ASYNC DELEGATION COMPLETE — deleg_1]\n\n--- RESULT ---\ndone'

  // The subagent read a page or a log that says these things: words of its result, not pictures of the user's.
  const results = [
    `${head}\n\n--- Context Warnings ---\n- quoted\n\n${tail}`,
    `${head}\n\n${context()}\n@image:${SECOND}`
  ]

  const row = (content: string, extra: Partial<SessionMessage>) =>
    toChatMessages([{ content, role: 'user', timestamp: 100, ...extra } as SessionMessage])[0]!

  it.each(results)('never become the notice, its title or its result: %#', content => {
    const notice = row(content, { display_kind: 'internal_notification', display_metadata: { presentation: 'notice' } })
    const older = row(content, { display_kind: 'async_delegation_complete' })

    expect(notice.role).toBe('system')
    expect(chatMessageText(notice)).not.toContain('@image:')
    expect(notice.asyncResult).not.toContain('@image:')
    expect(chatMessageText(older)).not.toContain('@image:')
    expect(older.asyncResult).not.toContain('@image:')
  })

  it('stay the pictures of a refused turn, which is still the message the user sent', () => {
    const refused = row(`@file:notes.txt\n\nlook\n\n${context()}\n\n${tail}`, { display_kind: 'content_refused' })

    expect(chatMessageText(refused)).toContain(`@image:${SECOND}`)
  })
})
