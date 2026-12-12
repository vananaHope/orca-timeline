// Runs the `orca` CLI read-only: a verified absolute executable, no shell, a fixed list of read
// commands, values joined to their flags, short timeouts, bounded output, a short cache.
import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { CommandError, pathEntries } from './exec.ts'

export const ORCA_TIMEOUT_MS = 8000
export const ORCA_MAX_OUTPUT_BYTES = 2 * 1024 * 1024
/** How long an answer is reused: a panel redraw and the status bar ask for the same lists. */
export const ORCA_CACHE_MS = 15_000

/** Runs `orca` with these arguments and resolves with its stdout; tests pass a fake. */
export type OrcaRunner = (args: readonly string[]) => Promise<string>

/**
 * The only `orca` commands this plugin runs. Each reads; none sends, sets, comments, closes or
 * opens anything. `bot chats open`, `bot item set`, `orchestration send` and the like are refused.
 */
const READ_COMMANDS: readonly (readonly string[])[] = [
  ['bot', 'list'],
  ['bot', 'chats'],
  ['bot', 'item', 'list'],
  ['bot', 'item', 'show'],
  ['bot', 'work', 'list']
]

/** Flags a read command may carry, always as one `--flag=value` argument (or alone, for switches). */
const VALUE_FLAGS = new Set(['--bot', '--id', '--chat', '--status', '--limit', '--cursor'])
const SWITCHES = new Set(['--json', '--all'])

/**
 * Environment that would point the CLI at another Orca (a paired server) or at the chat or terminal
 * that started Orca: dropped, so it always reads this computer's own bots as the person.
 */
const DROPPED_ENV =
  /^(ORCA_ENVIRONMENT|ORCA_PAIRING_CODE|ORCA_REMOTE_PAIRING|ORCA_TERMINAL_HANDLE|ORCA_AGENT_SESSION_ID|ORCA_AGENT_SESSION_SPAWN_TOKEN|ORCA_STRUCTURED_SESSION)$/i

/** A value safe to pass after `=`: no control characters, never read as another flag. */
export function safeValue(value: string): boolean {
  return value.length > 0 && value.length <= 200 && !/^-/.test(value) && !/[\u0000-\u001f\u007f]/.test(value)
}

/**
 * The arguments of a read command, checked: one of `READ_COMMANDS`, then only known flags, each
 * value joined to its flag (`--bot=<name>`), so no value is ever read as an option of its own.
 * Throws on anything else.
 */
export function readOnlyArgs(command: readonly string[], flags: Record<string, string | true>): string[] {
  const known = READ_COMMANDS.some((c) => c.length === command.length && c.every((word, i) => word === command[i]))
  if (!known) throw new CommandError(`orca ${command.join(' ')} is not a read-only command`, 'not_permitted')
  const out = [...command]
  for (const [flag, value] of Object.entries(flags)) {
    if (value === true) {
      if (!SWITCHES.has(flag)) throw new CommandError(`unknown switch ${flag}`, 'invalid_params')
      out.push(flag)
      continue
    }
    if (!VALUE_FLAGS.has(flag) || !safeValue(value)) throw new CommandError(`bad value for ${flag}`, 'invalid_params')
    out.push(`${flag}=${value}`)
  }
  if (!out.includes('--json')) out.push('--json')
  return out
}

type ResolveOptions = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  isFile?: (candidate: string) => boolean
}

function defaultIsFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

/** Orca's own install folders, which a GUI app's PATH may lack: looked at before PATH. */
function orcaDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string[] {
  if (platform === 'win32') {
    return [
      env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin') : '',
      home ? win32.join(home, 'AppData', 'Local', 'Programs', 'orca', 'resources', 'bin') : '',
      env.ProgramFiles ? win32.join(env.ProgramFiles, 'orca', 'resources', 'bin') : ''
    ].filter(Boolean)
  }
  const mac =
    platform === 'darwin'
      ? [
          '/Applications/Orca.app/Contents/Resources/bin',
          home ? posix.join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin') : ''
        ]
      : []
  return [
    ...mac,
    home ? posix.join(home, '.local', 'bin') : '',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin'
  ].filter(Boolean)
}

/**
 * A path absolute on its own: on Windows only a drive path (`C:\\…`) or a UNC share
 * (`\\\\server\\share\\…`), never a rooted path (`\\tools`) that depends on the current drive.
 */
export function fullyAbsolute(path: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return posix.isAbsolute(path)
  return /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]{2}[^\\/?.]+[\\/][^\\/]+/.test(path)
}

/**
 * The absolute path of `orca`. On Windows only a real `orca.exe` (never a `.cmd` shim, which would
 * need a shell); elsewhere an absolute executable file. `SESSION_TIMELINE_ORCA` (or Orca's own
 * `ORCA_CLI_COMMAND`) may name one, absolute only.
 */
export function resolveOrca(options: ResolveOptions = {}): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.home ?? env.USERPROFILE ?? env.HOME ?? homedir()
  const isFile = options.isFile ?? defaultIsFile
  const api = platform === 'win32' ? win32 : posix
  for (const configured of [env.SESSION_TIMELINE_ORCA?.trim(), env.ORCA_CLI_COMMAND?.trim()]) {
    if (!configured) continue
    if (
      fullyAbsolute(configured, platform) &&
      isFile(configured) &&
      (platform !== 'win32' || /\.exe$/i.test(configured))
    )
      return configured
  }
  const name = platform === 'win32' ? 'orca.exe' : 'orca'
  const seen = new Set<string>()
  for (const dir of [...orcaDirs(env, platform, home), ...pathEntries(env, platform)]) {
    if (!fullyAbsolute(dir, platform)) continue
    const key = platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    const candidate = api.join(dir, name)
    if (isFile(candidate)) return candidate
  }
  throw new CommandError('orca CLI not found in the Orca install folder or on PATH', 'unavailable')
}

/** The child environment: the worker's, with Orca's folders on one merged `Path`/`PATH`, and no remote or caller context. */
export function orcaEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = env.USERPROFILE ?? env.HOME ?? homedir()
): NodeJS.ProcessEnv {
  const sep = platform === 'win32' ? ';' : ':'
  const pathKey = platform === 'win32' ? (Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'Path') : 'PATH'
  const dirs: string[] = []
  const seen = new Set<string>()
  for (const dir of [...pathEntries(env, platform), ...orcaDirs(env, platform, home)]) {
    const key = platform === 'win32' ? dir.toLowerCase() : dir
    if (!dir || seen.has(key)) continue
    seen.add(key)
    dirs.push(dir)
  }
  const next: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (platform === 'win32' && key.toLowerCase() === 'path') continue
    if (DROPPED_ENV.test(key)) continue
    next[key] = value
  }
  next[pathKey] = dirs.join(sep)
  return next
}

/** How `orca` runs: no shell, no window, killed after `ORCA_TIMEOUT_MS`, at most `ORCA_MAX_OUTPUT_BYTES` read. */
export function orcaExecOptions(env: NodeJS.ProcessEnv = process.env) {
  return {
    env: orcaEnv(env),
    timeout: ORCA_TIMEOUT_MS,
    maxBuffer: ORCA_MAX_OUTPUT_BYTES,
    windowsHide: true,
    shell: false,
    encoding: 'utf8' as const
  }
}

/** `orca <args>`: no shell, hidden window, killed after `ORCA_TIMEOUT_MS`, at most `ORCA_MAX_OUTPUT_BYTES`. */
export const runOrca: OrcaRunner = (args) =>
  new Promise<string>((resolve, reject) => {
    let executable: string
    try {
      executable = resolveOrca()
    } catch (error) {
      reject(error)
      return
    }
    execFile(executable, [...args], orcaExecOptions(), (error, stdout, stderr) => {
      try {
        resolve(runOutput(error, stdout, stderr))
      } catch (failed) {
        reject(failed)
      }
    })
  })

/**
 * The output of a finished run, only when it exited with 0: a run that failed is an error even
 * when it printed a whole `ok: true` envelope. Its reason is one of a few fixed sentences (with the
 * CLI's error code, when it printed one): never its standard error or output, which may name local
 * paths, arguments or what a bot said.
 */
export function runOutput(error: Error | null, stdout: unknown, _stderr?: unknown): string {
  if (!error) return typeof stdout === 'string' ? stdout : String(stdout ?? '')
  const e = error as NodeJS.ErrnoException & { killed?: boolean }
  const reason = e.killed ? 'orca timed out' : (envelopeError(stdout) ?? failureReason(e))
  throw new CommandError(reason, e.code === 'ENOENT' ? 'unavailable' : 'action_failed')
}

/** Why a run failed, from its error alone. */
function failureReason(e: NodeJS.ErrnoException): string {
  if (e.code === 'ENOENT') return 'orca CLI not found'
  if (/maxBuffer/i.test(e.message)) return 'orca printed too much'
  return 'orca failed'
}

/** An error code safe to show: a short word such as `not_found`, nothing else. */
function safeCode(code: unknown): string | null {
  return typeof code === 'string' && /^[A-Za-z][\w.-]{0,39}$/.test(code) ? code : null
}

/** `orca failed (not_found)`: the fixed sentence for a failed run, with the CLI's code when safe. */
function failed(code: unknown): string {
  const safe = safeCode(code)
  return safe ? `orca failed (${safe})` : 'orca failed'
}

/** The reason a failed run printed in its JSON error envelope, as a fixed sentence, or null. */
export function envelopeError(stdout: unknown): string | null {
  if (typeof stdout !== 'string' || !stdout.trim().startsWith('{')) return null
  try {
    parseEnvelope(stdout)
    return 'orca failed'
  } catch (error) {
    return error instanceof CommandError ? cliNotice(error) : 'orca failed'
  }
}

/** The sentences a failed `orca` run may show the person: fixed, with no output, path or argument. */
const SHOWN_FAILURES = new Set([
  'orca CLI not found',
  'orca CLI not available',
  'orca CLI not found in the Orca install folder or on PATH',
  'orca timed out',
  'orca printed too much',
  'orca printed no JSON',
  'orca printed no JSON object',
  'orca failed'
])

/**
 * What the panel may show of an `orca` failure: one of `SHOWN_FAILURES` or `orca failed (<code>)`,
 * and `orca failed` for anything else (a refused argument, an unexpected error, raw output).
 */
export function cliNotice(error: unknown): string {
  const text = error instanceof Error ? error.message : ''
  if (SHOWN_FAILURES.has(text) || /^orca failed \([A-Za-z][\w.-]{0,39}\)$/.test(text)) return text
  return 'orca failed'
}

/** An `orca … --json` answer: its `result`, or the CLI's own error. */
export function parseEnvelope(stdout: string): unknown {
  if (Buffer.byteLength(stdout, 'utf8') > ORCA_MAX_OUTPUT_BYTES)
    throw new CommandError('orca printed too much', 'action_failed')
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new CommandError('orca printed no JSON', 'action_failed')
  }
  const envelope =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  if (!envelope) throw new CommandError('orca printed no JSON object', 'action_failed')
  if (envelope.ok === false) {
    // Only the code: the CLI's message may name paths, arguments or a bot's words.
    const error = envelope.error as { code?: unknown } | string | undefined
    throw new CommandError(failed(typeof error === 'object' ? error?.code : null), 'action_failed')
  }
  return envelope.result ?? null
}

/**
 * Read commands, each answer kept `ttlMs` and one run per command at a time: a second ask while the
 * first runs gets the same answer.
 */
export class OrcaReader {
  private readonly runner: OrcaRunner
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>()

  constructor(runner: OrcaRunner, now: () => number = Date.now, ttlMs = ORCA_CACHE_MS) {
    this.runner = runner
    this.now = now
    this.ttlMs = ttlMs
  }

  read(command: readonly string[], flags: Record<string, string | true> = {}, fresh = false): Promise<unknown> {
    const args = readOnlyArgs(command, flags)
    const key = JSON.stringify(args)
    const now = this.now()
    const hit = this.cache.get(key)
    if (hit && !fresh && now - hit.at <= this.ttlMs && now >= hit.at) return hit.value
    const value = this.runner(args).then(parseEnvelope)
    this.cache.set(key, { at: now, value })
    // A failure is not kept: the next ask runs again.
    value.catch(() => {
      if (this.cache.get(key)?.value === value) this.cache.delete(key)
    })
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value!)
    return value
  }

  clear(): void {
    this.cache.clear()
  }
}
