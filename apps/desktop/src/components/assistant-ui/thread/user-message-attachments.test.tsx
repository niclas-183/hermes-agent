import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, assert, beforeEach, describe, expect, it } from 'vitest'

import { assistantMessage, stubThreadEnvironment, stubThreadViewportSize, userMessage } from '../test-utils'

import { Thread } from '.'

stubThreadEnvironment()
stubThreadViewportSize()

const redesignCss = readFileSync(resolve(import.meta.dirname, 'redesign.css'), 'utf8')

function Harness({ messages }: { messages: ThreadMessage[] }) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({
    isRunning: false,
    messages,
    onNew: async () => {}
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread />
    </AssistantRuntimeProvider>
  )
}

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = redesignCss.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`))

  return match?.[1] ?? ''
}

beforeEach(() => {
  window.document.documentElement.dataset.shell = 'portal'
})

afterEach(() => {
  cleanup()
  delete window.document.documentElement.dataset.shell
})

describe('sent user image attachment alignment (HADESK-842)', () => {
  it('mounts user image attachments in aui_user-message-attachments alongside aui_embedded-images', async () => {
    const base = userMessage('with-image', 'check this screenshot')
    assert(base.role === 'user')
    const withImage: ThreadMessage = {
      ...base,
      metadata: {
        ...base.metadata,
        custom: {
          ...base.metadata.custom,
          attachmentRefs: ['@image:/tmp/pasted-shot.png']
        }
      }
    }

    const { container } = render(<Harness messages={[withImage, assistantMessage()]} />)

    await waitFor(() => {
      expect(container.querySelector('[data-slot="aui_user-message-attachments"]')).not.toBeNull()
    })

    const attachments = container.querySelector<HTMLElement>('[data-slot="aui_user-message-attachments"]')!
    expect(attachments.querySelector('[data-slot="aui_embedded-images"]')).not.toBeNull()
    // Lives outside the sticky prompt root so attachments scroll away behind the pinned bubble.
    expect(attachments.closest('[data-slot="aui_user-message-root"]')).toBeNull()
  })

  it('keeps image-only user turns in the same aui_user-message-attachments slot', async () => {
    const base = userMessage('image-only', '')
    assert(base.role === 'user')
    const imageOnly: ThreadMessage = {
      ...base,
      metadata: {
        ...base.metadata,
        custom: {
          ...base.metadata.custom,
          attachmentRefs: ['@image:/tmp/only-shot.png']
        }
      }
    }

    const { container } = render(<Harness messages={[imageOnly]} />)

    await waitFor(() => {
      expect(container.querySelector('[data-slot="aui_user-message-attachments"]')).not.toBeNull()
    })

    const attachments = container.querySelector<HTMLElement>('[data-slot="aui_user-message-attachments"]')!
    expect(attachments.querySelector('[data-slot="aui_embedded-images"]')).not.toBeNull()
  })

  it('right-aligns the user attachment container and wrapped image strip in Portal redesign', () => {
    const containerRule = ruleBody(":root[data-shell='portal'] [data-slot='aui_user-message-attachments']")
    expect(containerRule).toMatch(/align-self:\s*flex-end;/)
    expect(containerRule).toMatch(/justify-content:\s*flex-end;/)
    expect(containerRule).toMatch(/text-align:\s*end;/)

    const imagesMatch = redesignCss.match(
      /:root\[data-shell='portal'\][\s\S]*?\[data-slot='aui_user-message-attachments'\][\s\S]*?\[data-slot='aui_embedded-images'\]\s*\{([^}]+)\}/
    )
    expect(imagesMatch?.[1] ?? '').toMatch(/justify-content:\s*flex-end;/)
  })
})

describe('sent appshot attachments', () => {
  const withRefs = (id: string, attachmentRefs: string[], caption = 'what is on this page?'): ThreadMessage => {
    const base = userMessage(id, caption)
    assert(base.role === 'user')

    return { ...base, metadata: { ...base.metadata, custom: { ...base.metadata.custom, attachmentRefs } } }
  }

  const imageRef = '@image:/home/me/.config/Hermes/composer-images/appshot_2026-12-22_11-12-28_0a1b2c3d_abcdef.png'
  const textRef = '@file:attachments/appshot_helium_2026-12-22_11-12-28_0a1b2c3d.txt'

  it('renders a screenshot and its window text file, as reloaded, as one appshot chip', async () => {
    const { container } = render(<Harness messages={[withRefs('appshot', [textRef, imageRef]), assistantMessage()]} />)

    await waitFor(() => expect(container.querySelector('[data-appshot-id="0a1b2c3d"]')).not.toBeNull())
    const attachments = container.querySelector<HTMLElement>('[data-slot="aui_user-message-attachments"]')!
    expect(attachments.querySelector('[data-appshot-id="0a1b2c3d"]')).not.toBeNull()
    expect(attachments.querySelector('[data-slot="aui_directive-chip"]')).toBeNull()
    expect(attachments.querySelector('[data-slot="aui_embedded-images"]')).toBeNull()
  })

  it('shows a text without its picture as an appshot, never a file, beside a picture that is not its own', async () => {
    const lone = '@file:attachments/appshot_helium_2026-12-22_11-12-28_ffffffff.txt'
    const { container } = render(<Harness messages={[withRefs('halves', [lone, imageRef]), assistantMessage()]} />)

    await waitFor(() => expect(container.querySelector('[data-slot="aui_user-message-attachments"]')).not.toBeNull())
    const attachments = container.querySelector<HTMLElement>('[data-slot="aui_user-message-attachments"]')!
    expect([...attachments.querySelectorAll('[data-appshot-id]')].map(node => node.getAttribute('data-appshot-id'))).toEqual([
      'ffffffff'
    ])
    expect(attachments.textContent).not.toContain('.txt')
    expect(attachments.querySelector('[data-slot="aui_embedded-images"]')).not.toBeNull()
  })

  it('keeps the appshot chip without a caption, and an ordinary file an ordinary chip', async () => {
    const { container, unmount } = render(<Harness messages={[withRefs('text-only', [textRef], ''), assistantMessage()]} />)

    await waitFor(() => expect(container.querySelector('[data-appshot-id="0a1b2c3d"]')).not.toBeNull())
    expect(container.querySelector('[data-slot="aui_directive-chip"]')).toBeNull()
    unmount()

    const file = render(<Harness messages={[withRefs('file', ['@file:notes.txt'], ''), assistantMessage()]} />)
    await waitFor(() => expect(file.container.querySelector('[data-slot="aui_directive-chip"]')).not.toBeNull())
    expect(file.container.querySelector('[data-appshot-id]')).toBeNull()
  })
})
