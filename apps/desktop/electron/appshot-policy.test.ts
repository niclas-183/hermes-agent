import { expect, it, vi } from 'vitest'

import { approveAppshot, changeOptions, readOptions } from './appshot-policy'

const target = { windowId: 456, pid: 7, ownerPid: 8, process: 'signal.exe', x: 0, y: 0, width: 900, height: 600 }
const fixture = { ...target, bounds: { x: 0, y: 0, width: 900, height: 600 } }

it('never silently enables links or upgrades an image-only existing install', () => {
  expect(readOptions().level).toBe('info')
  for (const saved of [{ enabled: true }, { includeText: false }, { level: 'other' }]) {
    expect(readOptions(saved).level).toBe('image')
  }
  expect(readOptions({ includeText: true }).level).toBe('info')
  expect(() => changeOptions(readOptions(), { level: 'all' })).toThrow()
  expect(() => changeOptions(readOptions(), { add: '../fake.exe' })).toThrow()
})

it.each(['image', 'info', 'full'] as const)(
  'gates %s on a single decision and the same foreground identity',
  async level => {
    const options = { ...readOptions(), level }
    const confirm = vi
      .fn()
      .mockResolvedValueOnce('cancel')
      .mockResolvedValueOnce('always')
      .mockResolvedValueOnce('once')
    const verify = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const approve = () => approveAppshot(fixture, options, confirm, verify)
    expect(await approve()).toBe('cancelled')
    expect(verify).not.toHaveBeenCalled()
    expect(await approve()).toBe('unavailable')
    expect(verify).toHaveBeenCalledWith(fixture)
    expect(await approve()).toBe('once')
    expect(confirm).toHaveBeenCalledTimes(3)
  }
)

it('fails closed without a resolved owner; exceptions are per executable, removable and resettable', async () => {
  const confirm = vi.fn().mockResolvedValue('cancel')
  const verify = vi.fn().mockResolvedValue(true)
  const defaults = readOptions()
  for (const process of [undefined, 'applicationframehost.exe']) {
    expect(await approveAppshot({ ...fixture, process }, defaults, confirm, verify)).toBe('unavailable')
  }
  const allow = changeOptions(defaults, { allow: 'signal.exe' })
  expect(await approveAppshot(fixture, allow, confirm, verify)).toBe('once')
  expect(confirm).not.toHaveBeenCalled()
  expect(await approveAppshot({ ...fixture, process: 'olk.exe' }, allow, confirm, verify)).toBe('cancelled')
  const reset = changeOptions(allow, { reset: true })
  expect(await approveAppshot(fixture, reset, confirm, verify)).toBe('cancelled')
  expect(changeOptions(allow, { remove: 'signal.exe' }).allowed).toEqual([])
  expect(changeOptions(reset, { add: 'PRIVATE.EXE' }).sensitive).toContain('private.exe')
})
