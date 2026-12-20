// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

// The appshot consent prompt loads the same renderer entry as every window but mounts only its
// card: it is an auxiliary window, so it never claims the main window's single-claim channels.

const startCloudNousSignIn = vi.hoisted(() => vi.fn(() => undefined))

vi.mock(import('@/store/onboarding'), async importOriginal => ({
  ...(await importOriginal()),
  startCloudNousSignIn
}))

window.history.replaceState(null, '', '/?win=appshot')

const { listenForCloudSignIn } = await import('@/lib/cloud-signin')
const { isAuxiliaryWindow, isMainWindow } = await import('@/store/windows')

afterEach(() => {
  delete (window as { hermesDesktop?: unknown }).hermesDesktop
})

it('the appshot consent window leaves a queued Nous sign-in to the main window', async () => {
  const takeCloudSignInRequest = vi.fn(async () => true)
  const onCloudSignInRequested = vi.fn(() => () => undefined)
  ;(window as { hermesDesktop?: unknown }).hermesDesktop = { onCloudSignInRequested, takeCloudSignInRequest }

  expect(isAuxiliaryWindow()).toBe(true)
  expect(isMainWindow()).toBe(false)
  const stop = listenForCloudSignIn(() => undefined)
  await Promise.resolve()
  expect(takeCloudSignInRequest).not.toHaveBeenCalled()
  expect(onCloudSignInRequested).not.toHaveBeenCalled()
  expect(startCloudNousSignIn).not.toHaveBeenCalled()
  stop()
})
