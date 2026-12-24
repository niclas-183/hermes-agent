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
 *
 * It runs synchronously in main on up to ~200k characters of hostile window
 * text, so every rule is linear: each value and quoted body has an upper
 * bound (sized above any real secret of its kind), and a rule that rejects a
 * match resumes where no work is repeated.
 */

export interface Redacted {
  text: string
  count: number
}

type Mark = (label: string) => string
type Rule = (text: string, mark: Mark) => string

const SENTINEL_PREFIX = '«redacted'
const PATH_TOKEN = `${SENTINEL_PREFIX}:path-token»`
// Labels are short (`query:x-amz-security-token` is the longest), so the bound stops a page full
// of `«redacted:` from making the count rescan to the end of the text from every one of them.
// A link's path token is skipped: `redactLinkTarget` does not count it either.
const SENTINEL_RE = /«redacted:(?!path-token»)[^»«\s]{0,64}»/g

/** How many redacted secrets a string carries (what survives of a redacted read): every
 *  sentinel but a link's path token. */
export const countRedactionSentinels = (text: string) => text.match(SENTINEL_RE)?.length ?? 0

// A value that already holds a sentinel was redacted by an earlier rule (or an earlier run).
const held = (value: string) => value.includes(SENTINEL_PREFIX)

/** A rule's replacement for the text from its match's start up to `end`. */
interface Swap {
  text: string
  end: number
}

/** Replace exactly the match. */
const swap = (match: RegExpExecArray, text: string): Swap => ({ text, end: match.index + match[0].length })

/**
 * `text.replace(re, …)`, except that a rule may replace past its match (`end`), and a rejected
 * match (`undefined`) consumes nothing: the scan resumes at `resume(match)`, by default one
 * character on. A rule whose rejected value could be rescanned from inside passes a later
 * resume point, so no input makes it repeat work.
 */
function replaceMatches(
  text: string,
  re: RegExp,
  replace: (match: RegExpExecArray) => Swap | undefined,
  resume: (match: RegExpExecArray) => number = match => match.index + 1
): string {
  let out = ''
  let last = 0
  re.lastIndex = 0

  for (let match = re.exec(text); match; match = re.exec(text)) {
    const replacement = replace(match)

    if (replacement === undefined) {
      re.lastIndex = resume(match)

      continue
    }

    out += text.slice(last, match.index) + replacement.text
    last = re.lastIndex = replacement.end
  }

  return out + text.slice(last)
}

/** Where the run that sticky `chars` (a starred character class) matches from `from` ends. */
function runEnd(text: string, from: number, chars: RegExp): number {
  chars.lastIndex = from
  chars.exec(text)

  return chars.lastIndex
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
// truncation is redacted to the end, never left half visible. Real labels put one short word
// before `PRIVATE KEY` (`RSA`, `ENCRYPTED`, `OPENSSH`, `PGP`); four of up to 16 are allowed.
// The body alone is unbounded, on purpose: once a header matches, the `$` branch makes the
// match succeed and consume the body, so it is scanned once; a cap would only leave a large
// PGP key visible.
const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN (?:[A-Z0-9]{1,16} ){0,4}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]{1,16} ){0,4}PRIVATE KEY(?: BLOCK)?-----|$)/g
// An age identity is exactly 58 bech32 characters after the `1`.
const AGE_KEY_RE = /(?<![A-Za-z0-9-])AGE-SECRET-KEY-1[0-9A-Z]{20,128}/g

const privateKeys: Rule = (text, mark) =>
  text.replace(PRIVATE_KEY_BLOCK_RE, () => mark('private-key')).replace(AGE_KEY_RE, () => mark('private-key'))

// A base64url JSON header (`eyJ`), then at least a payload segment; signature and JWE parts
// follow (five segments at most). A segment stays under 8 KiB: servers cap a whole header at
// about that, so no JWT sent as a bearer token or cookie has a longer one.
const JWT_RE = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,8192}\.[A-Za-z0-9_=-]{4,8192}(?:\.[A-Za-z0-9_=-]{1,8192}){0,3}/g

const jwts: Rule = (text, mark) => text.replace(JWT_RE, () => mark('jwt'))

interface PrefixRule {
  label: string
  /** A regex source with no capturing group. */
  pattern: string
  /** The prefix also starts ordinary words, so the body must look like a key. */
  check?: (token: string) => boolean
}

/**
 * A subset of agent/redact.py `_PREFIX_PATTERNS` (same bodies), plus its Telegram and Discord
 * shapes. Each open body is capped at 512 characters, several times the longest real key here
 * (OpenAI project keys reach ~170, Anthropic ~110, GitHub fine-grained PATs 93); Google's
 * `ya29.` access tokens are documented up to 2048 bytes. A longer run fails the boundary on
 * the right and is no key.
 */
const PREFIX_RULES: readonly PrefixRule[] = [
  { label: 'anthropic-key', pattern: 'sk-ant-[A-Za-z0-9_-]{20,512}', check: hasOpaqueRun },
  { label: 'context7-key', pattern: 'ctx7sk-[A-Za-z0-9_-]{10,512}' },
  { label: 'api-key', pattern: 'sk-[A-Za-z0-9_-](?:\\.?[A-Za-z0-9_-]){9,512}', check: hasOpaqueRun },
  { label: 'github-token', pattern: 'gh[pousr]_[A-Za-z0-9]{10,512}' },
  { label: 'github-token', pattern: 'github_pat_[A-Za-z0-9_]{10,512}' },
  { label: 'slack-token', pattern: 'xapp-\\d{1,16}-[A-Za-z0-9-]{10,512}' },
  { label: 'slack-token', pattern: 'xox[baprs]-[A-Za-z0-9-]{10,512}' },
  { label: 'google-key', pattern: 'AIza[A-Za-z0-9_-]{30,512}' },
  { label: 'google-key', pattern: 'AQ\\.[A-Za-z0-9_-]{40,512}' },
  { label: 'google-oauth', pattern: 'GOCSPX-[A-Za-z0-9_-]{8,512}' },
  { label: 'google-oauth', pattern: 'ya29\\.(?:[a-z]\\.)?[A-Za-z0-9_-]{20,2048}' },
  { label: 'google-oauth', pattern: '1//0[A-Za-z0-9_-]{20,512}' },
  { label: 'aws-key', pattern: '(?:AKIA|ASIA)[A-Z0-9]{16}' },
  { label: 'stripe-key', pattern: '[sr]k_(?:live|test)_[A-Za-z0-9]{10,512}' },
  { label: 'elevenlabs-key', pattern: 'sk_[A-Za-z0-9_]{10,512}', check: hasOpaqueRun },
  { label: 'sendgrid-key', pattern: 'SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}' },
  { label: 'huggingface-token', pattern: 'hf_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'replicate-token', pattern: 'r8_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'npm-token', pattern: 'npm_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'pypi-token', pattern: 'pypi-[A-Za-z0-9_-]{10,512}', check: hasOpaqueRun },
  { label: 'digitalocean-token', pattern: 'do[op]_v1_[A-Za-z0-9]{10,512}' },
  { label: 'perplexity-key', pattern: 'pplx-[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'fal-key', pattern: 'fal_[A-Za-z0-9_-]{10,512}', check: hasOpaqueRun },
  { label: 'firecrawl-key', pattern: 'fc-[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'browserbase-key', pattern: 'bb_live_[A-Za-z0-9_-]{10,512}' },
  { label: 'agentmail-key', pattern: 'am_(?:org_)?[A-Za-z0-9]{20,512}', check: hasOpaqueRun },
  { label: 'tavily-key', pattern: 'tvly-(?:[A-Za-z0-9]{1,8}-){0,3}[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'exa-key', pattern: 'exa_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'groq-key', pattern: 'gsk_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'matrix-token', pattern: 'syt_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'retaindb-key', pattern: 'retaindb_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'hindsight-key', pattern: 'hsk-[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'mem0-key', pattern: 'mem0_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'byterover-key', pattern: 'brv_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'xai-key', pattern: 'xai-[A-Za-z0-9]{30,512}' },
  { label: 'notion-token', pattern: 'ntn_[A-Za-z0-9]{10,512}', check: hasOpaqueRun },
  { label: 'fireworks-key', pattern: '(?:fw[-_]|fpk_)[A-Za-z0-9]{30,512}' },
  {
    label: 'gitlab-token',
    pattern: 'gl(?:pat|oas|dt|cbt|ptt|ft|imt|agent|soat|ffct|wt)-[A-Za-z0-9_-]{10,512}'
  },
  { label: 'gitlab-token', pattern: 'glrtr?-[A-Za-z0-9_.-]{10,512}' },
  { label: 'gitlab-token', pattern: 'GR1348941[A-Za-z0-9_-]{10,512}' },
  { label: 'grafana-token', pattern: 'glsa_[A-Za-z0-9]{10,512}(?:_[A-Fa-f0-9]{8})?' },
  { label: 'grafana-token', pattern: 'glc_eyJ[A-Za-z0-9+/]{29,512}={0,3}' },
  { label: 'telegram-token', pattern: '(?:bot)?\\d{8,10}:[A-Za-z0-9_-]{30,512}' },
  {
    label: 'discord-token',
    pattern: 'mfa\\.[A-Za-z0-9_-]{84}|[MNO][A-Za-z0-9_-]{22,27}\\.[A-Za-z0-9_-]{6,7}\\.[A-Za-z0-9_-]{27,512}',
    check: hasSnowflakeId
  }
]

// One pass for every prefix: capture group N + 1 says rule N matched (numbered, not named:
// a 45-name `groups` object per match is most of the cost on a page of near-misses). Not
// glued to a word on the left (`backup-sk-…` is an identifier), nor running on into one on
// the right.
const PREFIX_RE = new RegExp(
  `(?<![A-Za-z0-9_-])(?:${PREFIX_RULES.map(({ pattern }) => `(${pattern})`).join('|')})(?![A-Za-z0-9])`,
  'g'
)

const prefixRuleOf = (match: RegExpExecArray) =>
  PREFIX_RULES[match.findIndex((group, index) => index > 0 && group !== undefined) - 1]!

const prefixedKeys: Rule = (text, mark) =>
  replaceMatches(
    text,
    PREFIX_RE,
    match => {
      const rule = prefixRuleOf(match)

      return !rule.check || rule.check(match[0]) ? swap(match, mark(rule.label)) : undefined
    },
    // An opaque run in any key inside a rejected one would be inside it too, so a key that
    // starts within it (`sk-a.sk-b.…`, after a dot) is rejected as well: skip it whole.
    match => (prefixRuleOf(match).check === hasOpaqueRun ? match.index + match[0].length : match.index + 1)
  )

// The scheme word stays readable. The value must look like a credential (with no scheme, a
// token), so `Authorization: Required` is prose (agent/redact_headers.py `_AUTH_HEADER_RE`).
// Values stop at 8 KiB, about what servers accept for a whole header.
const AUTH_HEADER_RE =
  /(?<![A-Za-z0-9_-])((?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?)((?:bearer|basic|token|bot|digest|negotiate)[ \t]+)?([A-Za-z0-9._~+/=:-]{8,8192})/gi
// A bare `Bearer <token>` (agent/redact.py `_BEARER_RESIDUE_RE`): capitalised, 20+ chars.
const BEARER_RE = /(?<![A-Za-z0-9_])(Bearer[ \t]+)([A-Za-z0-9._~+/-]{20,8192}={0,2})/g

function authorizationValue(scheme: string | undefined, value: string): boolean {
  return !isPlaceholder(value) && (scheme ? hasCredentialShape(value) : looksOpaque(value))
}

const authorization: Rule = (text, mark) =>
  replaceMatches(
    replaceMatches(
      text,
      AUTH_HEADER_RE,
      match => {
        const [, head, scheme, value] = match

        return authorizationValue(scheme, value!)
          ? swap(match, `${head}${scheme ?? ''}${mark('authorization')}`)
          : undefined
      },
      // A header inside a rejected value (`authorization:authorization:…`) would have a suffix
      // of that value as its own, which lacks a credential's shape just as well (all but a
      // digit-free hex run, which no real token is): skip it whole.
      match => match.index + match[0].length
    ),
    BEARER_RE,
    match => (hasCredentialShape(match[2]!) ? swap(match, `${match[1]}${mark('bearer-token')}`) : undefined)
  )

// `scheme://user:password@host` (any scheme: web, database, broker), and a bare token as
// the whole userinfo (`https://TOKEN@github.com`). The password runs to the authority's
// LAST `@`, so a raw `p@ss` is not left half visible. A user name stops at 256 characters
// and a password at 1024 (far past real ones and the tokens used as them); a host name is
// at most 253.
const URL_USERINFO_RE =
  /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]{1,30}:\/\/)([^\s/?#@:"'<>]{1,256})(?::([^\s/?#"'<>]{0,1024}))?@(?=[^\s/?#@"'<>]{0,253}[A-Za-z0-9])/g
const BARE_TOKEN_SCHEMES = /^(?:https?|wss?|git|ssh|s?ftps?):\/\/$/i

const urlUserinfo: Rule = (text, mark) =>
  replaceMatches(text, URL_USERINFO_RE, match => {
    const [all, scheme, user, password] = match

    if (held(all)) {
      return undefined
    }

    if (password !== undefined) {
      return isPlaceholder(password) ? undefined : swap(match, `${scheme}${user}:${mark('url-password')}@`)
    }

    return BARE_TOKEN_SCHEMES.test(scheme!) && looksOpaque(user!)
      ? swap(match, `${scheme}${mark('url-token')}@`)
      : undefined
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

// A query or fragment run, then each `name=value` in it (`&` and `;` both separate). A name
// stops at 128 characters (the longest listed is 20) and a value at 8 KiB (presigned
// signatures and session tokens run to a few hundred, servers cap a URL near 8 KiB). The run
// itself is unbounded: every run is replaced, so the scan never revisits one.
const QUERY_RUN_RE = /[?#][^\s"'<>]+/g
const PARAM_RE = /(^|[?#&;])([^=&;#?\s]{1,128})=([^&;#?\s"'<>]{0,8192})/g

/** A URL component percent-decoded, or as written when it is no valid encoding. */
function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

const paramName = (raw: string) => decoded(raw).toLowerCase()

const queryParams: Rule = (text, mark) =>
  text.replace(QUERY_RUN_RE, run =>
    replaceMatches(run, PARAM_RE, match => {
      const [, separator, rawName, value] = match
      const name = paramName(rawName!)

      return SENSITIVE_PARAMS.has(name) && !held(value!) && !isPlaceholder(value!)
        ? swap(match, `${separator}${rawName}=${mark(`query:${name}`)}`)
        : undefined
    })
  )

// ADO/ODBC and Azure connection strings: `Password=…;` may hold spaces, so it runs to the `;`.
// Only inside a `;`-separated string: one before it, or one right after the value. A value
// stops at 1024 characters (an Azure account key is 88), and starts with no space, so the
// spaces after `=` belong to the separator alone and are never tried as value too.
const CONNECTION_FIELD_RE =
  /(^|;)([ \t]*(password|pwd|accountkey|sharedaccesskey)[ \t]*=[ \t]*)([^;\s](?:[^;\r\n]{0,1022}[^;\s])?)/gim
const FIELD_END_RE = /[ \t]*;/y

const connectionStrings: Rule = (text, mark) =>
  replaceMatches(text, CONNECTION_FIELD_RE, match => {
    const [all, lead, head, field, value] = match
    FIELD_END_RE.lastIndex = match.index + all.length
    const inString = lead === ';' || FIELD_END_RE.test(text)

    if (!inString || held(value!) || isPlaceholder(value!)) {
      return undefined
    }

    return swap(match, `${lead}${head}${mark(/key$/i.test(field!) ? 'connection-key' : 'connection-password')}`)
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

// Every credential word above holds one of these; most names hold none and skip the split.
const CREDENTIAL_WORD_RE = /pass|secret|key|token/i

/** Which credential a name holds, from its last credential word; none when a meta word follows it. */
function secretKindOf(name: string): AssignmentKind | undefined {
  if (!CREDENTIAL_WORD_RE.test(name)) {
    return undefined
  }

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

// The name and separator alone. Only a credential name has its value read, so a page of
// `a:a:a:…` never scans a value at all.
const ASSIGNMENT_NAME_RE = /(?<![A-Za-z0-9_.-])(["']?)([A-Za-z_][A-Za-z0-9_.-]{0,63})\1([ \t]*([:=])[ \t]*)/g

// A quoted value (a body over 1024 characters is no password or API key, and the PEM and JWT
// rules already took the long ones), or a bare run to the next space, delimiter or sentinel,
// read 64 characters deep. `token:token:…` puts a credential name in every bare value, so
// the depth bounds the work per name; a bare value is judged by those 64 characters (more
// than any key needs to show its shape) and, once judged a secret, replaced to its end.
const BARE_VALUE_DEPTH = 64
const ASSIGNED_VALUE_RE = new RegExp(
  String.raw`"((?:[^"\\\r\n]|\\.){0,1024})"|'([^'\r\n]{0,1024})'|[^\s"'<>;&«]{1,${BARE_VALUE_DEPTH}}`,
  'y'
)
const BARE_VALUE_RUN_RE = /[^\s"'<>;&«]*/y

// Sentence punctuation after an unquoted value is the sentence's, not the value's.
const isTrailingPunctuation = (char: string) => '.,:!?)]}'.includes(char)

/** Where `text[start, end)` ends once its trailing sentence punctuation is left out. */
function withoutTrailingPunctuation(text: string, start: number, end: number): number {
  while (end > start && isTrailingPunctuation(text[end - 1]!)) {
    end -= 1
  }

  return end
}

/** The redaction of one bare value after `head`, or none: its window is `raw`. */
function bareAssignment(
  text: string,
  head: string,
  start: number,
  raw: string,
  kind: AssignmentKind,
  prose: boolean,
  mark: Mark
): Swap | undefined {
  const deep = raw.length === BARE_VALUE_DEPTH
  const value = deep ? raw : raw.slice(0, withoutTrailingPunctuation(raw, 0, raw.length))

  // `${TOKEN}` ends in what reads as punctuation; the whole value says it is a placeholder.
  if (isPlaceholder(raw) || !isSecretValue(kind, value, prose)) {
    return undefined
  }

  const end = deep ? runEnd(text, start + raw.length, BARE_VALUE_RUN_RE) : start + raw.length

  return { text: `${head}${mark(kind)}`, end: withoutTrailingPunctuation(text, start, end) }
}

const assignments: Rule = (text, mark) => {
  // A page repeats its names; splitting each one again is most of the cost on `token:token:…`.
  const kinds = new Map<string, AssignmentKind | undefined>()

  const kindOf = (name: string) => {
    if (!kinds.has(name)) {
      kinds.set(name, secretKindOf(name))
    }

    return kinds.get(name)
  }

  return replaceMatches(
    text,
    ASSIGNMENT_NAME_RE,
    match => {
      const [head, , name, , operator] = match
      const kind = kindOf(name!)

      if (!kind) {
        return undefined
      }

      const start = match.index + head.length
      ASSIGNED_VALUE_RE.lastIndex = start
      const value = ASSIGNED_VALUE_RE.exec(text)

      if (!value) {
        return undefined
      }

      const [raw, doubleQuoted, singleQuoted] = value
      const quoted = doubleQuoted ?? singleQuoted

      if (quoted === undefined) {
        return bareAssignment(text, head, start, raw, kind, operator === ':', mark)
      }

      return !isPlaceholder(raw) && isSecretValue(kind, quoted, false)
        ? { text: `${head}${raw[0]}${mark(kind)}${raw[0]}`, end: start + raw.length }
        : undefined
    },
    // After the name, not one character on: `Token: Password: hunter2` still finds the password.
    ({ index, 1: quote, 2: name }) => index + quote!.length + name!.length
  )
}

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
 * (OAuth implicit flows put tokens there, and it never changes what the page is), then
 * `redactSecrets` hides a userinfo password or token, each credential-named query parameter,
 * and any value with a credential's own shape (a vendor-prefixed key, a JWT) wherever it
 * stands, the path included. Any other path segment stays as shown.
 */
export function redactUrl(url: string): Redacted {
  const hash = url.indexOf('#')

  return redactSecrets(hash < 0 ? url : url.slice(0, hash))
}

// One word of a path segment people read: a CamelCase or lowercase word of up to four humps
// (`NousResearch`, `XMLHttpRequest`), a word with a short number (`amd64`), or a number.
// A random token switches case and digits too often inside one run to match.
const READABLE_WORD = /^(?:\p{Lu}{0,8}\p{Ll}*(?:\p{Lu}\p{Ll}{2,}){0,3}|\p{Ll}{1,12}\d{1,4}|\d{1,8})$/u

/**
 * Readable words joined by `-`, `_`, `.` or `~` (`release-2024`, `report-2024.pdf`). looksOpaque
 * alone would hide these, since a CamelCase name or a word beside a year has a credential's shape.
 */
function readablePathSegment(segment: string): boolean {
  return segment.split(/[-_.~]/).every(word => word.length <= 32 && READABLE_WORD.test(word))
}

// What comes before a link's path: an optional scheme and the host after `//`, or a scheme alone. That one
// must be lower-case letters: `Xk3pQ9…:rest` could be a token, and is then checked as a segment.
const BEFORE_PATH = /^(?:[A-Za-z][A-Za-z\d+.-]*:)?\/\/[^/]*|^[a-z]+:/

// YouTube's public ids: without them a link does not say which video or channel it opens. Both are judged on
// the link as written, never decoded or normalised, so only a plain one on exactly these hosts qualifies, with
// nothing between host and path (userinfo, a port, a trailing dot). `/shorts/`, `/live/` and `youtu.be/` need
// nothing here: an id of 11 characters is too short to look opaque.
const YOUTUBE = String.raw`^https?:\/\/(?:(?:www|m|music)\.)?youtube\.com`
const YOUTUBE_WATCH = new RegExp(String.raw`${YOUTUBE}\/watch\?([^#]*)`)
const YOUTUBE_CHANNEL = new RegExp(String.raw`${YOUTUBE}\/channel\/UC[A-Za-z0-9_-]{22}(?=\/|$)`)

/** The `?v=<id>` of a YouTube watch link, or ''. A second `v`, however written, leaves open which one counts: none. */
function watchedVideo(url: string): string {
  const videos = YOUTUBE_WATCH.exec(url)?.[1]!.split('&').filter(param => decoded(param.split('=', 1)[0]!) === 'v') ?? []

  return videos.length === 1 && /^v=[A-Za-z0-9_-]{11}$/.test(videos[0]!) ? `?${videos[0]}` : ''
}

/**
 * A hyperlink target read from a page (an absolute http(s) URL), or the page's own address where the
 * address bar shows only its host, as the model may see it. Unlike what the bar shows, which the
 * user sees too, these are built by the site and may be on nobody's screen, so they lose more:
 * - the query and the fragment, whole: any parameter can carry a token (`state`, `ticket`,
 *   `otp`, `#access_token`), and the path alone says which page a link opens. The one exception is
 *   the video of a YouTube watch link (`watchedVideo`);
 * - each path segment that looks opaque (a 16+ hex run, or 12+ characters with a credential's
 *   shape: `/reset/9f86d0…`, `/invite/Xk3pQ9vLmN2r`), which becomes `«redacted:path-token»`,
 *   the path counterpart of `url-token`;
 * - and whatever `redactSecrets` finds in the rest (userinfo, vendor keys, JWTs).
 * A segment made only of readable words stays (`readablePathSegment`), and so does a YouTube
 * channel's id. A link with no `//` has no host: everything after its scheme, if it has one, is
 * path (`/<token>`, `token/rest`, `mailto:…`).
 * The count is only what `redactSecrets` found. A dropped query or fragment is not counted: it
 * goes whether or not it held a secret, so counting it would report secrets on every `?page=2`.
 * Nor, likewise, is a path token: an opaque segment is hidden because it might be a token, not
 * because it is one.
 */
export function redactLinkTarget(url: string): Redacted {
  const cut = url.search(/[?#]/)
  const { text, count } = redactSecrets(cut < 0 ? url : url.slice(0, cut))
  // A channel's id counts as what comes before the path. Redacting changed none of it: that would have left a sentinel.
  const pathStart = (YOUTUBE_CHANNEL.exec(text) ?? BEFORE_PATH.exec(text))?.[0].length ?? 0

  const path = text
    .slice(pathStart)
    .split('/')
    .map(segment => {
      const plain = decoded(segment)

      return held(segment) || !looksOpaque(plain) || readablePathSegment(plain) ? segment : PATH_TOKEN
    })

  return { text: text.slice(0, pathStart) + path.join('/') + watchedVideo(url), count }
}
