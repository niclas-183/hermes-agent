import { execFile } from 'node:child_process'

import type { AppshotDecision, AppshotOptions, ScreenshotWindow } from './command-screenshot-types'

const DEFAULTS = [
  'signal.exe',
  'whatsapp.exe',
  'whatsapp.root.exe',
  'telegram.exe',
  'threema.exe',
  'threema-desktop.exe',
  'ms-teams.exe',
  'teams.exe',
  'slack.exe',
  'discord.exe',
  'messenger.exe',
  'element.exe',
  'outlook.exe',
  'olk.exe',
  'thunderbird.exe',
  'hxoutlook.exe',
  'windowscommunicationsapps.exe'
]
const executable = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w.-][\w .-]{0,255}\.exe$/i.test(value)

function names(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) && value.length <= 128 && value.every(executable)
    ? [...new Set(value.map(name => name.toLowerCase()))]
    : [...fallback]
}

/** Only a fresh install defaults to info. Old text consent did not cover link targets. */
export function readOptions(saved?: Record<string, unknown>): AppshotOptions {
  const { level, destination, after, sensitive, allowed, includeText } = saved ?? {}
  const list = names(sensitive, DEFAULTS)
  const legacy = !saved || (level === undefined && includeText === true) ? 'info' : 'image'

  return {
    level: level === 'info' || level === 'full' ? level : legacy,
    after: after === 'background' ? after : 'forward',
    destination: destination === 'current' || destination === 'new' ? destination : 'auto',
    sensitive: list,
    allowed: names(allowed, []).filter(name => list.includes(name))
  }
}

export function changeOptions(options: AppshotOptions, change: unknown): AppshotOptions {
  const entries = change && typeof change === 'object' ? Object.entries(change) : []
  if (entries.length !== 1) {throw new Error('Expected one Appshot setting')}
  const [key, value] = entries[0]!
  const { sensitive, allowed } = options
  if (key === 'level' && ['image', 'info', 'full'].includes(value)) {return { ...options, level: value }}
  if (key === 'after' && ['background', 'forward'].includes(value)) {return { ...options, after: value }}
  if (key === 'destination' && ['current', 'auto', 'new'].includes(value)) {return { ...options, destination: value }}
  if (key === 'reset' && value === true) {return { ...options, sensitive: [...DEFAULTS], allowed: [] }}
  if (!executable(value)) {throw new Error('Expected an executable name')}
  const name = value.toLowerCase()
  if (key === 'add' && sensitive.length < 128) {return { ...options, sensitive: [...new Set([...sensitive, name])] }}
  if (!sensitive.includes(name)) {throw new Error('Not a sensitive app')}
  if (key === 'allow') {return { ...options, allowed: [...new Set([...allowed, name])] }}
  if (key !== 'ask' && key !== 'remove') {throw new Error('Invalid Appshot setting')}
  return {
    ...options,
    sensitive: key === 'remove' ? sensitive.filter(item => item !== name) : sensitive,
    allowed: allowed.filter(item => item !== name)
  }
}

export function verifyForeground(helper: string, target: ScreenshotWindow): Promise<boolean> {
  const args = ['--verify', String(target.windowId), String(target.pid), String(target.ownerPid), target.process!]
  return new Promise(resolve => {
    execFile(helper, args, { timeout: 1250, windowsHide: true, shell: false }, error => resolve(!error))
  })
}

export async function approveAppshot(
  target: ScreenshotWindow,
  options: AppshotOptions,
  confirm: () => Promise<AppshotDecision>,
  verify: (target: ScreenshotWindow) => Promise<boolean>
): Promise<'once' | 'always' | 'cancelled' | 'unavailable'> {
  const name = target.process
  if (!target.pid || !target.ownerPid || !name || !target.bounds || name === 'applicationframehost.exe')
    {return 'unavailable'}
  const ask = options.sensitive.includes(name) && !options.allowed.includes(name)
  const choice = ask ? await confirm() : 'once'
  if (choice !== 'once' && choice !== 'always') {return 'cancelled'}
  return (await verify(target)) ? choice : 'unavailable'
}
