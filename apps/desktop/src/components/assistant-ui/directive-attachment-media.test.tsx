// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ComposerScopeProvider, MAIN_COMPOSER_SCOPE } from '@/app/chat/composer/scope'
import { $gatewayState, setConnection } from '@/store/session'

import { DirectiveContent } from './directive-content'

const desktopWindow = window as unknown as { hermesDesktop?: Window['hermesDesktop'] }
const PNG = 'data:image/png;base64,iVBORw0KGgo='

afterEach(() => {
  cleanup()
  setConnection(null)
  $gatewayState.set('idle')
  delete desktopWindow.hermesDesktop
})

function installBridge(readFileDataUrl: (path: string) => Promise<unknown>) {
  const openExternal = vi.fn().mockResolvedValue(undefined)

  desktopWindow.hermesDesktop = { openExternal, readFileDataUrl } as unknown as Window['hermesDesktop']

  return openExternal
}

// A sent attachment must be the thing itself, or at least open it. A video,
// audio clip or picker-chosen image arrives as `@file:`, and an unreadable
// `@image:` used to leave a placeholder pulsing forever: a reloaded turn showed
// a label you could not click, preview or copy.
describe('a sent attachment in the transcript', () => {
  it('renders local Windows drive URLs inline', async () => {
    const read = vi.fn(async () => PNG)
    installBridge(read)
    const { container } = render(<DirectiveContent text="@image:file://C:/work/chart.png" />)

    expect(read).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(PNG))
  })

  it('leaves network image refs as clickable chips without reading them', () => {
    const read = vi.fn()
    const open = installBridge(read)
    const { container } = render(<DirectiveContent text="@image:file://nas/share/chart.png" />)

    expect(read).not.toHaveBeenCalled()
    fireEvent.click(container.querySelector('[data-slot="aui_directive-chip"]')!)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('shows an image or video sent as a file ref as the media itself, not a chip', async () => {
    installBridge(async () => PNG)
    const { container } = render(
      <DirectiveContent text="@file:/home/u/Pictures/shot.png @file:/home/u/Videos/clip.mp4" />
    )

    await waitFor(() => expect(container.querySelector('[data-slot="aui_directive-image"] img')).not.toBeNull())
    await waitFor(() => expect(container.querySelector('video')?.getAttribute('src')).toBeTruthy())
    expect(container.querySelector('[data-slot="aui_directive-chip"]')).toBeNull()
  })

  it('opens a non-media file ref when clicked, and an unreadable image falls back to that open chip', async () => {
    const openExternal = installBridge(async () => ({ code: 'ENOENT', error: 'missing' }))
    const { container } = render(<DirectiveContent text="@file:/home/u/report.pdf @image:/home/u/gone.png" />)

    const chips = await waitFor(() => {
      const found = container.querySelectorAll<HTMLElement>('[role="button"][data-slot="aui_directive-chip"]')
      expect(found).toHaveLength(2)

      return found
    })

    expect(container.querySelector('.animate-pulse')).toBeNull()
    chips.forEach(chip => fireEvent.click(chip))
    expect(openExternal).toHaveBeenCalledTimes(2)
    expect(openExternal.mock.calls.map(([href]) => href)).toEqual([
      expect.stringContaining('report.pdf'),
      expect.stringContaining('gone.png')
    ])
  })

  it('keeps the chip of a picture that failed to load, and shows the picture once the gateway answers', async () => {
    let reachable = false
    const api = vi.fn(async () => {
      if (!reachable) {
        throw new Error('503: starting')
      }

      return { dataUrl: PNG }
    })
    desktopWindow.hermesDesktop = { api } as unknown as Window['hermesDesktop']
    setConnection({ connectionId: 'box-a', mode: 'remote', profile: 'default' } as never)
    const { container } = render(<DirectiveContent text="@image:/srv/chart.png" />)
    await waitFor(() => expect(container.querySelector('[data-slot="aui_directive-chip"]')).not.toBeNull())

    reachable = true
    await act(async () => $gatewayState.set('open'))
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(PNG))
    expect(container.querySelector('[data-slot="aui_directive-chip"]')).toBeNull()
  })

  it('reads a picture through the gateway that owns the chat, not the local window’s disk', async () => {
    const read = vi.fn(async () => PNG)
    const api = vi.fn(async () => ({ dataUrl: PNG }))
    desktopWindow.hermesDesktop = { api, readFileDataUrl: read } as unknown as Window['hermesDesktop']
    setConnection({ connectionId: 'local', mode: 'local', profile: 'default' } as never)
    const { container } = render(
      <ComposerScopeProvider value={{ ...MAIN_COMPOSER_SCOPE, connectionId: 'box-b', profile: 'ops' }}>
        <DirectiveContent text="@image:/srv/chart.png" />
      </ComposerScopeProvider>
    )

    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(PNG))
    expect(api).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ connectionId: 'box-b', profile: 'ops' }))
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps a gateway’s network picture through a reconnect, and never turns to this computer for it', async () => {
    const read = vi.fn(async () => PNG)
    desktopWindow.hermesDesktop = {
      api: vi.fn(async () => ({ dataUrl: PNG })),
      readFileDataUrl: read
    } as unknown as Window['hermesDesktop']
    setConnection({ connectionId: 'box-a', mode: 'remote', profile: 'default' } as never)
    const { container } = render(<DirectiveContent text="@image:file://nas/share/chart.png" />)
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(PNG))

    await act(async () => setConnection(null))
    expect(container.querySelector('img')?.getAttribute('src')).toBe(PNG)
    expect(read).not.toHaveBeenCalled()
  })

  it('reads this computer’s own picture as an automatic read, which main keeps off network shares', async () => {
    const read = vi.fn(async () => PNG)
    installBridge(read)
    setConnection({ connectionId: 'local', mode: 'local', profile: 'default' } as never)
    const { container } = render(<DirectiveContent text="@image:/home/u/shot.png" />)

    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(PNG))
    expect(read).toHaveBeenCalledExactlyOnceWith('/home/u/shot.png', 'automatic')
  })
})
