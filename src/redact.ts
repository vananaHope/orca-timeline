// Masks secrets before any transcript text leaves the worker (the Haiku prompt).
import type { Turn } from './protocol.ts'

const MASK = '[REDACTED]'

const PATTERNS: readonly [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, MASK],
  [/\bsk-ant-[A-Za-z0-9_-]{16,}/g, MASK],
  [/\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, MASK],
  [/\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}\b/g, MASK],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, MASK],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, MASK],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, MASK],
  [/\bnpm_[A-Za-z0-9]{30,}/g, MASK],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, MASK],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, `$1 ${MASK}`],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, `$1${MASK}@`],
  [/(aws_secret_access_key\s*[=:]\s*)[A-Za-z0-9/+=]{30,}/gi, `$1${MASK}`]
]

/**
 * Key names that hold a secret, alone or inside a longer name: `password`, `DB_PASSWORD`,
 * `dbPassword`, `x-api-key`, `client_secret`, `Set-Cookie`, `session_id`, ...
 */
const KEY = String.raw`[A-Za-z0-9_.-]*?(?:passw(?:or)?d|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?|cookie|authorization|auth[_-]?(?:token|key)|session[_-]?(?:key|id|token))[A-Za-z0-9_.-]*`

/** One quoted string, in double or single quotes. */
const QUOTED_ITEM = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')`
const NUMBER = String.raw`-?\d+(?:\.\d+)?`

/**
 * The whole value, whatever its length:
 * - quoted, to its closing quote (or the end of the line when a cut lost it);
 * - a list of quoted strings (`["k1", "k2"]`), all of it;
 * - unquoted, to the next space. A comma, semicolon, ampersand, quote or bracket can be part of a
 *   secret value (`abc,def`, `[abc]`, `{abc}`), so the value runs through them.
 * Left as it is: a value masked already (so a quote after it stays); an object or a list of
 * objects or lists (`{"user": ...}`, `[{...}]`), whose own keys are checked one by one and would
 * lose their names if it were masked whole; and a list of numbers (a count such as `[1, 2]`).
 */
const VALUE = String.raw`("(?:[^"\\\n]|\\.)*(?:"|$)|'(?:[^'\\\n]|\\.)*(?:'|$)|\[\s*${QUOTED_ITEM}(?:\s*,\s*${QUOTED_ITEM})*\s*\]?|(?!\[REDACTED\](?:["'\s&#]|$)|\{\s*["'}]|\[\s*[\[{"'\]]|\[\s*${NUMBER}(?:\s*,\s*${NUMBER})*\s*\])\S+)`

/** An auth or cookie header (`Authorization`, `Cookie`, `X-Api-Key`, ...) whose whole value is the secret, in a line or a quoted string. */
const SECRET_HEADER =
  /((?:^|[\s"'])(?:proxy-)?(?:authorization|cookie|set-cookie|x-api-key|x-auth-token)\s*:\s*)([^"'\n]+)/gim

/** `key = value`, `key: value`, `"key": "value"`, `?token=value`, `export KEY=value`. */
const SECRET_ASSIGNMENT = new RegExp(
  String.raw`((?:^|[^A-Za-z0-9_.-])(?:export\s+)?["']?${KEY}["']?\s*[=:]\s*)${VALUE}`,
  'gim'
)

/** A command-line flag named after a secret key, followed by its value. */
const SECRET_FLAG = new RegExp(String.raw`((?:^|\s)--?${KEY}\s+)${VALUE}`, 'gim')

function maskValue(head: string, value: string): string {
  const quote = value[0]
  if (quote === '"' || quote === "'") {
    return `${head}${quote}${MASK}${value.length > 1 && value.endsWith(quote) ? quote : ''}`
  }
  return `${head}${MASK}`
}

/**
 * Query and fragment parameter names whose value is a secret in a URL: signatures, credentials,
 * tokens and keys (`?sig=`, `&X-Amz-Signature=`, `&X-Amz-Credential=`, `#access_token=`, `&key=`).
 */
const SECRET_PARAM_NAME_RE =
  /^(?:[\w.-]*?(?:passw(?:or)?d|passphrase|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|signature|session[_-]?(?:key|id|token)|auth(?!or))[\w.-]*|sig|key|code|jwt|otp|ticket|pwd)$/i

/** `?name=value`, `&name=value`, `#name=value` or `;name=value` in a URL: the value runs to the next `&`, `#` or space. */
const URL_PARAM_RE = /([?&#;])([A-Za-z0-9_.\-[\]]{1,64})=([^&#\s"'<>`)\]]*)/g

/** Masks the value of every URL parameter named after a secret, wherever the URL sits in the text. */
function maskUrlParams(text: string): string {
  return text.replace(URL_PARAM_RE, (whole, sep: string, name: string, value: string) =>
    value && value !== MASK && SECRET_PARAM_NAME_RE.test(name) ? `${sep}${name}=${MASK}` : whole
  )
}

/** Masks every secret in `text`. Run it before any text is cut short: a cut must never expose part of a secret. */
export function redact(text: string): string {
  let out = maskUrlParams(text)
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement)
  out = out.replace(SECRET_HEADER, (_, head: string) => `${head}${MASK}`)
  out = out.replace(SECRET_ASSIGNMENT, (_, head: string, value: string) => maskValue(head, value))
  out = out.replace(SECRET_FLAG, (_, head: string, value: string) => maskValue(head, value))
  return out
}

/** Query and fragment parameter names that carry a secret in a URL: `?token=`, `&sig=`, `#access_token=`. */
const SENSITIVE_PARAM_RE =
  /(passw(?:or)?d|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|cookie|auth(?!or)|session|signature|^sig$|^code$|^key$|^jwt$|^otp$|^ticket$|^nonce$)/i

/**
 * True when a URL holds a secret: user info (`https://user:pass@host`), a parameter named after a
 * secret (`?token=`, `&X-Amz-Signature=`, `#access_token=`), or anything `redact` would mask. Such
 * links are never listed nor copied: a link cannot be shown with part of it masked and still work.
 */
export function isSensitiveUrl(url: string): boolean {
  if (redact(url) !== url) return true
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return true
  }
  if (parsed.username || parsed.password) return true
  const params = [...parsed.searchParams.keys()]
  const hash = parsed.hash.replace(/^#!?\/?/, '')
  if (hash.includes('=')) params.push(...new URLSearchParams(hash.replace(/^[^?]*\?/, '')).keys())
  return params.some((name) => SENSITIVE_PARAM_RE.test(name))
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export type SummaryInput = { title: string; firstPrompt: string | null; turns: readonly Turn[] }

/**
 * The excerpt Haiku reads: the first prompt and the newest turns, long text cut short,
 * tool runs reduced to their names, every secret masked.
 */
export function buildExcerpt(input: SummaryInput, options: { recentTurns?: number; maxChars?: number } = {}): string {
  const recent = options.recentTurns ?? 10
  const maxChars = options.maxChars ?? 12_000
  const lines: string[] = [`Session title: ${clip(redact(input.title), 200)}`]
  if (input.firstPrompt) lines.push('', 'First user prompt:', clip(redact(input.firstPrompt), 1500))
  lines.push('', `Most recent turns (oldest first, ${Math.min(recent, input.turns.length)} of ${input.turns.length}):`)
  for (const turn of input.turns.slice(-recent)) {
    const who = turn.role === 'user' ? 'USER' : 'AGENT'
    const tools = turn.tools.length ? ` [tools: ${turn.tools.slice(0, 8).join(', ')}]` : ''
    const state = turn.state ? ` (${turn.state})` : ''
    lines.push(`- ${who}${state}${tools}: ${clip(redact(turn.text), turn.role === 'user' ? 800 : 600)}`)
  }
  // Each piece was masked before it was cut; the whole is masked again for secrets spanning lines.
  return clip(redact(lines.join('\n')), maxChars)
}
