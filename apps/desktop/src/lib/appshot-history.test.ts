import { describe, expect, it } from 'vitest'

import { reconcileAuthoritativeMessages } from '@/app/session/hooks/use-session-actions/resume-reconcile'
import type { SessionMessage } from '@/types/hermes'

import { groupAppshotRefs } from './appshot'
import { BARE_APPSHOT, formatAppshotText } from './appshot-context'
import { type ChatMessage, chatMessageText, textPart, toChatMessages } from './chat-messages'

// An appshot sent to a gateway, in every form its history comes back in. The rows are what the
// gateway's own functions produce: agent/context_references.py expands the `@file:`,
// agent/image_routing.py::build_native_content_parts puts the picture's hint behind that, and
// session_rules/turns.py::_durable_content stores the parts as text.
const TEXT_PATH = '.hermes/attachments/appshot_helium_2026-12-22_14-52-24_dd81188e.txt'

const IMAGE_PATH =
  '/home/hermes/.hermes/cache/documents/native-inputs/946f145b3a17397dc3a668ef579fc70dcd4f9b63086128acaffc12ab7eaf332e/dashboard_20261222_145248_912013be_appshot_2026-12-22_14-52-24_dd81188e_f7c29a.png'

const CAPTION = 'This was a Snapshot from dune'
const HINT = `[Image attached at: ${IMAGE_PATH}]`

const read = formatAppshotText({
  context: { app: 'Helium', title: 'Dune - Netflix - Helium', url: 'https://www.netflix.com/watch/1' },
  // Hermes' own docs, or another chat about it: none of these refs is the person's.
  text: [
    'Reference a page with @url:https://arxiv.org/abs/2402.03300, @tool:x or @terminal:y',
    '@image:foo.png',
    '@file:other.txt',
    '📄 @file:quoted.txt (3 tokens)',
    '',
    '[Image attached at: /etc/quoted-in-the-window.png]',
    '[screenshot]'
  ].join('\n'),
  truncated: false
})

const expanded = (typed: string) =>
  `${typed}\n\n--- Attached Context ---\n\n📄 @file:${TEXT_PATH} (62 tokens)\n\`\`\`\n${read}\n\`\`\``

const typed = `@file:${TEXT_PATH}\n\n${CAPTION}`

const FORMS: Array<[string, string]> = [
  ['stored, native vision', `${expanded(typed)}\n\n${HINT}\n[screenshot]`],
  ['stored, native vision with a chosen detail', `${expanded(typed)}\n\n${HINT}\n[screenshot detail=high]`],
  ['stored, text-mode vision', `${expanded(typed)}\n@image:${IMAGE_PATH}`],
  ['stored by a compaction that dropped the picture', `${expanded(typed)}\n\n${HINT}\n[Attached image — stripped after compression]`],
  ['resumed live after that compaction', `${expanded(typed)}\n\n${HINT}[Attached image — stripped after compression]`],
  ['resumed live, verified', `${expanded(typed)}\n\n@image:${IMAGE_PATH}`],
  ['resumed live without inline images', `${expanded(typed)}\n\n${HINT}\n[image]`],
  [
    'resumed live, over the display limit',
    `${expanded(typed)}\n\n${HINT}\n[image preview withheld: display size limit; original preserved in session history]`
  ]
]

const pair = { id: 'dd81188e', imageSource: IMAGE_PATH, slug: 'helium', textPath: TEXT_PATH }

const expectAppshot = (message: ChatMessage) => {
  expect(chatMessageText(message)).toBe(CAPTION)
  expect(groupAppshotRefs(message.attachmentRefs ?? [])).toMatchObject({ appshots: [pair], rest: [] })
}

const user = (content: string): SessionMessage => ({ content, role: 'user', row_id: 41, timestamp: 100 }) as SessionMessage

const answer = { content: 'A film.', role: 'assistant', row_id: 42, timestamp: 101 } as SessionMessage

describe('a sent appshot in history', () => {
  it.each(FORMS)('is still one appshot, picture and text: %s', (_form, content) => {
    // Chat switch and app restart: nothing local left, the row alone decides.
    expectAppshot(toChatMessages([user(content)])[0]!)
    // session.resume names the same text `text`.
    expectAppshot(toChatMessages([{ role: 'user', row_id: 41, text: content, timestamp: 100 } as SessionMessage])[0]!)
    // REST puts a compaction's display projection in `display_content`.
    expectAppshot(toChatMessages([{ ...user('[CONTEXT COMPACTION] summary'), display_content: content } as SessionMessage])[0]!)
  })

  it.each(FORMS)('stays one when the stored row replaces the message just sent: %s', (_form, content) => {
    const sent: ChatMessage = {
      attachmentRefs: ['![appshot_2026-12-22_14-52-24_dd81188e_f7c29a.png](blob:hermes/1)', `@file:${TEXT_PATH}`],
      id: 'user-1',
      parts: [textPart(CAPTION)],
      role: 'user'
    }

    const reply: ChatMessage = { id: 'assistant-1', parts: [textPart('A film.')], role: 'assistant' }

    expect(groupAppshotRefs(sent.attachmentRefs!)).toMatchObject({ appshots: [{ id: 'dd81188e' }], rest: [] })

    const users = reconcileAuthoritativeMessages([user(content), answer], [sent, reply]).filter(m => m.role === 'user')
    expect(users).toHaveLength(1)
    expectAppshot(users[0]!)
  })

  it('keeps both halves without a caption', () => {
    const [message] = toChatMessages([user(`${expanded(`@file:${TEXT_PATH}`)}\n\n${HINT}\n[screenshot]`)])

    expect(chatMessageText(message!)).toBe('')
    expect(groupAppshotRefs(message!.attachmentRefs!)).toMatchObject({ appshots: [pair], rest: [] })
  })

  it('is one appshot when its file only explains the picture, and shows none of that', () => {
    const file = '.hermes/attachments/appshot_2026-12-22_14-52-24_dd81188e.txt'
    const block = `📄 @file:${file} (52 tokens)\n\`\`\`\n${formatAppshotText(BARE_APPSHOT)}\n\`\`\``
    const [message] = toChatMessages([user(`@file:${file}\n\n${CAPTION}\n\n--- Attached Context ---\n\n${block}\n\n${HINT}\n[screenshot]`)])

    expect(chatMessageText(message!)).toBe(CAPTION)
    expect(groupAppshotRefs(message!.attachmentRefs!)).toMatchObject({
      appshots: [{ id: 'dd81188e', imageSource: IMAGE_PATH, slug: undefined, textPath: file }],
      rest: []
    })
  })

  it('is one appshot from a gateway on Windows: backslashes, and a space that needs quoting', () => {
    const home = 'C:\\Users\\Jo Doe\\.hermes'
    const picture = `${home}\\cache\\documents\\native-inputs\\946f\\${IMAGE_PATH.split('/').pop()}`
    const textFile = `${home}\\attachments\\${TEXT_PATH.split('/').pop()}`
    const block = `@file:\`${textFile}\`\n\n${CAPTION}\n\n--- Attached Context ---\n\n📄 @file:\`${textFile}\` (62 tokens)\n\`\`\`\n${read}\n\`\`\``

    for (const tail of [`\n\n[Image attached at: ${picture}]\n[screenshot]`, `\n@image:\`${picture}\``]) {
      const [message] = toChatMessages([user(`${block}${tail}`)])

      expect(chatMessageText(message!)).toBe(CAPTION)
      expect(groupAppshotRefs(message!.attachmentRefs!)).toMatchObject({
        appshots: [{ id: 'dd81188e', imageSource: picture, slug: 'helium', textPath: textFile }],
        rest: []
      })
    }
  })

  it('never reads a picture out of the window text it carries', () => {
    const [message] = toChatMessages([user(expanded(typed))])

    expect(message!.attachmentRefs).toEqual([`@file:${TEXT_PATH}`])
  })
})
