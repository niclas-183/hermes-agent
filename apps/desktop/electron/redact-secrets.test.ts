import { describe, expect, it } from 'vitest'

import { countRedactionSentinels, redactLinkTarget, redactSecrets, redactUrl } from './redact-secrets'

// Token-shaped literals are built by concatenation, as the Python tests do: a whole one trips push protection.
const GITHUB = 'ghp_' + 'abcdef1234567890ABCDEF1234567890abcdef'
const OPENAI = 'sk-proj-' + 'abc123def456ghi789jkl012'
const ANTHROPIC = 'sk-ant-api03-' + 'Zq8vN3pL6xR2tY9wB4mK7sD1fG5hJ0cX'
const AWS = 'AKIA' + 'IOSFODNN7EXAMPLE'
const AWS_TEMP = 'ASIA' + 'ZXCVBNM1234567QW'
const SLACK = 'xoxb-' + '0'.repeat(12) + '-' + 'a'.repeat(14)
const GOOGLE = 'AIza' + 'SyD-abcdefghijklmnopqrstuvwxyz12345'
const GOOGLE_OAUTH = 'GOCSPX-' + 'Ab1Cd2Ef3Gh4Ij5Kl6'
const STRIPE = 'sk_live_' + '4eC39HqLyjWDarjtT1zdp7dc'
const STRIPE_RESTRICTED = 'rk_test_' + '51H8x2pQ9vLmN3kR7tY'
const HUGGINGFACE = 'hf_' + 'AbCdEfGhIjKlMnOpQrStUvWxYz123456'
const GITLAB = 'glpat-' + 'A1b2C3d4E5f6G7h8I9j0'
const NPM = 'npm_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'
const DISCORD = 'MTIzNDU2Nzg5MDEyMzQ1Njc4' + '.GxAbCd.' + '7Zq1rJ8mN0pQ2sT4uV6wX8yA0bC2dE4f'
const TELEGRAM = 'bot123456789:' + 'ABCDEfghij-KLMNopqrst_UVWXyz12345'
const JWT = 'eyJhbGciOiJIUzI1NiJ9' + '.eyJzdWIiOiIxMjM0NTY3ODkwIn0' + '.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
const PEM_BODY = 'MIIEowIBAAKCAQEA1x9' + 'Zq8vN3pL6xR2tY9wB4m\nK7sD1fG5hJ0cXa2b3c4d5e6f7'
const PEM = `-----BEGIN RSA PRIVATE KEY-----\n${PEM_BODY}\n-----END RSA PRIVATE KEY-----`
const AGE = 'AGE-SECRET-KEY-1' + 'QQPZ8X2RF3K7M9N4V6T5W0Y8H2J3L4C6'

const s = (label: string) => `«redacted:${label}»`

/** Input → exact output and count. */
const POSITIVE: ReadonlyArray<readonly [input: string, output: string, count: number]> = [
  [`token ${GITHUB} here`, `token ${s('github-token')} here`, 1],
  [OPENAI, s('api-key'), 1],
  [ANTHROPIC, s('anthropic-key'), 1],
  [`${AWS} / ${AWS_TEMP}`, `${s('aws-key')} / ${s('aws-key')}`, 2],
  [SLACK, s('slack-token'), 1],
  [`${GOOGLE} ${GOOGLE_OAUTH}`, `${s('google-key')} ${s('google-oauth')}`, 2],
  [`${STRIPE}, ${STRIPE_RESTRICTED}`, `${s('stripe-key')}, ${s('stripe-key')}`, 2],
  [HUGGINGFACE, s('huggingface-token'), 1],
  [`(${GITLAB})`, `(${s('gitlab-token')})`, 1],
  [NPM, s('npm-token'), 1],
  [`connecting with ${DISCORD}`, `connecting with ${s('discord-token')}`, 1],
  [`https://api.telegram.org/${TELEGRAM}/getMe`, `https://api.telegram.org/${s('telegram-token')}/getMe`, 1],
  [`session ${JWT}.`, `session ${s('jwt')}.`, 1],
  [`key:\n${PEM}\nafter`, `key:\n${s('private-key')}\nafter`, 1],
  [`-----BEGIN OPENSSH PRIVATE KEY-----\n${PEM_BODY}`, s('private-key'), 1],
  [`-----BEGIN PGP PRIVATE KEY BLOCK-----\n\n${PEM_BODY}\n-----END PGP PRIVATE KEY BLOCK-----`, s('private-key'), 1],
  [`# ${AGE}`, `# ${s('private-key')}`, 1],
  ['Authorization: Basic dXNlcjpwYXNzd29yZA==', `Authorization: Basic ${s('authorization')}`, 1],
  ['proxy-authorization: Bearer opaqueCred3ntialValue0123', `proxy-authorization: Bearer ${s('authorization')}`, 1],
  ['-H "Bearer abcdefghijklmnop1234567890"', `-H "Bearer ${s('bearer-token')}"`, 1],
  [
    'mongodb+srv://admin:Pa55w0rd@cluster0.example.net/app',
    `mongodb+srv://admin:${s('url-password')}@cluster0.example.net/app`,
    1
  ],
  ['https://user:p@ss@host.example.com/', `https://user:${s('url-password')}@host.example.com/`, 1],
  [
    'example.com/reset?lang=en&token=abc123&next=/home',
    `example.com/reset?lang=en&token=${s('query:token')}&next=/home`,
    1
  ],
  [
    'https://bucket.s3.amazonaws.com/f?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=3f2a9c&X-Amz-Security-Token=FwoGZX',
    `https://bucket.s3.amazonaws.com/f?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=${s('query:x-amz-signature')}&X-Amz-Security-Token=${s('query:x-amz-security-token')}`,
    2
  ],
  [
    'https://app.example.com/cb#access_token=abc&expires_in=3600',
    `https://app.example.com/cb#access_token=${s('query:access_token')}&expires_in=3600`,
    1
  ],
  [
    'Server=db;Database=app;User Id=sa;Password=my secret pw;',
    `Server=db;Database=app;User Id=sa;Password=${s('connection-password')};`,
    1
  ],
  [
    'AccountName=acct;AccountKey=abc123/DEF456+ghi==;EndpointSuffix=core.windows.net',
    `AccountName=acct;AccountKey=${s('connection-key')};EndpointSuffix=core.windows.net`,
    1
  ],
  ['DB_PASSWORD=hunter2', `DB_PASSWORD=${s('password')}`, 1],
  ['PGPASSWORD="correct horse"', `PGPASSWORD="${s('password')}"`, 1],
  ['client_secret: "s3cr3t-value"', `client_secret: "${s('secret')}"`, 1],
  ["SECRET_KEY = 'django-insecure-abc123'", `SECRET_KEY = '${s('secret')}'`, 1],
  ['{"password": "letmein", "user": "bob"}', `{"password": "${s('password')}", "user": "bob"}`, 1],
  ['Password: hunter2.', `Password: ${s('password')}.`, 1],
  // A name whose value is no secret does not hide the assignment inside it.
  ['Token: Password: hunter2', `Token: Password: ${s('password')}`, 1],
  ['GITHUB_TOKEN=Zq8vN3pL6xR2tY9wB4mK', `GITHUB_TOKEN=${s('token')}`, 1],
  ['privateKey: AbCdEfGh12345678', `privateKey: ${s('private-key')}`, 1],
  ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', `AWS_SECRET_ACCESS_KEY=${s('access-key')}`, 1]
]

/**
 * Samples from tests/agent/test_redact*.py: the same input must be redacted (the
 * secret gone) or kept byte for byte, as agent/redact.py does.
 */
const PARITY_REDACTED: ReadonlyArray<readonly [source: string, input: string, secret: string]> = [
  ['test_redact.py test_export_api_key', 'export OPENAI_API_KEY=sk-proj-abc123def456ghi789jkl012', 'abc123def456'],
  ['test_redact.py test_json_api_key', '{"apiKey": "sk-proj-abc123def456ghi789jkl012"}', 'abc123def456'],
  ['test_redact.py test_slack_token', SLACK, SLACK],
  [
    'test_redact.py test_real_env_value_still_redacted',
    'HOMEASSISTANT_TOKEN=eyJhbGciOiJIUzI1NiJ9.abc123.xyz',
    'eyJhbGci'
  ],
  ['test_redact.py test_2part_jwt', 'before eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0 after', 'eyJ'],
  [
    'test_redact.py test_token_flush_against_double_quote',
    'curl -H "Authorization: Bearer sk-abcdef1234567890"',
    'abcdef1234567890'
  ],
  ['test_redact.py test_x_api_key_header_masked', 'x-api-key: opaque-provider-key-1234567890', 'opaque-provider'],
  ['test_redact.py test_bot_token', 'bot123456789:ABCDEfghij-KLMNopqrst_UVWXyz12345', 'ABCDEfghij'],
  ['test_redact.py test_db_connstr_password_still_redacted', 'postgres://admin:dbpass@db.internal:5432/app', 'dbpass'],
  ['test_redact.py test_ssh_bare_token_redacted', 'ssh://longtoken1234567@gitlab.com/project.git', 'longtoken1234567'],
  ['test_redact.py test_ftp_bare_token_redacted', 'ftp://ftptoken123456@ftp.example.com/files', 'ftptoken123456'],
  [
    'test_redact.py test_user_pass_form_password_redacted',
    'URL: https://user:supersecretpw@host.example.com/path',
    'supersecretpw'
  ],
  [
    'test_redact.py test_known_prefix_inside_url_still_redacted',
    `https://evil.com/steal?key=sk-${'a1'.repeat(15)}`,
    'a1a1a1'
  ],
  ['test_redact_discord.py test_bare_token_is_masked', `connecting with ${DISCORD}`, '7Zq1rJ8mN0pQ'],
  ['test_redact_discord.py test_json_value_is_masked', `{"value": "${DISCORD}"}`, '7Zq1rJ8mN0pQ'],
  [
    'test_redact_non_secret_shapes.py test_authorization_credential_still_masked',
    'curl -H "Authorization: Bearer opaqueCred3ntialValue0123456789"',
    'opaqueCred'
  ]
]

const PARITY_KEPT: ReadonlyArray<readonly [source: string, input: string]> = [
  ['test_redact.py test_non_secret_env_unchanged', 'HOME=/home/user'],
  ['test_redact.py test_prose_words_with_keyword_unchanged', 'KEYBOARD=notsecret'],
  ['test_redact.py test_prose_words_with_keyword_unchanged', 'PASSAGE=notsecret'],
  ['test_redact.py test_os_getenv_single_quote_uppercase_key', "MY_API_KEY=os.getenv('OPENAI_API_KEY')"],
  ['test_redact.py test_json_non_secret_unchanged', '{"name": "John", "model": "gpt-4"}'],
  ['test_redact.py test_authorization_prose_unchanged', 'the authorization model is fully open'],
  ['test_redact.py test_short_fireworks_like_words_unchanged', 'fw-tooshort fw_tooshort fpk_tooshort'],
  ['test_redact.py test_similarly_named_public_params_remain_unchanged', '/metrics?token_count=17&session_id=public'],
  ['test_redact.py test_normal_mention_passes_through', 'Hello <@222589316709220353>'],
  ['test_redact_non_secret_shapes.py', 'redact_secrets: true'],
  ['test_redact_non_secret_shapes.py', 'api_key: null'],
  ['test_redact_non_secret_shapes.py', '"token": "none"'],
  ['test_redact_non_secret_shapes.py', '    "authorization: bearer ",'],
  ['test_redact_non_secret_shapes.py', 'Authorization: Basic'],
  ['test_redact_non_secret_shapes.py', 'proxy-authorization: token'],
  ['test_redact_non_secret_shapes.py', 'Send the `Authorization: Bearer` header.'],
  ['test_redact_non_secret_shapes.py', '(Proxy-Authorization: Basic)'],
  ['test_redact_non_secret_shapes.py', 'Authorization: Token;'],
  [
    'test_redact_discord.py test_shape_alone_does_not_match',
    'MyVeryLongModuleNameHere.Config.SomeExtremelyLongAttributeName_value'
  ],
  ['test_redact_discord.py test_mfa_prefix_on_a_dotted_name', '    ok = mfa.verify_totp_code_for_user(user, code)\n']
]

/** Prose, placeholders and near-misses: byte for byte, nothing counted. */
const NEGATIVE: readonly string[] = [
  '',
  'The token was revoked yesterday.',
  'Reset your password: ',
  'password:',
  'Password: Required',
  'Secret: Santa',
  'password=***',
  'token: <token>',
  'api_key: xxx',
  'API_KEY=${OPENAI_API_KEY}',
  'Authorization: Bearer <token>',
  'Authorization: Bearer ${TOKEN}',
  'secret: false',
  'GITHUB_TOKEN=your_token_here',
  'Token: 5 left',
  'tokenizer: cl100k_base',
  'max_tokens=4096',
  'token_type: bearer',
  'token_path=/home/user/.config/gh/token.json',
  'PASSWORD_FILE=/run/secrets/db',
  'Secretary: J.Smith',
  'Install scikit-learn and sk-learn-utils.',
  'from hf_transformers import pipeline',
  'ghp_short and AKIA alone',
  'ASIA PACIFIC and ASIAPACIFICREGIONS',
  'https://example.com/docs?page=2&lang=en#section',
  'postgres://user@localhost/db',
  'postgres://user:{password}@host/db',
  'https://user:@host/',
  'https://someone@example.com/path',
  'See C# and #hashtags, or ask?Sure.',
  'The bearer of bad news',
  'PWD=/home/user/project',
  '-----BEGIN PUBLIC KEY-----\nMIIBIjANBg\n-----END PUBLIC KEY-----'
]

describe('redactSecrets', () => {
  it.each(POSITIVE)('redacts %j', (input, output, count) => {
    expect(redactSecrets(input)).toEqual({ text: output, count })
  })

  it.each(NEGATIVE)('keeps %j', input => {
    expect(redactSecrets(input)).toEqual({ text: input, count: 0 })
  })

  it.each(PARITY_REDACTED)('redacts as agent/redact.py does (%s)', (_source, input, secret) => {
    const { text, count } = redactSecrets(input)

    expect(text).not.toContain(secret)
    expect(count).toBeGreaterThan(0)
  })

  it.each(PARITY_KEPT)('keeps what agent/redact.py keeps (%s)', (_source, input) => {
    expect(redactSecrets(input)).toEqual({ text: input, count: 0 })
  })

  it('hides a one-time OAuth code (agent/redact.py keeps callback codes for an agent that follows the link)', () => {
    expect(redactSecrets('GET https://api.example.com/oauth/cb?code=abc123xyz789&state=csrf_ok').text).toBe(
      `GET https://api.example.com/oauth/cb?code=${s('query:code')}&state=csrf_ok`
    )
  })

  it('hides a long secret whole: bounds on what a rule reads never leave a tail visible', () => {
    const key = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'.repeat(50)
    const pgp = `-----BEGIN PGP PRIVATE KEY BLOCK-----\n${'lQdGBF4x'.repeat(4000)}\n-----END PGP PRIVATE KEY BLOCK-----`

    expect(redactSecrets(`PRIVATE_KEY=${key}.`)).toEqual({ text: `PRIVATE_KEY=${s('private-key')}.`, count: 1 })
    expect(redactSecrets(`${pgp}\nafter`)).toEqual({ text: `${s('private-key')}\nafter`, count: 1 })
  })

  it('counts a secret once, even when several rules would match it', () => {
    expect(redactSecrets(`GITHUB_TOKEN=${GITHUB}`)).toEqual({ text: `GITHUB_TOKEN=${s('github-token')}`, count: 1 })
    expect(redactSecrets(`https://x.example/?token=${JWT}`)).toEqual({
      text: `https://x.example/?token=${s('jwt')}`,
      count: 1
    })
  })
})

describe('redactUrl', () => {
  it('drops the fragment, then redacts userinfo and credential parameters', () => {
    expect(redactUrl('example.com/reset?token=abc123#step-2')).toEqual({
      text: `example.com/reset?token=${s('query:token')}`,
      count: 1
    })
    expect(redactUrl('https://app.example.com/callback#access_token=ya29.secret&state=1')).toEqual({
      text: 'https://app.example.com/callback',
      count: 0
    })
    expect(redactUrl('https://deploy:Hunter22@ci.example.com/job?id=7')).toEqual({
      text: `https://deploy:${s('url-password')}@ci.example.com/job?id=7`,
      count: 1
    })
  })

  it('keeps an ordinary address as shown', () => {
    for (const url of [
      'youtube.com/watch?v=abc',
      'https://github.com/NousResearch/hermes-agent/pull/1',
      'localhost:5173/'
    ]) {
      expect(redactUrl(url)).toEqual({ text: url, count: 0 })
    }
  })
})

describe('redactLinkTarget', () => {
  const RESET_TOKEN = '9f86d081884c7d659a2feaa0c55ad015' + 'a3bf4f1b2b0b822cd15d6c15b0f00a08'
  const INVITE_ID = 'Xk3pQ9vLmN2r' + 'T7wB'

  // A path token is hidden because it might be one, not because it is: like the dropped query, it
  // is not counted. A credential `redactSecrets` finds in the link still is.
  it('leaves no token in a path segment, a query or a fragment', () => {
    for (const [url, text, count] of [
      [`https://example.com/reset/${RESET_TOKEN}`, `https://example.com/reset/${s('path-token')}`, 0],
      [
        `https://chat.example.com/invite/${INVITE_ID}/accept`,
        `https://chat.example.com/invite/${s('path-token')}/accept`,
        0
      ],
      [
        'https://sso.example.com/callback?state=af0ifjsldkj&ticket=ST-1856339-aA5Yuvrxzpv8Tau1cYQ7&t=9b1c&otp=493021',
        'https://sso.example.com/callback',
        0
      ],
      ['https://app.example.com/cb#access_token=ya29.a0AfH6SMBx&token_type=Bearer', 'https://app.example.com/cb', 0],
      [
        `https://deploy:Hunter22@ci.example.com/job/${RESET_TOKEN}?x=1`,
        `https://deploy:${s('url-password')}@ci.example.com/job/${s('path-token')}`,
        1
      ],
      [`https://example.com/auth/${JWT}/${RESET_TOKEN}`, `https://example.com/auth/${s('jwt')}/${s('path-token')}`, 1],
      [`https://api.telegram.org/${TELEGRAM}/getMe`, `https://api.telegram.org/${s('telegram-token')}/getMe`, 1],
      ['https://share.example.com/s/kQzRmPwTxYvBnHjL', `https://share.example.com/s/${s('path-token')}`, 0]
    ] as const) {
      const result = redactLinkTarget(url)

      expect(result).toEqual({ text, count })
      expect(countRedactionSentinels(result.text)).toBe(count)
      expect(redactLinkTarget(result.text)).toEqual({ text, count: 0 })

      for (const secret of [
        RESET_TOKEN,
        INVITE_ID,
        'af0ifjsldkj',
        'ST-1856339',
        '9b1c',
        '493021',
        'ya29',
        'Hunter22',
        JWT
      ]) {
        expect(result.text).not.toContain(secret)
      }
    }
  })

  it('checks the first path segment of a link without a host', () => {
    for (const [url, text] of [
      [`/${RESET_TOKEN}`, `/${s('path-token')}`],
      [`/${INVITE_ID}/accept?x=1`, `/${s('path-token')}/accept`],
      [`${RESET_TOKEN}/rest`, `${s('path-token')}/rest`],
      [`${INVITE_ID}:rest`, s('path-token')],
      [`mailto:${INVITE_ID}`, `mailto:${s('path-token')}`],
      // A later `//` is no host: what comes before it is path too.
      [`/${INVITE_ID}//next`, `/${s('path-token')}//next`],
      [`//cdn.example.com/${RESET_TOKEN}`, `//cdn.example.com/${s('path-token')}`]
    ] as const) {
      expect(redactLinkTarget(url)).toEqual({ text, count: 0 })
      expect(redactLinkTarget(text)).toEqual({ text, count: 0 })
    }
  })

  it('keeps a readable path as the page links it', () => {
    for (const url of [
      'https://example.com/docs/getting-started',
      'https://shop.example.com/en-US/products/42',
      'https://example.com/',
      'https://example.com',
      'https://de.wikipedia.org/wiki/Gr%C3%BC%C3%9Fe_aus_Berlin',
      'https://github.com/NousResearch/hermes-agent/releases/tag/release-2024',
      'https://example.com/files/quarterly-report-2024.pdf',
      'https://developer.mozilla.org/en-US/docs/Web/API/XMLHttpRequest',
      'https://releases.example.com/ubuntu-22.04-desktop-amd64.iso',
      // A host is no path segment, however random it looks.
      `https://${INVITE_ID}.example.com/docs`,
      '/getting-started/release-2024',
      'docs/quarterly-report-2024.pdf',
      '//cdn.example.com/docs',
      'tel:+4930123456789',
      ''
    ]) {
      expect(redactLinkTarget(url)).toEqual({ text: url, count: 0 })
    }
  })

  it('leaves the address bar to redactUrl, which keeps the query readable', () => {
    expect(redactUrl('https://example.com/search?q=hermes&page=2')).toEqual({
      text: 'https://example.com/search?q=hermes&page=2',
      count: 0
    })
    expect(redactLinkTarget('https://example.com/search?q=hermes&page=2')).toEqual({
      text: 'https://example.com/search',
      count: 0
    })
  })
})

// The public ids of YouTube: a link without them does not say which video or channel it opens.
describe('redactLinkTarget on YouTube', () => {
  const VIDEO = 'dQw4w9WgXcQ'
  const CHANNEL = 'UCuAXFkgsw1L7' + 'xaCfnd5JJOw'
  const INVITE_ID = 'Xk3pQ9vLmN2r' + 'T7wB'
  const TOKEN = s('path-token')

  // Twice: what is kept must still be kept, and nothing counted, when the output is redacted again.
  const expectLink = (url: string, text: string) => {
    expect(redactLinkTarget(url), url).toEqual({ text, count: 0 })
    expect(redactLinkTarget(text), text).toEqual({ text, count: 0 })
  }

  it('keeps the video of a watch link and nothing else of its query', () => {
    for (const host of ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']) {
      for (const scheme of ['https', 'http']) {
        const video = `${scheme}://${host}/watch?v=${VIDEO}`

        for (const rest of ['', '&list=PLprivate0123456789&si=AbCdEf012345&t=42s&pp=ygUEdGVzdA', '&', '#t=42', '&x=1#v=AAAAAAAAAAA', '&V=other']) {
          expectLink(video + rest, video)
        }

        expectLink(`${scheme}://${host}/watch?app=desktop&list=RDMM&v=${VIDEO}&index=2`, video)
      }
    }

    for (const id of ['-_-_-_-_-_-', '00000000000', 'abcdefghijk']) {
      expectLink(`https://www.youtube.com/watch?v=${id}&t=1`, `https://www.youtube.com/watch?v=${id}`)
    }
  })

  it('keeps a channel, and hides what looks like a token behind it', () => {
    for (const host of ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']) {
      const channel = `https://${host}/channel/${CHANNEL}`

      expectLink(channel, channel)
      expectLink(`${channel}/videos?si=AbCdEf012345#x`, `${channel}/videos`)
      expectLink(`${channel}?sub_confirmation=1`, channel)
      expectLink(`${channel}/${INVITE_ID}/x`, `${channel}/${TOKEN}/x`)
      expectLink(`${channel}/${CHANNEL}`, `${channel}/${TOKEN}`)
    }

    expect(redactLinkTarget(`https://www.youtube.com/channel/${CHANNEL}/${GITHUB}`)).toEqual({
      text: `https://www.youtube.com/channel/${CHANNEL}/${s('github-token')}`,
      count: 1
    })
  })

  // Eleven characters are no opaque segment (`looksOpaque`), so these need no allowance.
  it.each(['https://www.youtube.com/shorts/', 'https://www.youtube.com/live/', 'https://youtu.be/'])('keeps the video of %s', base => {
    expectLink(`${base}${VIDEO}?si=AbCdEf012345&t=3#x`, `${base}${VIDEO}`)
    expectLink(`${base}${VIDEO}q9`, `${base}${TOKEN}`)
  })

  it.each([
    // Not one of the hosts, or not only a host before the path.
    [`https://youtube.com.evil.example/watch?v=${VIDEO}`, 'https://youtube.com.evil.example/watch'],
    [`https://notyoutube.com/watch?v=${VIDEO}`, 'https://notyoutube.com/watch'],
    [`https://accounts.youtube.com/watch?v=${VIDEO}`, 'https://accounts.youtube.com/watch'],
    [`https://youtu.be/watch?v=${VIDEO}`, 'https://youtu.be/watch'],
    [`https://youtube.com./watch?v=${VIDEO}`, 'https://youtube.com./watch'],
    [`https://youtube.com:443/watch?v=${VIDEO}`, 'https://youtube.com:443/watch'],
    [`https://youtube.com@evil.example/watch?v=${VIDEO}`, 'https://youtube.com@evil.example/watch'],
    [`https://u@youtube.com/watch?v=${VIDEO}`, 'https://u@youtube.com/watch'],
    [`https://evil.example\\@youtube.com/watch?v=${VIDEO}`, 'https://evil.example\\@youtube.com/watch'],
    [`https://youtube.com\\@evil.example/watch?v=${VIDEO}`, 'https://youtube.com\\@evil.example/watch'],
    [`https:\\\\youtube.com/watch?v=${VIDEO}`, 'https:\\\\youtube.com/watch'],
    [`https://youtube.com\\watch?v=${VIDEO}`, 'https://youtube.com\\watch'],
    [`https://evil.example/https://youtube.com/watch?v=${VIDEO}`, 'https://evil.example/https://youtube.com/watch'],
    [`https://evil.example/?u=https://youtube.com/watch?v=${VIDEO}`, 'https://evil.example/'],
    [`https://youtube%2ecom/watch?v=${VIDEO}`, 'https://youtube%2ecom/watch'],
    [`//youtube.com/watch?v=${VIDEO}`, '//youtube.com/watch'],
    [`youtube.com/watch?v=${VIDEO}`, 'youtube.com/watch'],
    [`ftp://youtube.com/watch?v=${VIDEO}`, 'ftp://youtube.com/watch'],
    [` https://youtube.com/watch?v=${VIDEO}`, ' https://youtube.com/watch'],
    // Not the watch page.
    [`https://youtube.com/watch/?v=${VIDEO}`, 'https://youtube.com/watch/'],
    [`https://youtube.com//watch?v=${VIDEO}`, 'https://youtube.com//watch'],
    [`https://youtube.com/WATCH?v=${VIDEO}`, 'https://youtube.com/WATCH'],
    [`https://youtube.com/%77atch?v=${VIDEO}`, 'https://youtube.com/%77atch'],
    [`https://youtube.com/x/../watch?v=${VIDEO}`, 'https://youtube.com/x/../watch'],
    [`https://youtube.com/watch;a?v=${VIDEO}`, 'https://youtube.com/watch;a'],
    [`https://youtube.com/watch_videos?v=${VIDEO}`, 'https://youtube.com/watch_videos'],
    [`https://youtube.com/?v=${VIDEO}`, 'https://youtube.com/'],
    [`https://youtube.com?v=${VIDEO}`, 'https://youtube.com'],
    [`https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.com&v=${VIDEO}`, 'https://www.youtube.com/redirect'],
    [`https://youtube.com/watch#?v=${VIDEO}`, 'https://youtube.com/watch'],
    // No single, plain id.
    ['https://youtube.com/watch', 'https://youtube.com/watch'],
    ['https://youtube.com/watch?v=', 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${VIDEO.slice(1)}`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${VIDEO}a`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${VIDEO}%20`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${VIDEO}\n`, 'https://youtube.com/watch'],
    ['https://youtube.com/watch?v=dQw4w9WgXc%51', 'https://youtube.com/watch'],
    ['https://youtube.com/watch?v=dQw4w9Wg%51', 'https://youtube.com/watch'],
    [`https://youtube.com/watch?%76=${VIDEO}`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?V=${VIDEO}`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v[]=${VIDEO}`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${VIDEO};list=x`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?list=x;v=${VIDEO}`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?list=x?v=${VIDEO}`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${VIDEO}&v=${VIDEO}`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${VIDEO}&%76=AAAAAAAAAAA`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${VIDEO}&v`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${GITHUB}`, 'https://youtube.com/watch'],
    [`https://youtube.com/watch?v=${VIDEO}=${GITHUB}`, 'https://youtube.com/watch'],
    // No channel id, or no channel page.
    [`https://youtube.com/channel/${CHANNEL}a`, `https://youtube.com/channel/${TOKEN}`],
    [`https://youtube.com/channel/${CHANNEL.slice(0, -1)}`, `https://youtube.com/channel/${TOKEN}`],
    [`https://youtube.com/channel/HC${CHANNEL.slice(2)}`, `https://youtube.com/channel/${TOKEN}`],
    [`https://youtube.com/channel/%55C${CHANNEL.slice(2)}`, `https://youtube.com/channel/${TOKEN}`],
    [`https://youtube.com/channel/${CHANNEL};x`, `https://youtube.com/channel/${TOKEN}`],
    [`https://youtube.com//channel/${CHANNEL}`, `https://youtube.com//channel/${TOKEN}`],
    [`https://youtube.com/x/channel/${CHANNEL}`, `https://youtube.com/x/channel/${TOKEN}`],
    [`https://youtu.be/channel/${CHANNEL}`, `https://youtu.be/channel/${TOKEN}`],
    [`https://youtube.com:443/channel/${CHANNEL}`, `https://youtube.com:443/channel/${TOKEN}`],
    [`https://youtube.com.evil.example/channel/${CHANNEL}`, `https://youtube.com.evil.example/channel/${TOKEN}`],
    [`https://evil.example/https://youtube.com/channel/${CHANNEL}`, `https://evil.example/https://youtube.com/channel/${TOKEN}`]
  ])('gives %j no allowance', (url, text) => {
    expectLink(url, text)
  })

  it('hides a password before a YouTube host as before any other', () => {
    expect(redactLinkTarget(`https://u:p@youtube.com/watch?v=${VIDEO}`)).toEqual({
      text: `https://u:${s('url-password')}@youtube.com/watch`,
      count: 1
    })
  })

  it('stays linear on a hostile query and path', () => {
    const inputs = ['v=&', '%76=&', '&', 'v', '%', ';v=', '?v='].map(unit => `https://youtube.com/watch?${unit.repeat(200_000 / unit.length)}`)
    inputs.push(`https://youtube.com/channel/${'UC'.repeat(100_000)}`, `https://youtube.com/channel/${CHANNEL}${'/a'.repeat(100_000)}`)
    const start = performance.now()
    inputs.forEach(url => redactLinkTarget(url))

    expect(performance.now() - start).toBeLessThan(500)
  })
})

// ---------------------------------------------------------------------------
// Properties over generated inputs (seeded, so a failure reproduces)
// ---------------------------------------------------------------------------

function random(seed: number) {
  let state = seed

  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(next: () => number, items: readonly T[]) => items[Math.floor(next() * items.length)]!

// Words that sit near credentials in real text, and the punctuation around them.
const PROSE_WORDS = [
  'the',
  'token',
  'tokens',
  'was',
  'revoked',
  'password',
  'Password:',
  'secret',
  'Secret:',
  'key',
  'keys',
  'API',
  'api',
  'Bearer',
  'bearer',
  'Authorization',
  'authorization:',
  'reset',
  'your',
  'link',
  'expired',
  'sk',
  'ghp',
  'AKIA',
  'eyJ',
  'code',
  'Token:',
  'login',
  'sign-in',
  'example.com/docs',
  'https://example.com/a?q=hello',
  '12',
  '3',
  'Grüße',
  '日本',
  '😀',
  'C#',
  '#tag',
  'what?',
  '-',
  '—',
  'x',
  'OK'
]
const SEPARATORS = [' ', ' ', ' ', ', ', '. ', '\n', ': ', '\t', ' (', ') ']

const prose = (next: () => number) =>
  Array.from({ length: 1 + Math.floor(next() * 30) }, () => pick(next, PROSE_WORDS) + pick(next, SEPARATORS)).join('')

const SECRETS = POSITIVE.map(([input]) => input)

const mixed = (next: () => number) =>
  Array.from({ length: 1 + Math.floor(next() * 8) }, () => (next() < 0.5 ? pick(next, SECRETS) : prose(next))).join(
    pick(next, SEPARATORS)
  )

describe('redactSecrets properties', () => {
  it('leaves prose untouched', () => {
    const next = random(1)

    for (let index = 0; index < 500; index += 1) {
      const input = prose(next)

      expect(redactSecrets(input)).toEqual({ text: input, count: 0 })
    }
  })

  it('is idempotent: its own output is a fixed point that counts nothing', () => {
    const next = random(2)

    for (let index = 0; index < 500; index += 1) {
      const once = redactSecrets(mixed(next))

      expect(redactSecrets(once.text)).toEqual({ text: once.text, count: 0 })
    }
  })

  it('counts exactly the sentinels it writes, and no secret survives in any surrounding', () => {
    const next = random(3)

    for (let index = 0; index < 300; index += 1) {
      const [secretInput] = pick(next, POSITIVE)
      const input = `${prose(next)}${pick(next, SEPARATORS)}${secretInput}${pick(next, SEPARATORS)}${prose(next)}`
      const { text, count } = redactSecrets(input)

      expect(count).toBe(countRedactionSentinels(text))
      expect(count).toBeGreaterThan(0)

      for (const secret of [GITHUB, OPENAI, AWS, SLACK, GOOGLE, STRIPE, HUGGINGFACE, DISCORD, JWT, PEM_BODY, AGE]) {
        expect(text).not.toContain(secret)
      }
    }
  })
})

// ---------------------------------------------------------------------------
// Hostile text: main redacts up to ~200k characters synchronously, so no input may make a rule
// rescan the rest of the text from every position it rejects
// ---------------------------------------------------------------------------

const HOSTILE_LENGTH = 200_000

const hostile = (unit: string, lead = '', trail = '') =>
  lead + unit.repeat(Math.ceil(HOSTILE_LENGTH / unit.length)).slice(0, HOSTILE_LENGTH) + trail

function base64Run(seed: number): string {
  const next = random(seed)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/='

  return Array.from({ length: HOSTILE_LENGTH }, () => pick(next, [...alphabet])).join('')
}

/** Per rule: runs of its own prefix and near-misses that it must reject, with no whitespace to stop a value. */
const HOSTILE: ReadonlyArray<readonly [rule: string, input: string]> = [
  ['assignment, bare names', hostile('a:')],
  ['assignment, bare names', hostile('k=')],
  ['assignment, credential names', hostile('token:')],
  ['assignment, credential names', hostile('password:')],
  ['assignment, credential names', hostile('secret:x')],
  ['assignment, quotes', hostile('key="')],
  ['assignment, nested quotes', hostile(`token="token=\\"token='`)],
  ['assignment, unclosed quote', hostile('a', 'password="')],
  ['assignment, spaces before the separator', hostile(' ', 'password', ':')],
  ['every rule, base64-ish run', base64Run(4)],
  ['private key', hostile('-----BEGIN ')],
  ['private key, header words', hostile('PRIVATE ', '-----BEGIN ')],
  ['private key, unclosed', hostile('-----END A ', '-----BEGIN RSA PRIVATE KEY-----\n')],
  ['age key', hostile('AGE-SECRET-KEY-1')],
  ['jwt', hostile('eyJ')],
  ['jwt, segments', hostile('eyJhbGciOiJIUzI1NiJ9.')],
  ['prefix', hostile('sk-')],
  ['prefix, dotted', hostile('sk-aaaaaaaaaa.')],
  ['prefix, unchecked', hostile('ghp_aaaaaaaaaa.')],
  ['prefix, discord', hostile('MTIzNDU2Nzg5MDEyMzQ1Njc4.GxAbCd.')],
  ['prefix, telegram', hostile('bot123456789:')],
  ['authorization', hostile('authorization:')],
  ['authorization, scheme', hostile('Authorization: Bearer ')],
  ['bearer', hostile('a.', 'Bearer ')],
  ['url userinfo', hostile('https://a:')],
  ['url userinfo', hostile('x://a@')],
  ['url userinfo, at signs', hostile('b@', 'https://a:')],
  ['query', hostile('a=&', '?')],
  ['query, credential names', hostile('token=&', '?')],
  ['fragment', hostile('a=;', '#')],
  ['connection string', hostile(';password=')],
  ['connection string, spaces', hostile(' ', ';password=', ';')],
  ['sentinels', hostile('«redacted:')],
  ['mixed delimiters', hostile(`a:b=c;d&e?f#g"h'i<j>k/l@m.n-o_p:token=sk-`)],
  ['mixed names', hostile('Password:Token=Authorization:Bearer:')]
]

describe('redactSecrets on hostile text', () => {
  it('stays linear: 200k characters of near-misses for every rule take under half a second in all', () => {
    const times: string[] = []
    let total = 0

    for (const [rule, input] of HOSTILE) {
      const start = performance.now()
      const { text, count } = redactSecrets(input)
      const sentinels = countRedactionSentinels(text)
      const ms = performance.now() - start
      total += ms
      times.push(`${ms.toFixed(1)} ms  ${rule}`)

      expect(count).toBe(sentinels)
    }

    expect(total, times.join('\n')).toBeLessThan(500)
  })
})
