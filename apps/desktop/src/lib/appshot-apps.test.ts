import { describe, expect, it } from 'vitest'

import { readOptions } from '../../electron/appshot-policy'
import { PASSWORD_MANAGER_PROCESSES } from '../../electron/command-screenshot-text'

import { appshotAppName, appshotHoldsMessages, appshotSiteProduct, isAppshotPasswordManager, isAppshotSite, parseAppshotEntry } from './appshot-apps'

describe('appshotAppName', () => {
  it.each([
    ['signal.exe', 'Signal'],
    ['MS-Teams.exe', 'Microsoft Teams'],
    ['teams.exe', 'Microsoft Teams (classic)'],
    ['olk.exe', 'Outlook (new)'],
    ['windowscommunicationsapps.exe', 'Windows Mail'],
    ['keepassxc.exe', 'KeePassXC'],
    ['notepad.exe', 'notepad'],
    ['My Tool.EXE', 'My Tool'],
    ['web.whatsapp.com', 'web.whatsapp.com'],
    ['Google Chrome', 'Google Chrome'],
    ['discord.com/channels', 'discord.com/channels']
  ])('names %s as %s', (entry, name) => {
    expect(appshotAppName(entry)).toBe(name)
  })

  it('knows the product behind every password manager main can always allow', () => {
    for (const exe of PASSWORD_MANAGER_PROCESSES) {
      expect(appshotAppName(exe), exe).not.toBe(exe.replace('.exe', ''))
      expect(isAppshotPasswordManager(exe), exe).toBe(true)
    }

    for (const other of ['signal.exe', 'mytool.exe', 'vault.bitwarden.com']) {
      expect(isAppshotPasswordManager(other)).toBe(false)
    }
  })

  it('tells a site from an app and names the product of a default site only', () => {
    expect(isAppshotSite('web.whatsapp.com')).toBe(true)
    expect(isAppshotSite('whatsapp.exe')).toBe(false)
    expect(appshotSiteProduct('web.whatsapp.com')).toBe('WhatsApp Web')
    expect(appshotSiteProduct('proton.me/mail')).toBe('Proton Mail')
    expect(appshotSiteProduct('mail.example.com')).toBeUndefined()
  })
})

describe('appshotHoldsMessages', () => {
  it('is true for every messenger and mail entry main ships', () => {
    const shipped = readOptions().sensitive

    expect(shipped.length).toBeGreaterThan(0)
    expect(shipped.filter(entry => !appshotHoldsMessages(entry))).toEqual([])
  })

  it.each(['notes.exe', 'mail.example.com', 'keepassxc.exe'])('is false for %s', entry => {
    expect(appshotHoldsMessages(entry)).toBe(false)
  })
})

describe('parseAppshotEntry', () => {
  it.each([
    ['example.exe', 'example.exe'],
    ['  Signal-Beta.EXE ', 'signal-beta.exe'],
    ['My Tool.exe', 'my tool.exe'],
    ['mail.example.com', 'mail.example.com'],
    [' Mail.Example.com/ ', 'mail.example.com'],
    ['https://chat.example.org/', 'chat.example.org'],
    ['example.com/inbox', 'example.com/inbox'],
    ['http://example.com/inbox/', 'example.com/inbox'],
    // Not a program file, but host-shaped: main stores it as a site, as it would any host.
    ['example.exe.txt', 'example.exe.txt']
  ])('accepts %j as %j', (input, entry) => {
    expect(parseAppshotEntry(input)).toBe(entry)
  })

  it.each([
    '',
    'example',
    ' .exe',
    '../evil.exe',
    'C:\\apps\\tool.exe',
    `${'a'.repeat(260)}.exe`,
    'example.com/a/b',
    'example.com?x=1',
    'ftp://example.com',
    '192.168.0.1',
    'mail example.com',
    '-bad.example.com'
  ])('rejects %j', input => {
    expect(parseAppshotEntry(input)).toBeNull()
  })
})
