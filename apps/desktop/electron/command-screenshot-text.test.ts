import { type SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  extractWindowText,
  isPasswordManagerName,
  isSystemWindowName,
  isWindowNameDenied,
  isWindowTextDenied,
  minimalRead,
  pageBehindBar,
  parseWindowTextResult,
  readSiteUrl,
  resolveCommandScreenshotTextPath,
  toScreenshotTextResult,
  WINDOW_TEXT_DENIED_NAME_RULES,
  WINDOW_TEXT_DENIED_PROCESSES,
  windowTextSkipLog
} from './command-screenshot-text'

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  kill = vi.fn((_signal?: NodeJS.Signals) => true)
}

function helper(child = new FakeChild()) {
  const spawn = vi.fn((_command: string, _args: string[], _options: SpawnOptions) => child)

  return { child, spawn }
}

// The helper's real stdout: one line, pure ASCII.
const line = (value: object) =>
  `${JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\r\n`

// The helper's flat line, and what main parses it into.
const ok = {
  status: 'ok',
  process: 'notepad.exe',
  app: 'Notepad',
  title: 'notes.txt - Notepad',
  text: 'Grüße\n\ud83d\ude00 done',
  truncated: false,
  partial: false,
  source: 'text-pattern'
}

const notepad = { app: 'Notepad', process: 'notepad.exe', title: 'notes.txt - Notepad' }

const parsedOk = {
  status: 'ok',
  context: notepad,
  text: ok.text,
  truncated: false,
  partial: false,
  source: 'text-pattern'
} as const

afterEach(() => {
  vi.useRealTimers()
})

describe('parseWindowTextResult', () => {
  it('caps unique HTTP targets, removes queries and fragments and masks names and URLs before IPC; info strips all body content', () => {
    const links = [
      { name: 'TOKEN=supersecret123456789', url: 'https://example.test/a?token=opaque123#foo' },
      { name: 'again', url: 'https://example.test/a?token=opaque123#bar' },
      { name: 'no', url: 'file:///private' },
      ...Array.from({ length: 60 }, (_, i) => ({ name: 'Doc', url: `https://example.test/${i}` }))
    ]
    const read = parseWindowTextResult(line({ ...ok, links }))
    const result = toScreenshotTextResult(read, 'full')
    expect(result.ok && result.links).toHaveLength(32)
    // The name's token; the dropped query is cut, not counted.
    expect(result).toMatchObject({ redactions: 1 })
    expect(JSON.stringify(result)).not.toMatch(/opaque123|supersecret|private|again|#foo/)
    const info = toScreenshotTextResult(read, 'info')
    expect(info).toMatchObject({ text: '', redactions: 0 })
    expect(info).not.toHaveProperty('links')
  })
  it('hands over link targets with no path token, query or fragment, and readable paths as linked', () => {
    const reset = '9f86d081884c7d659a2feaa0c55ad015' + 'a3bf4f1b2b0b822cd15d6c15b0f00a08'
    const links = [
      { name: 'Reset password', url: `https://example.test/reset/${reset}` },
      { name: 'Join', url: 'https://chat.example.test/invite/Xk3pQ9vLmN2r' },
      { name: 'Continue', url: 'https://sso.example.test/cb?state=af0ifjsldkj&ticket=ST-1856339-aA5Y&t=9b1c&otp=493021' },
      { name: 'Signed in', url: 'https://app.example.test/cb#access_token=ya29.a0AfH6SMBx' },
      { name: 'Docs', url: 'https://example.test/docs/getting-started' },
      { name: 'Product', url: 'https://shop.example.test/en-US/products/42' }
    ]
    const result = toScreenshotTextResult(parseWindowTextResult(line({ ...ok, links })), 'full')

    expect(result).toMatchObject({
      links: [
        { name: 'Reset password', url: 'https://example.test/reset/«redacted:path-token»' },
        { name: 'Join', url: 'https://chat.example.test/invite/«redacted:path-token»' },
        { name: 'Continue', url: 'https://sso.example.test/cb' },
        { name: 'Signed in', url: 'https://app.example.test/cb' },
        { name: 'Docs', url: 'https://example.test/docs/getting-started' },
        { name: 'Product', url: 'https://shop.example.test/en-US/products/42' }
      ],
      // Path tokens only: hidden because they might be tokens, so not counted as secrets.
      redactions: 0
    })
    expect(JSON.stringify(result)).not.toMatch(/9f86d0|Xk3pQ9|af0ifj|ST-1856339|9b1c|493021|ya29/)
  })
  it('reads every helper shape', () => {
    expect(parseWindowTextResult(line(ok))).toEqual(parsedOk)
    expect(parseWindowTextResult(line({ ...ok, source: 'mixed', partial: true, truncated: true }))).toMatchObject({
      status: 'ok',
      partial: true,
      truncated: true,
      source: 'mixed'
    })
    // A helper that does not say why denied by process.
    expect(parseWindowTextResult(line({ status: 'denied', process: 'keepassxc.exe' }))).toEqual({
      status: 'denied',
      by: 'process',
      process: 'keepassxc.exe',
      app: 'keepassxc'
    })
    expect(
      parseWindowTextResult(line({ status: 'denied', by: 'name', process: 'chrome.exe', app: 'Google Chrome' }))
    ).toEqual({ status: 'denied', by: 'name', process: 'chrome.exe', app: 'Google Chrome' })
    // The process list wins, whatever the helper says.
    expect(parseWindowTextResult(line({ status: 'denied', by: 'name', process: 'keepassxc.exe' }))).toMatchObject({
      by: 'process'
    })

    for (const reason of ['no-window', 'elevated', 'frame-host', 'protected']) {
      expect(parseWindowTextResult(line({ status: 'unavailable', reason }))).toEqual({ status: 'unavailable', reason })
    }

    expect(
      parseWindowTextResult(
        line({ status: 'unavailable', reason: 'frame-host', process: 'ApplicationFrameHost.exe', title: 'Calculator' })
      )
    ).toEqual({
      status: 'unavailable',
      reason: 'frame-host',
      context: { app: 'applicationframehost', process: 'applicationframehost.exe', title: 'Calculator' }
    })
  })

  it('keeps a read with no text, even one cut off at the deadline, with its window context', () => {
    const helium = { process: 'helium.exe', app: 'Helium', title: 'YouTube - Helium', url: 'youtube.com/watch?v=abc' }

    expect(parseWindowTextResult(line({ ...ok, ...helium, text: '', partial: true, source: 'none' }))).toEqual({
      status: 'ok',
      context: helium,
      text: '',
      truncated: false,
      partial: true,
      source: 'none'
    })
    // Whitespace-only text is no text.
    expect(parseWindowTextResult(line({ ...ok, text: ' \n ' }))).toMatchObject({ status: 'ok', text: '' })
  })

  it('bounds the context: one-line title of at most 512 chars, a URL only when it is one', () => {
    const context = (fields: object) => {
      const result = parseWindowTextResult(line({ ...ok, ...fields }))

      return result.status === 'ok' ? result.context : null
    }

    expect(context({ title: `${'t'.repeat(511)}\ud83d\ude00tail` })!.title).toBe('t'.repeat(511))
    expect(context({ title: 'a\r\nURL: evil.example\tb' })!.title).toBe('a URL: evil.example b')
    expect(context({ app: 'Evil\nApp' })!.app).toBe('Evil App')
    expect(context({ title: 42 })!.title).toBe('')
    expect(context({ url: 'example.com/a?b' })!.url).toBe('example.com/a?b')
    expect(context({ url: `x${'y'.repeat(2047)}` })!.url).toHaveLength(2048)

    for (const url of ['', 'weather in berlin', 'a\nb', `x${'y'.repeat(2048)}`, 7]) {
      expect(context({ url })).not.toHaveProperty('url')
    }
  })

  it('drops bidi controls from the app name and title, and takes no URL that carries one', () => {
    const bidi = ['؜', '‎', '‏', '‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨', '⁩']
    const result = parseWindowTextResult(
      line({ ...ok, app: `Note‮pad`, process: 'notepad⁦.exe', title: `${bidi.join('')}invoice‮txt.exe` })
    )

    expect(result).toMatchObject({
      status: 'ok',
      context: { app: 'Notepad', process: 'notepad.exe', title: 'invoicetxt.exe' }
    })

    for (const mark of bidi) {
      const withMark = parseWindowTextResult(line({ ...ok, url: `example.com/${mark}moc.live` }))
      expect(withMark.status === 'ok' && withMark.context).not.toHaveProperty('url')
    }
  })

  it('treats anything malformed as unavailable', () => {
    for (const stdout of [
      '',
      'not json',
      '[]',
      'null',
      `${line(ok)}${line(ok)}`,
      line({ ...ok, process: '' }),
      line({ ...ok, process: 'x'.repeat(261) }),
      line({ ...ok, text: 42 }),
      line({ ...ok, truncated: 'no' }),
      line({ ...ok, source: 'ocr' }),
      line({ status: 'empty', process: 'calc.exe', app: 'Calculator' }),
      line({ status: 'unavailable', reason: 'because' }),
      line({ status: 'great', process: 'notepad.exe' })
    ]) {
      expect(parseWindowTextResult(stdout)).toEqual({ status: 'unavailable', reason: 'helper-error' })
    }
  })

  it('denies a password manager with no context even when a stale helper returned its text or title', () => {
    expect(
      parseWindowTextResult(line({ ...ok, process: 'KeePassXC.exe', app: 'KeePassXC', title: 'Bank login', text: 'hunter2' }))
    ).toEqual({
      status: 'denied',
      by: 'process',
      process: 'keepassxc.exe',
      app: 'KeePassXC'
    })
    expect(
      parseWindowTextResult(
        line({ status: 'unavailable', reason: 'elevated', process: 'bitwarden.exe', app: 'Bitwarden', title: 'Vault' })
      )
    ).toEqual({
      status: 'denied',
      by: 'process',
      process: 'bitwarden.exe',
      app: 'Bitwarden'
    })
  })

  it('denies a window by a denied name in its title, app name or URL host, keeping only its app name', () => {
    const chrome = { ...ok, process: 'chrome.exe', app: 'Google Chrome', text: 'Login: alice' }
    const deniedChrome = { status: 'denied', by: 'name', process: 'chrome.exe', app: 'Google Chrome' }

    expect(parseWindowTextResult(line({ ...chrome, title: 'Vaults | Bitwarden Web vault - Google Chrome' }))).toEqual(
      deniedChrome
    )
    expect(
      parseWindowTextResult(line({ ...chrome, title: 'Vault - Google Chrome', url: 'vault.bitwarden.com/#/vault' }))
    ).toEqual(deniedChrome)
    expect(
      parseWindowTextResult(line({ ...chrome, title: 'Home - Google Chrome', url: 'https://my.1password.com/home' }))
    ).toEqual(deniedChrome)
    expect(parseWindowTextResult(line({ ...ok, process: 'pp.exe', app: 'Proton Pass', title: 'Main' }))).toEqual({
      status: 'denied',
      by: 'name',
      process: 'pp.exe',
      app: 'Proton Pass'
    })
    // Only its picture may be taken (windowGuard): a page named like a Windows security window.
    expect(
      parseWindowTextResult(line({ ...chrome, title: 'Windows Security | Microsoft Learn', url: 'learn.microsoft.com' }))
    ).toEqual(deniedChrome)
    // A UWP window whose hosted app the helper could not resolve: its title is all there is to check.
    expect(
      parseWindowTextResult(
        line({
          status: 'unavailable',
          reason: 'frame-host',
          process: 'applicationframehost.exe',
          app: 'Application Frame Host',
          title: 'Windows-Sicherheit'
        })
      )
    ).toEqual({ status: 'denied', by: 'name', process: 'applicationframehost.exe', app: 'Application Frame Host' })

    // A denied name only in the URL's path or query, a word that merely contains one, or a word
    // denied only alone or in context, is no match.
    for (const fields of [
      { title: 'Search - GitHub', url: 'github.com/bitwarden/clients?q=keeper' },
      { title: 'Zookeeper Admin - Google Chrome', url: 'zookeeper.apache.org' },
      {
        title: 'Managing credentials – GitHub - Google Chrome',
        url: 'docs.github.com/en/organizations/managing-credentials'
      },
      { title: 'The Keeper (film) - Wikipedia - Google Chrome', url: 'en.wikipedia.org/wiki/The_Keeper' }
    ]) {
      expect(parseWindowTextResult(line({ ...chrome, ...fields })).status).toBe('ok')
    }
  })
})

// U+FFFC, what UI Automation puts in a text where the page has an icon or a picture.
const ICON = '\ufffc'

const iconText = (text: string) => {
  const read = parseWindowTextResult(line({ ...ok, text }))

  return read.status === 'ok' ? read.text : read
}

describe('icon placeholders in the window text', () => {
  it('drops all 17 of a streaming page, and only the lines they leave empty', () => {
    const page = [
      ICON, `${ICON} Home`, 'Series', ICON, ICON, `  ${ICON}  `, '', 'Continue watching', ICON, `Play${ICON}`,
      `${ICON}${ICON}${ICON}`, '   ', `More ${ICON} info`, ICON, ICON, '', '', `${ICON} My list ${ICON}`, ICON, ICON
    ].join('\n')

    expect(page.split(ICON)).toHaveLength(18)
    expect(iconText(page)).toBe(
      [' Home', 'Series', '', 'Continue watching', 'Play', '   ', 'More  info', '', '', ' My list '].join('\n')
    )
  })

  it('keeps every other line break as it is, and a text without a placeholder untouched', () => {
    expect(iconText(`a\r\n${ICON}\r\nb\r${ICON}\rc\n\n${ICON}`)).toBe('a\r\nb\rc\n')
    expect(iconText(`\n${ICON}\na`)).toBe('\na')
    expect(iconText('\n a \r\n\r\n b\t\n')).toBe('\n a \r\n\r\n b\t\n')
  })

  it('is no text when a window shows nothing but icons', () => {
    const read = parseWindowTextResult(line({ ...ok, text: `${ICON}\n ${ICON}\n\n${ICON}` }))

    expect(read).toMatchObject({ status: 'ok', text: '' })
    expect(windowTextSkipLog(read)).toBe('[screenshot] window text empty')
  })

  it('keeps the words beside an icon apart, with one space', () => {
    expect(iconText(`Home${ICON}Series`)).toBe('Home Series')
    expect(iconText(`a${ICON}${ICON}b${ICON}c${ICON} d ${ICON}e${ICON}`)).toBe('a b c d e')
  })

  // A copy or a reveal icon stands right beside a key: glued to the next word, the key is no longer seen.
  it.each([
    ['before an icon', `AKIA${'Q7X2'.repeat(4)}${ICON}Copy`, 'Q7X2'],
    ['behind an icon', `Token${ICON}ghp_${'a1B2'.repeat(9)}`, 'a1B2'],
    ['named behind an icon', `Show${ICON}api_key: Xk3pQ9vLmN2r`, 'Xk3pQ9']
  ])('masks a secret %s', (_where, text, secret) => {
    const result = toScreenshotTextResult(parseWindowTextResult(line({ ...ok, text })), 'full')

    expect(result).toMatchObject({ redactions: 1 })
    expect(JSON.stringify(result)).not.toContain(secret)
  })

  it('limits the text after they are gone, not before', async () => {
    const extract = async (text: string, truncated: boolean) => {
      const { child, spawn } = helper()
      const pending = extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn, maxChars: 100 })
      child.stdout.write(line({ ...ok, text, truncated }))
      child.emit('close', 0)

      return { asked: Number(spawn.mock.calls[0]![1][3]), read: await pending }
    }

    const icons = `${ICON}\n`.repeat(2)

    // Over the limit only with its icons: it fits, whole.
    const fits = await extract(`${icons}${'x'.repeat(100)}`, false)
    expect(fits.asked).toBeGreaterThanOrEqual(104)
    expect(fits.read).toMatchObject({ text: 'x'.repeat(100), truncated: false })

    // Over it without them too: cut at the limit, never inside a surrogate pair, and said so.
    expect((await extract(`${icons}${'x'.repeat(101)}`, false)).read).toMatchObject({ text: 'x'.repeat(100), truncated: true })
    expect((await extract(`${icons}${'x'.repeat(99)}\ud83d\ude00`, false)).read).toMatchObject({
      text: 'x'.repeat(99),
      truncated: true
    })

    // The helper stopped early: text is missing however much the icons took.
    expect((await extract(`${icons}${'x'.repeat(90)}`, true)).read).toMatchObject({ text: 'x'.repeat(90), truncated: true })
  })
})

describe('isWindowNameDenied', () => {
  // The same table the helpers are checked against in command-screenshot-text.test.cs and command-screenshot-gesture.test.cs.
  const samples = readFileSync(resolve(import.meta.dirname, 'native/denied-names.samples.tsv'), 'utf8')
    .split(/\r?\n/)
    .filter(row => row && !row.startsWith('#'))
    .map(row => row.split('\t') as [string, string])

  it.each(samples)('%s: %s', (verdict, value) => {
    // The stricter class wins, as in a window that is no browser's.
    expect(isSystemWindowName(value) ? 'system' : isPasswordManagerName(value) ? 'password' : 'allow').toBe(verdict)
    expect(isWindowNameDenied(value)).toBe(verdict !== 'allow')
  })

  it('denies nothing for an empty or separator-only value', () => {
    for (const value of ['', ' - ', '\ud83d']) {
      expect(isWindowNameDenied(value)).toBe(false)
    }
  })
})

describe('isWindowTextDenied', () => {
  it('matches password managers and credential prompts case-insensitively', () => {
    for (const process of [
      '1Password.exe',
      'Bitwarden.exe',
      'KeePass.exe',
      'keepassxc.exe',
      'NordPass.exe',
      'stpass.exe',
      'SecHealthUI.exe',
      'CONSENT.EXE',
      'LogonUI.exe'
    ]) {
      expect(isWindowTextDenied(process)).toBe(true)
    }

    for (const process of ['notepad.exe', 'keepass', 'chrome.exe']) {
      expect(isWindowTextDenied(process)).toBe(false)
    }
  })
})

describe('extractWindowText', () => {
  it('passes the deny list and its own budget to the helper and resolves its line', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 0x1a2b, helperPath: 'C:\\Hermes\\text.exe', spawn })
    child.stdout.write(line(ok).slice(0, 10))
    child.stdout.write(line(ok).slice(10))
    child.emit('close', 0)

    await expect(pending).resolves.toEqual(parsedOk)
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      'C:\\Hermes\\text.exe',
      [
        '--dump-text',
        '6699',
        '--max-chars',
        // The 200,000 it returns, and room for the icon placeholders it drops first.
        '210000',
        '--timeout-ms',
        '1500',
        '--deny',
        WINDOW_TEXT_DENIED_PROCESSES.join(','),
        '--deny-names',
        WINDOW_TEXT_DENIED_NAME_RULES.join(',')
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true }
    )
    // No name holds the separator, so the helper gets each one whole.
    expect(spawn.mock.calls[0]![1].at(-1)!.split(',')).toEqual(WINDOW_TEXT_DENIED_NAME_RULES)
    const deny = spawn.mock.calls[0]![1].at(-3)!.split(',')
    expect(deny).toEqual(
      expect.arrayContaining([
        '1password.exe',
        'bitwarden.exe',
        'keepass.exe',
        'keepassxc.exe',
        'credentialuibroker.exe'
      ])
    )
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('kills a helper still running at the deadline and resolves unavailable', async () => {
    vi.useFakeTimers()
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn, timeoutMs: 2000 })
    child.stdout.write('{"status":"ok"')
    await vi.advanceTimersByTimeAsync(1999)
    expect(child.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'timeout' })
    expect(child.kill).toHaveBeenCalledOnce()
    // A late line after the kill changes nothing.
    child.stdout.write(line(ok))
    child.emit('close', null)
    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'timeout' })
  })

  it('kills a helper whose output outgrows the bound', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn, maxChars: 10 })
    child.stdout.write('x'.repeat(10 * 6 + 64 * 1024 + 1))

    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'helper-error' })
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('passes truncation on as a flag; the attachment formatter adds the visible marker', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn })
    child.stdout.write(line({ ...ok, text: 'first part', truncated: true }))
    child.emit('close', 0)

    await expect(pending).resolves.toMatchObject({ status: 'ok', text: 'first part', truncated: true })
  })

  it('resolves unavailable when the helper cannot start, by throw or by error event', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'missing.exe', spawn })
    child.emit('error', Object.assign(new Error('spawn missing.exe ENOENT'), { code: 'ENOENT' }))
    child.emit('close', -2)
    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'helper-error' })

    const throwing = vi.fn(() => {
      throw new Error('EACCES')
    })
    await expect(extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn: throwing })).resolves.toEqual({
      status: 'unavailable',
      reason: 'helper-error'
    })
  })

  it('treats a bad-argument exit (no line) as unavailable', async () => {
    const { child, spawn } = helper()
    const pending = extractWindowText({ windowId: 1, helperPath: 'text.exe', spawn })
    child.emit('close', 2)
    await expect(pending).resolves.toEqual({ status: 'unavailable', reason: 'helper-error' })
  })
})

describe('readSiteUrl', () => {
  const target = { windowId: 0x1a2b, width: 800, height: 600, pid: 7, ownerPid: 7, process: 'chrome.exe' }

  it('asks the helper for the address bar only, after the same identity and deny checks', async () => {
    const { child, spawn } = helper()
    const pending = readSiteUrl({ target, helperPath: 'C:\\Hermes\\text.exe', spawn })
    child.stdout.write(line({ status: 'site', url: 'web.whatsapp.com/' }))
    child.emit('close', 0)

    await expect(pending).resolves.toBe('web.whatsapp.com/')
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      'C:\\Hermes\\text.exe',
      [
        '--dump-text',
        '6699',
        '--level',
        'site',
        '--identity',
        '7,7,chrome.exe',
        '--timeout-ms',
        '1000',
        '--deny',
        WINDOW_TEXT_DENIED_PROCESSES.join(','),
        '--deny-names',
        WINDOW_TEXT_DENIED_NAME_RULES.join(',')
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true }
    )
  })

  it.each([
    ['no address bar', line({ status: 'site' })],
    ['an empty address', line({ status: 'site', url: '' })],
    ['a denied window', line({ status: 'denied', by: 'name', process: 'chrome.exe', app: 'Google Chrome' })],
    ['an unavailable window', line({ status: 'unavailable', reason: 'elevated' })],
    ['a window whose app blocks screenshots', line({ status: 'unavailable', reason: 'protected' })],
    ['a text read instead', line(ok)],
    ['a typed search', line({ status: 'site', url: 'what is web.whatsapp.com' })],
    ['malformed output', '{"status":"site","url":'],
    ['no output', '']
  ])('finds no URL for %s', async (_name, output) => {
    const { child, spawn } = helper()
    const pending = readSiteUrl({ target, helperPath: 'text.exe', spawn })
    child.stdout.write(output)
    child.emit('close', 0)

    await expect(pending).resolves.toBeNull()
  })

  it('finds no URL when the helper cannot start, errors or is killed at its short deadline', async () => {
    const throwing = vi.fn(() => {
      throw new Error('EACCES')
    })
    await expect(readSiteUrl({ target, helperPath: 'text.exe', spawn: throwing })).resolves.toBeNull()

    const broken = helper()
    const failed = readSiteUrl({ target, helperPath: 'text.exe', spawn: broken.spawn })
    broken.child.emit('error', new Error('ENOENT'))
    await expect(failed).resolves.toBeNull()

    vi.useFakeTimers()
    const { child, spawn } = helper()
    const pending = readSiteUrl({ target, helperPath: 'text.exe', spawn })
    await vi.advanceTimersByTimeAsync(1500)

    await expect(pending).resolves.toBeNull()
    expect(child.kill).toHaveBeenCalledOnce()
    child.stdout.write(line({ status: 'site', url: 'web.whatsapp.com/' }))
    child.emit('close', null)
    await expect(pending).resolves.toBeNull()
  })
})

describe('the page address behind a shortened bar', () => {
  const helium = { ...ok, process: 'helium.exe', app: 'Helium', title: 'Page - Helium' }
  const HEX = '9f86d081884c7d659a2feaa0c55ad015'
  const VIDEO = 'dQw4w9WgXcQ'

  const read = (url: string | undefined, page: unknown) => parseWindowTextResult(line({ ...helium, ...(url === undefined ? {} : { url }), page }))

  /** The `URL:` the renderer gets for a bar and a page. */
  const sent = (url: string | undefined, page: unknown) => {
    const result = toScreenshotTextResult(read(url, page), 'full')

    return result.ok ? result.context.url : result
  }

  it('completes a bar that shows only the host, as a link target may be seen', () => {
    for (const [bar, page, url] of [
      ['youtube.com', `https://www.youtube.com/watch?v=${VIDEO}&list=PLprivate&t=42s&si=abc#x`, `https://www.youtube.com/watch?v=${VIDEO}`],
      ['example.com', 'https://example.com/docs/getting-started', 'https://example.com/docs/getting-started'],
      ['example.com/', `https://example.com/reset/${HEX}?code=abc123`, 'https://example.com/reset/«redacted:path-token»'],
      ['example.com', 'https://example.com/cb?code=abc123&state=xyz#access_token=ya29', 'https://example.com/cb'],
      // `www.` on either side, a trailing dot, the scheme the bar shows or leaves out, a default port.
      ['www.example.com', 'https://example.com/a', 'https://example.com/a'],
      ['example.com', 'https://www.example.com./a', 'https://www.example.com./a'],
      ['https://example.com', 'https://example.com/a', 'https://example.com/a'],
      ['http://example.com/', 'http://example.com/a', 'http://example.com/a'],
      ['example.com', 'http://example.com/a', 'http://example.com/a'],
      ['example.com:80', 'http://example.com/a', 'http://example.com/a'],
      ['localhost:5173', 'http://localhost:5173/a', 'http://localhost:5173/a'],
      // The bar shows an international name readable, the page has it encoded.
      ['müller.de', 'https://xn--mller-kva.de/a', 'https://xn--mller-kva.de/a']
    ]) {
      expect(sent(bar, page), `${bar} ${page}`).toBe(url)
    }
  })

  it.each([
    ['no page', undefined],
    ['another host', 'https://evil.example/a'],
    ['a lookalike host', 'https://example.com.evil.example/a'],
    ['a subdomain', 'https://login.example.com/a'],
    ['a homograph', 'https://xn--xample-2of.com/a'],
    ['userinfo', 'https://user@example.com/a'],
    ['a password', 'https://user:pw@example.com/a'],
    ['the host as userinfo', 'https://example.com@evil.example/a'],
    ['a port', 'https://example.com:8443/a'],
    ['no scheme', 'example.com/a'],
    ['a script', 'javascript:alert(1)//example.com'],
    ['a blob', 'blob:https://example.com/9115d58c'],
    ['an extension', 'chrome-extension://example.com/page.html'],
    ['a page source', 'view-source:https://example.com/a'],
    ['a local file', 'file://example.com/a'],
    ['an over-long address', `https://example.com/${'a'.repeat(2048)}`],
    ['white space', 'https://example.com/a b'],
    ['a line break', 'https://example.com/a\nURL: evil.example'],
    ['a bidi control', 'https://example.com/\u202emoc.live'],
    ['no string', 7]
  ])('keeps what the bar shows for %s', (_case, page) => {
    expect(sent('example.com', page)).toBe('example.com')
  })

  it.each([
    // As shown: the person saw it, and the link rule would lose the query.
    ['a path', 'example.com/a'],
    ['a query', 'https://example.com/search?q=hermes'],
    ['a query alone', 'example.com?q=hermes'],
    ['two slashes', 'example.com//'],
    ['another scheme', 'http://example.com'],
    ['another port', 'example.com:8080'],
    ['userinfo', 'user@example.com'],
    ['a backslash', 'example.com\\'],
    ['no web page', 'chrome://settings']
  ])('keeps a bar that shows %s', (_case, bar) => {
    expect(sent(bar, 'https://example.com/a?b=c')).toBe(bar)
  })

  it.each([
    ['github.com', 'https://github.com/'],
    ['example.com', 'https://www.example.com/'],
    ['münchen.de', 'https://www.xn--mnchen-3ya.de/'],
    ['example.com', 'https://example.com/?q=x'],
    ['example.com', 'https://example.com/#x']
  ])('keeps %s as shown for a home page: %s', (bar, page) => {
    expect(sent(bar, page)).toBe(bar)
  })

  // The checks and the URL line read one address: a browser opens all of these as `https://<host>/…`.
  it.each(['https:\\\\discord.com\\channels\\1', 'https:/discord.com/channels/1', 'https:discord.com/channels/1'])('reads %s as the address it is', page => {
    expect(read('discord.com', page)).toMatchObject({ page: 'https://discord.com/channels/1' })
    expect(sent('discord.com', page)).toBe('https://discord.com/channels/1')
    expect(read('example.com', page.replace('discord.com', 'vault.bitwarden.com'))).toMatchObject({ status: 'denied', by: 'name' })
  })

  it('denies a password manager by a page address without a scheme too', () => {
    expect(read('example.com', 'vault.bitwarden.com/x').status).toBe('denied')
  })

  it('adds no address the bar does not have, and none of a fragment', () => {
    expect(sent(undefined, 'https://example.com/a')).toBeUndefined()
    expect(sent('example.com#top', 'https://example.com/a')).toBe('example.com')
  })

  it('stays in main: not in the context, the result or the log', () => {
    const page = `https://example.com/reset/${HEX}?code=abc123`

    for (const [status, bar] of [[{}, 'example.com'], [{}, 'other.example'], [{ status: 'unavailable', reason: 'elevated' }, 'example.com']] as const) {
      const parsed = parseWindowTextResult(line({ ...helium, ...status, text: '', url: bar, page }))
      expect(parsed).toMatchObject({ page, context: { url: bar } })
      expect((parsed as { context: object }).context).not.toHaveProperty('page')
      expect(windowTextSkipLog(parsed)).not.toMatch(/example/)

      for (const level of [undefined, 'info', 'full'] as const) {
        const result = toScreenshotTextResult(parsed, level)
        expect(JSON.stringify(result)).not.toMatch(/9f86d0|abc123|"page"/)
        expect(result).toMatchObject({ context: { url: bar === 'example.com' ? 'https://example.com/reset/«redacted:path-token»' : bar }, redactions: 0 })
      }
    }
  })

  it.each([
    ['the same host', 'vault.bitwarden.com', 'https://vault.bitwarden.com/#/vault'],
    ['another host than the bar', 'example.com', 'https://vault.bitwarden.com/#/vault'],
    ['a bar with a path', 'example.com/a', 'https://my.1password.com/home'],
    ['no bar', undefined, 'https://my.1password.com/home']
  ])('denies a password manager by the page: %s', (_case, bar, page) => {
    const denied = read(bar, page)
    expect(denied).toEqual({ status: 'denied', by: 'name', process: 'helium.exe', app: 'Helium' })
    expect(toScreenshotTextResult(denied, 'full')).toEqual({ ok: false, reason: 'denied-name' })
    expect(parseWindowTextResult(line({ ...helium, status: 'unavailable', reason: 'elevated', page }))).toEqual(denied)
  })

  it('takes a denied name in the page path for no match, as in the bar', () => {
    expect(read('github.com', 'https://github.com/bitwarden/clients?q=keeper').status).toBe('ok')
  })

  it('tells the page from the bar without any window', () => {
    expect(pageBehindBar('example.com', 'https://example.com/a?b')?.href).toBe('https://example.com/a?b')
    expect(pageBehindBar('example.com', undefined)).toBeNull()
    expect(pageBehindBar('', 'https://example.com/')).toBeNull()
  })
})

describe('renderer result and log', () => {
  it('hands over a known window with its context, even with no text, and nothing for a denied app', () => {
    expect(toScreenshotTextResult({ ...parsedOk, source: 'tree' })).toEqual({
      ok: true,
      context: notepad,
      text: ok.text,
      truncated: false,
      redactions: 0
    })
    // Incomplete text says so; with none at all the notice does.
    expect(toScreenshotTextResult({ ...parsedOk, partial: true })).toMatchObject({ text: ok.text, partial: true })
    expect(toScreenshotTextResult({ ...parsedOk, text: '', partial: true, source: 'none' })).toEqual({
      ok: true,
      context: notepad,
      text: '',
      truncated: false,
      redactions: 0
    })
    expect(toScreenshotTextResult({ status: 'unavailable', reason: 'elevated', context: notepad })).toEqual({
      ok: true,
      context: notepad,
      text: '',
      truncated: false,
      redactions: 0
    })
    const keepass = { status: 'denied', by: 'process', process: 'keepassxc.exe', app: 'KeePassXC' } as const
    expect(toScreenshotTextResult(keepass)).toEqual({
      ok: false,
      reason: 'denied',
      app: 'KeePassXC'
    })

    for (const reason of ['timeout', 'elevated', 'frame-host', 'no-window', 'protected', 'helper-error'] as const) {
      expect(toScreenshotTextResult({ status: 'unavailable', reason })).toEqual({ ok: false, reason: 'unavailable' })
    }
  })

  it('hands over a minimal read as the app name alone, at no level with a notice, and nothing for the picture alone', () => {
    const read = minimalRead({ windowId: 1, width: 1, height: 1, process: 'keepassxc.exe', app: 'KeePassXC\u202e' })
    for (const level of ['info', 'full'] as const) {
      expect(toScreenshotTextResult(read, level)).toEqual({
        ok: true,
        context: { app: 'KeePassXC', process: 'keepassxc.exe', title: '' },
        text: '',
        truncated: false,
        redactions: 0,
        infoOnly: true
      })
    }
    expect(toScreenshotTextResult(read, 'image')).toEqual({ ok: false, reason: 'disabled' })
  })

  it('hands a window denied by its title over as a name match, never with the title or the app to blame', () => {
    const title = 'Bank login – 1Password'
    const result = toScreenshotTextResult(
      parseWindowTextResult(
        line({
          status: 'unavailable',
          reason: 'frame-host',
          process: 'applicationframehost.exe',
          app: 'Application Frame Host',
          title
        })
      )
    )

    expect(result).toEqual({ ok: false, reason: 'denied-name' })
    expect(JSON.stringify(result)).not.toContain('Bank login')

    const chrome = { ...ok, process: 'chrome.exe', app: 'Google Chrome', text: 'Login: alice' }
    for (const fields of [
      { title: 'Vaults | Bitwarden Web vault - Google Chrome' },
      { title: 'Home - Google Chrome', url: 'keepersecurity.com/vault/' }
    ]) {
      const page = toScreenshotTextResult(parseWindowTextResult(line({ ...chrome, ...fields })), 'full')
      expect(page).toEqual({ ok: false, reason: 'denied-name' })
    }
  })

  it('redacts the title, URL and text before handing them over, and counts every value', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9' + '.eyJzdWIiOiIxMjM0NTY3ODkwIn0' + '.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
    const context = {
      ...notepad,
      title: 'Password: hunter2 - Notepad',
      url: 'https://deploy:Hunter22@ci.example.com/run?sig=abc#access_token=xyz'
    }

    expect(toScreenshotTextResult({ ...parsedOk, context, text: `Authorization: Bearer ${jwt}` })).toEqual({
      ok: true,
      context: {
        ...notepad,
        title: 'Password: «redacted:password» - Notepad',
        // The fragment goes too: an implicit OAuth flow leaves its token there.
        url: 'https://deploy:«redacted:url-password»@ci.example.com/run?sig=«redacted:query:sig»'
      },
      text: 'Authorization: Bearer «redacted:jwt»',
      truncated: false,
      redactions: 4
    })
    expect(toScreenshotTextResult({ status: 'unavailable', reason: 'elevated', context })).toMatchObject({
      context: { title: 'Password: «redacted:password» - Notepad' },
      redactions: 3
    })
  })

  it('keeps no URL that was only a fragment', () => {
    expect(toScreenshotTextResult({ ...parsedOk, context: { ...notepad, url: '#top' } })).toEqual({
      ok: true,
      context: notepad,
      text: ok.text,
      truncated: false,
      redactions: 0
    })
  })

  it('logs every read without text, never the text, title or URL', () => {
    const browser = { ...notepad, url: 'example.com/secret' }

    expect(windowTextSkipLog({ ...parsedOk, context: browser })).toBeNull()
    expect(windowTextSkipLog({ status: 'denied', by: 'process', process: 'keepassxc.exe', app: 'KeePassXC' })).toBe(
      '[screenshot] window text skipped: privacy list (process)'
    )
    // Which list matched, never the title, app or URL that matched it.
    expect(windowTextSkipLog({ status: 'denied', by: 'name', process: 'chrome.exe', app: 'Google Chrome' })).toBe(
      '[screenshot] window text skipped: privacy list (name)'
    )
    expect(
      windowTextSkipLog({ status: 'unavailable', reason: 'elevated', context: { ...notepad, process: 'regedit.exe' } })
    ).toContain('elevated')

    const empty = windowTextSkipLog({ ...parsedOk, context: browser, text: '', partial: true, source: 'none' })!
    expect(empty).not.toContain('notepad.exe')
    expect(empty).toContain('partial')
    expect(empty).not.toContain(notepad.title)
    expect(empty).not.toContain(browser.url)
  })

  it('runs the unpacked helper, never one inside the ASAR', () => {
    expect(resolveCommandScreenshotTextPath('C:\\Program Files\\Hermes\\resources\\app.asar', 'win32')).toBe(
      'C:\\Program Files\\Hermes\\resources\\app.asar.unpacked\\dist\\native\\command-screenshot-text.exe'
    )
  })
})
