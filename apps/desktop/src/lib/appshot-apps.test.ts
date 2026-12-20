import { describe, expect, it } from 'vitest'

import { appshotAppName, parseAppshotExe } from './appshot-apps'

describe('appshotAppName', () => {
  it.each([
    ['signal.exe', 'Signal'],
    ['MS-Teams.exe', 'Microsoft Teams'],
    ['teams.exe', 'Microsoft Teams (classic)'],
    ['olk.exe', 'Outlook (new)'],
    ['windowscommunicationsapps.exe', 'Windows Mail'],
    ['notepad.exe', 'notepad'],
    ['My Tool.EXE', 'My Tool']
  ])('names %s as %s', (exe, name) => {
    expect(appshotAppName(exe)).toBe(name)
  })
})

describe('parseAppshotExe', () => {
  it.each([
    ['example.exe', 'example.exe'],
    ['  Signal-Beta.EXE ', 'signal-beta.exe'],
    ['My Tool.exe', 'my tool.exe']
  ])('accepts %j as %j', (input, name) => {
    expect(parseAppshotExe(input)).toBe(name)
  })

  it.each(['', 'example', 'example.exe.txt', ' .exe', '../evil.exe', 'C:\\apps\\tool.exe', `${'a'.repeat(260)}.exe`])(
    'rejects %j',
    input => {
      expect(parseAppshotExe(input)).toBeNull()
    }
  )
})
