/**
 * Local, deterministic secret redaction for appshots. Main runs everything it
 * read from another app's window (title, URL, text) through here before the
 * renderer sees it, so a credential on screen never crosses IPC, lands in a
 * file or reaches a model.
 *
 * Reference: agent/redact.py (`redact_sensitive_text`, its `_PREFIX_PATTERNS`
 * table and the `file_read=True` non-reusable sentinel). This is a focused,
 * high-precision subset: only shapes that are a credential by themselves (a
 * vendor prefix, a private-key block, a JWT) or by their name (an
 * Authorization header, URL userinfo, a credential-named query parameter,
 * connection-string field or assignment). No entropy guessing, so prose stays
 * as written; placeholders (`***`, `<token>`, `xxx`, `${TOKEN}`) are no secret.
 *
 * Each match becomes `«redacted:<label>»`: it names the kind, keeps no
 * character of the secret, and cannot pass for a usable or truncated value.
 * The output is a fixed point: redacting it again changes and counts nothing.
 */

export interface Redacted {
  text: string
  count: number
}

type Mark = (label: string) => string
type Rule = (text: string, mark: Mark) => string

const SENTINEL_PREFIX = '«redacted'
const SENTINEL_RE = /«redacted:[^»\s]*»/g

/** How many redaction sentinels a string carries (what survives of a redacted read). */
export const countRedactionSentinels = (text: string) => text.match(SENTINEL_RE)?.length ?? 0

// A value that already holds a sentinel was redacted by an earlier rule (or an earlier run).
const held = (value: string) => value.includes(SENTINEL_PREFIX)

/**
 * `text.replace(re, …)`, except that a rejected match (`undefined`) consumes nothing: the
 * scan resumes one character on, so `Token: Password: hunter2` still finds the password.
 */
function replaceMatches(text: string, re: RegExp, replace: (match: RegExpExecArray) => string | undefined): string {
  let out = ''
  let last = 0
  re.lastIndex = 0

  for (let match = re.exec(text); match; match = re.exec(text)) {
    const replacement = replace(match)

    if (replacement === undefined) {
      re.lastIndex = match.index + 1

      continue
    }

    out += text.slice(last, match.index) + replacement
    last = re.lastIndex = match.index + match[0].length
  }

  return out + text.slice(last)
}

// ---------------------------------------------------------------------------
// Value shapes
// ---------------------------------------------------------------------------

// Masks, template slots, variable references, examples and config literals: none is a secret.
const PLACEHOLDER_RE =
  /^(?:[*•●·.xX_-]+|<[^>]*>|\{[^}]*\}|\$\{[^}]*\}|\$[A-Za-z_]\w*|%[A-Za-z_]\w*%|\[[^\]]*\]|(?:your|example|sample|dummy|placeholder)[\w.-]*|changeme|redacted|hidden|null|none|nil|undefined|true|false|yes|no|on|off|empty)$/i

// A programmatic lookup names a variable; it is not the value (agent/redact.py `_ENV_LOOKUP_VALUE_RE`).
const ENV_LOOKUP_RE = /^(?:os\.(?:getenv|environ)|process\.env|\$ENV\{)/

const isPlaceholder = (value: string) => !value || PLACEHOLDER_RE.test(value) || ENV_LOOKUP_RE.test(value)

/**
 * agent/redact.py `_is_opaque_prefixed_token`: a 16+ alphanumeric run that is
 * neither one-case letters nor all digits. Gates the prefixes that also start
 * ordinary identifiers (`sk-learn-…`, `hf_transformers`).
 */
function hasOpaqueRun(token: string): boolean {
  return (token.match(/[A-Za-z0-9]{16,}/g) ?? []).some(run => !/^(?:[a-z]+|[A-Z]+|[0-9]+)$/.test(run))
}

// A password in running text: a digit or a symbol. `Required`, `Grüße`, `sign-in` and
// `example.com/docs` are words; a case change alone is too weak a sign (`iPhone`, `eyJ`).
const hasPasswordShape = (value: string) => /[0-9!@$%^&*+=~]/.test(value)

/** Shaped like a key rather than a word: a password's shape, or a lower-to-upper case change inside it. */
const hasCredentialShape = (value: string) => hasPasswordShape(value) || /\p{Ll}\p{Lu}/u.test(value)

/**
 * agent/redact.py `_looks_like_opaque_credential`, made stricter for running text: Python
 * counts any capitalised 12-letter word (`Authorization`) as opaque; here the value also
 * needs a credential's shape.
 */
function looksOpaque(value: string): boolean {
  if (value.length >= 16 && /^[A-Fa-f0-9]+$/.test(value)) {
    return true
  }

  return value.length >= 12 && /[A-Za-z]/.test(value) && hasCredentialShape(value)
}

/** A Discord bot token's first segment is a base64 user id (a 17–20 digit snowflake), as agent/redact_discord.py checks. */
function hasSnowflakeId(token: string): boolean {
  if (token.startsWith('mfa.')) {
    return true
  }

  const head = token.split('.', 1)[0]!.replace(/-/g, '+').replace(/_/g, '/')

  try {
    return /^\d{17,20}$/.test(atob(head + '='.repeat((4 - (head.length % 4)) % 4)))
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Rules, in order: whole blocks and self-evident tokens first, named values last
// ---------------------------------------------------------------------------

// PEM (RSA, EC, OpenSSH, PKCS#8, encrypted) and PGP armour; a block cut off by
// truncation is redacted to the end, never left half visible.
const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g
const AGE_KEY_RE = /(?<![A-Za-z0-9-])AGE-SECRET-KEY-1[0-9A-Z]{20,}/g

const privateKeys: Rule = (text, mark) =>
  text.replace(PRIVATE_KEY_BLOCK_RE, () => mark('private-key')).replace(AGE_KEY_RE, () => mark('private-key'))

// A base64url JSON header (`eyJ`), then at least a payload segment; signature and JWE parts follow.
const JWT_RE = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_=-]{4,}(?:\.[A-Za-z0-9_=-]+)*/g

const jwts: Rule = (text, mark) => text.replace(JWT_RE, () => mark('jwt'))

interface PrefixRule {
  label: string
  /** A regex source with no capturing group. */
  pattern: string
  /** The prefix also starts ordinary words, so the body must look like a key. */
  check?: (token: string) => boolean
}

/** A subset of agent/redact.py `_PREFIX_PATTERNS` (same bodies), plus its Telegram and Discord shapes. */
const PREFIX_RULES: readonly PrefixRule[] = [
  { label: 'anthropic-key', pattern: 'sk-ant-[A-Za-z0-9_-]{20,}', check: hasOpaqueRun },
  { label: 'context7-key', pattern: 'ctx7sk-[A-Za-z0-9_-]{10,}' },
  { label: 'api-key', pattern: 'sk-[A-Za-z0-9_-](?:\\.?[A-Za-z0-9_-]){9,}', check: hasOpaqueRun },
  { label: 'github-token', pattern: 'gh[pousr]_[A-Za-z0-9]{10,}' },
  { label: 'github-token', pattern: 'github_pat_[A-Za-z0-9_]{10,}' },
  { label: 'slack-token', pattern: 'xapp-\\d+-[A-Za-z0-9-]{10,}' },
  { label: 'slack-token', pattern: 'xox[baprs]-[A-Za-z0-9-]{10,}' },
  { label: 'google-key', pattern: 'AIza[A-Za-z0-9_-]{30,}' },
  { label: 'google-key', pattern: 'AQ\\.[A-Za-z0-9_-]{40,}' },
  { label: 'google-oauth', pattern: 'GOCSPX-[A-Za-z0-9_-]{8,}' },
  { label: 'google-oauth', pattern: 'ya29\\.(?:[a-z]\\.)?[A-Za-z0-9_-]{20,}' },
  { label: 'google-oauth', pattern: '1//0[A-Za-z0-9_-]{20,}' },
  { label: 'aws-key', pattern: '(?:AKIA|ASIA)[A-Z0-9]{16}' },
  { label: 'stripe-key', pattern: '[sr]k_(?:live|test)_[A-Za-z0-9]{10,}' },
  { label: 'elevenlabs-key', pattern: 'sk_[A-Za-z0-9_]{10,}', check: hasOpaqueRun },
  { label: 'sendgrid-key', pattern: 'SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}' },
  { label: 'huggingface-token', pattern: 'hf_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'replicate-token', pattern: 'r8_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'npm-token', pattern: 'npm_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'pypi-token', pattern: 'pypi-[A-Za-z0-9_-]{10,}', check: hasOpaqueRun },
  { label: 'digitalocean-token', pattern: 'do[op]_v1_[A-Za-z0-9]{10,}' },
  { label: 'perplexity-key', pattern: 'pplx-[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'fal-key', pattern: 'fal_[A-Za-z0-9_-]{10,}', check: hasOpaqueRun },
  { label: 'firecrawl-key', pattern: 'fc-[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'browserbase-key', pattern: 'bb_live_[A-Za-z0-9_-]{10,}' },
  { label: 'agentmail-key', pattern: 'am_(?:org_)?[A-Za-z0-9]{20,}', check: hasOpaqueRun },
  { label: 'tavily-key', pattern: 'tvly-(?:[A-Za-z0-9]{1,8}-){0,3}[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'exa-key', pattern: 'exa_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'groq-key', pattern: 'gsk_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'matrix-token', pattern: 'syt_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'retaindb-key', pattern: 'retaindb_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'hindsight-key', pattern: 'hsk-[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'mem0-key', pattern: 'mem0_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'byterover-key', pattern: 'brv_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'xai-key', pattern: 'xai-[A-Za-z0-9]{30,}' },
  { label: 'notion-token', pattern: 'ntn_[A-Za-z0-9]{10,}', check: hasOpaqueRun },
  { label: 'fireworks-key', pattern: '(?:fw[-_]|fpk_)[A-Za-z0-9]{30,}' },
  {
    label: 'gitlab-token',
    pattern: 'gl(?:pat|oas|dt|cbt|ptt|ft|imt|agent|soat|ffct|wt)-[A-Za-z0-9_-]{10,}'
  },
  { label: 'gitlab-token', pattern: 'glrtr?-[A-Za-z0-9_.-]{10,}' },
  { label: 'gitlab-token', pattern: 'GR1348941[A-Za-z0-9_-]{10,}' },
  { label: 'grafana-token', pattern: 'glsa_[A-Za-z0-9]{10,}(?:_[A-Fa-f0-9]{8})?' },
  { label: 'grafana-token', pattern: 'glc_eyJ[A-Za-z0-9+/]{29,}={0,3}' },
  { label: 'telegram-token', pattern: '(?:bot)?\\d{8,10}:[A-Za-z0-9_-]{30,}' },
  {
    label: 'discord-token',
    pattern: 'mfa\\.[A-Za-z0-9_-]{84}|[MNO][A-Za-z0-9_-]{22,27}\\.[A-Za-z0-9_-]{6,7}\\.[A-Za-z0-9_-]{27,}',
    check: hasSnowflakeId
  }
]

// One pass for every prefix: a named group per rule says which one matched. Not glued to a
// word on the left (`backup-sk-…` is an identifier), nor running on into one on the right.
const PREFIX_RE = new RegExp(
  `(?<![A-Za-z0-9_-])(?:${PREFIX_RULES.map(({ pattern }, index) => `(?<p${index}>${pattern})`).join('|')})(?![A-Za-z0-9])`,
  'g'
)

const prefixedKeys: Rule = (text, mark) =>
  replaceMatches(text, PREFIX_RE, match => {
    const rule = PREFIX_RULES.find((_, index) => match.groups?.[`p${index}`] !== undefined)!

    return !rule.check || rule.check(match[0]) ? mark(rule.label) : undefined
  })

// The scheme word stays readable. The value must look like a credential (with no scheme, a
// token), so `Authorization: Required` is prose (agent/redact_headers.py `_AUTH_HEADER_RE`).
const AUTH_HEADER_RE =
  /(?<![A-Za-z0-9_-])((?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?)((?:bearer|basic|token|bot|digest|negotiate)[ \t]+)?([A-Za-z0-9._~+/=:-]{8,})/gi
// A bare `Bearer <token>` (agent/redact.py `_BEARER_RESIDUE_RE`): capitalised, 20+ chars.
const BEARER_RE = /(?<![A-Za-z0-9_])(Bearer[ \t]+)([A-Za-z0-9._~+/-]{20,}=*)/g

function authorizationValue(scheme: string | undefined, value: string): boolean {
  return !isPlaceholder(value) && (scheme ? hasCredentialShape(value) : looksOpaque(value))
}

const authorization: Rule = (text, mark) =>
  replaceMatches(
    replaceMatches(text, AUTH_HEADER_RE, ([, head, scheme, value]) =>
      authorizationValue(scheme, value!) ? `${head}${scheme ?? ''}${mark('authorization')}` : undefined
    ),
    BEARER_RE,
    ([, head, value]) => (hasCredentialShape(value!) ? `${head}${mark('bearer-token')}` : undefined)
  )

// `scheme://user:password@host` (any scheme: web, database, broker), and a bare token as
// the whole userinfo (`https://TOKEN@github.com`). The password runs to the authority's
// LAST `@`, so a raw `p@ss` is not left half visible.
const URL_USERINFO_RE =
  /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]{1,30}:\/\/)([^\s/?#@:"'<>]+)(?::([^\s/?#"'<>]*))?@(?=[^\s/?#@"'<>]*[A-Za-z0-9])/g
const BARE_TOKEN_SCHEMES = /^(?:https?|wss?|git|ssh|s?ftps?):\/\/$/i

const urlUserinfo: Rule = (text, mark) =>
  replaceMatches(text, URL_USERINFO_RE, ([all, scheme, user, password]) => {
    if (held(all)) {
      return undefined
    }

    if (password !== undefined) {
      return isPlaceholder(password) ? undefined : `${scheme}${user}:${mark('url-password')}@`
    }

    return BARE_TOKEN_SCHEMES.test(scheme!) && looksOpaque(user!) ? `${scheme}${mark('url-token')}@` : undefined
  })

/**
 * Query and fragment parameters that carry a credential, by name (case-insensitive). Mirrors
 * agent/redact.py `_SENSITIVE_QUERY_PARAMS`, plus the AWS/GCS presigned fields and `pwd`.
 * `code` is a one-time OAuth code: Python's default pass keeps callback codes readable for
 * an agent that must follow the link; an appshot only describes a window, so it hides them.
 */
const SENSITIVE_PARAMS: ReadonlySet<string> = new Set([
  'access_token',
  'refresh_token',
  'id_token',
  'auth_token',
  'token',
  'usertoken',
  'api_key',
  'api-key',
  'apikey',
  'key',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'auth',
  'jwt',
  'session',
  'code',
  'sig',
  'signature',
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'x-goog-signature',
  'x-goog-credential'
])

// A query or fragment run, then each `name=value` in it (`&` and `;` both separate).
const QUERY_RUN_RE = /[?#][^\s"'<>]+/g
const PARAM_RE = /(^|[?#&;])([^=&;#?\s]+)=([^&;#?\s"'<>]*)/g

function paramName(raw: string): string {
  try {
    return decodeURIComponent(raw).toLowerCase()
  } catch {
    return raw.toLowerCase()
  }
}

const queryParams: Rule = (text, mark) =>
  text.replace(QUERY_RUN_RE, run =>
    replaceMatches(run, PARAM_RE, ([, separator, rawName, value]) => {
      const name = paramName(rawName!)

      return SENSITIVE_PARAMS.has(name) && !held(value!) && !isPlaceholder(value!)
        ? `${separator}${rawName}=${mark(`query:${name}`)}`
        : undefined
    })
  )

// ADO/ODBC and Azure connection strings: `Password=…;` may hold spaces, so it runs to the `;`.
// Only inside a `;`-separated string: one before it, or one right after the value.
const CONNECTION_FIELD_RE = /(^|;)([ \t]*(password|pwd|accountkey|sharedaccesskey)[ \t]*=[ \t]*)([^;\r\n]*[^;\s])/gim

const connectionStrings: Rule = (text, mark) =>
  replaceMatches(text, CONNECTION_FIELD_RE, ({ 0: all, 1: lead, 2: head, 3: field, 4: value, index }) => {
    const inString = lead === ';' || /^[ \t]*;/.test(text.slice(index + all.length))

    if (!inString || held(value!) || isPlaceholder(value!)) {
      return undefined
    }

    return `${lead}${head}${mark(/key$/i.test(field!) ? 'connection-key' : 'connection-password')}`
  })

// ---------------------------------------------------------------------------
// Assignments: `NAME=value`, `"name": "value"`, `name: value`
// ---------------------------------------------------------------------------

type AssignmentKind = 'password' | 'secret' | 'token' | 'api-key' | 'private-key' | 'access-key'

// Password-class names hide any real value; the rest only a token-shaped one (`token: 5` stays).
const STRONG_KINDS: ReadonlySet<AssignmentKind> = new Set(['password', 'secret'])

// A word that ENDS in one of these (`dbpassword`, `clientsecret`, `authtoken`, `PGPASSWORD`).
const WORD_SUFFIX_KINDS: ReadonlyArray<readonly [string, AssignmentKind]> = [
  ['password', 'password'],
  ['passwd', 'password'],
  ['passphrase', 'password'],
  ['secretkey', 'secret'],
  ['secret', 'secret'],
  ['apikey', 'api-key'],
  ['privatekey', 'private-key'],
  ['accesskey', 'access-key'],
  ['token', 'token']
]

// `<word> key` pairs; a bare `key` names cache keys and model limits, never a credential alone.
const KEY_QUALIFIER_KINDS: Readonly<Record<string, AssignmentKind>> = {
  api: 'api-key',
  private: 'private-key',
  access: 'access-key',
  secret: 'secret'
}

// A word after the credential word makes the name about something else: `token_path`, `password_hint`.
const META_WORDS: ReadonlySet<string> = new Set([
  'at',
  'count',
  'dir',
  'endpoint',
  'env',
  'expires',
  'expiry',
  'expiration',
  'field',
  'file',
  'format',
  'hash',
  'header',
  'hint',
  'id',
  'in',
  'label',
  'len',
  'length',
  'limit',
  'mode',
  'name',
  'path',
  'policy',
  'prompt',
  'size',
  'timeout',
  'ttl',
  'type',
  'uri',
  'url',
  'var'
])

/** `DB_PASSWORD`, `clientSecret`, `x-api-key`, `spring.datasource.password` → their words, lower-case. */
const nameWords = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

function wordKind(words: readonly string[], index: number): AssignmentKind | undefined {
  const word = words[index]!

  if (word === 'key') {
    return index > 0 ? KEY_QUALIFIER_KINDS[words[index - 1]!] : undefined
  }

  return WORD_SUFFIX_KINDS.find(([suffix]) => word.endsWith(suffix))?.[1]
}

/** Which credential a name holds, from its last credential word; none when a meta word follows it. */
function secretKindOf(name: string): AssignmentKind | undefined {
  const words = nameWords(name)

  for (let index = words.length - 1; index >= 0; index -= 1) {
    const kind = wordKind(words, index)

    if (kind) {
      return words.slice(index + 1).some(word => META_WORDS.has(word)) ? undefined : kind
    }
  }

  return undefined
}

// A path or file reference under a token-ish name is configuration, not the secret.
const PATH_VALUE_RE = /^(?:~|\.{1,2})?\/[\w./-]*$|^[A-Za-z]:\\/

/** Whether `value`, assigned to a name of `kind`, is a credential worth hiding. */
function isSecretValue(kind: AssignmentKind, value: string, prose: boolean): boolean {
  if (isPlaceholder(value) || held(value) || value.includes('://')) {
    return false
  }

  if (!STRONG_KINDS.has(kind)) {
    return looksOpaque(value) && !PATH_VALUE_RE.test(value)
  }

  // In running text (`Password: Required`) only a credential-shaped value is one; `password: hunter2` is.
  return value.length >= 4 && (!prose || hasPasswordShape(value))
}

const ASSIGNMENT_RE =
  /(?<![A-Za-z0-9_.-])(["']?)([A-Za-z_][A-Za-z0-9_.-]{0,63})\1([ \t]*([:=])[ \t]*)("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*'|[^\s"'<>;&]+)/g

// Sentence punctuation after an unquoted value is the sentence's, not the value's.
const TRAILING_PUNCTUATION_RE = /[.,:!?)\]}]+$/

const assignments: Rule = (text, mark) =>
  replaceMatches(text, ASSIGNMENT_RE, ([, quote, name, separator, operator, rawValue]) => {
    const kind = secretKindOf(name!)
    const raw = rawValue!
    const open = raw.length >= 2 && (raw[0] === '"' || raw[0] === "'") ? raw[0] : ''
    const tail = open ? '' : (TRAILING_PUNCTUATION_RE.exec(raw)?.[0] ?? '')
    const value = open ? raw.slice(1, -1) : raw.slice(0, raw.length - tail.length)

    // `${TOKEN}` ends in what reads as punctuation; the whole value says it is a placeholder.
    return kind && !isPlaceholder(raw) && isSecretValue(kind, value, operator === ':' && !open)
      ? `${quote}${name}${quote}${separator}${open}${mark(kind)}${open}${tail}`
      : undefined
  })

const RULES: readonly Rule[] = [
  privateKeys,
  jwts,
  prefixedKeys,
  authorization,
  urlUserinfo,
  queryParams,
  connectionStrings,
  assignments
]

/** Replace every credential-like value in `text` with a `«redacted:<label>»` sentinel. */
export function redactSecrets(text: string): Redacted {
  let count = 0

  const mark: Mark = label => {
    count += 1

    return `${SENTINEL_PREFIX}:${label}»`
  }

  return { text: text ? RULES.reduce((value, rule) => rule(value, mark), text) : text, count }
}

/**
 * A URL as an address bar shows it (it may lack a scheme), redacted: the fragment is dropped
 * (OAuth implicit flows put tokens there, and it never changes what the page is), then the
 * userinfo, credential parameters and any token in the path are redacted.
 */
export function redactUrl(url: string): Redacted {
  const hash = url.indexOf('#')

  return redactSecrets(hash < 0 ? url : url.slice(0, hash))
}
