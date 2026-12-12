// Finds and runs the `claude` CLI safely: an absolute, verified executable, no shell, the prompt on stdin.
import { execFile } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { posix, win32 } from 'node:path'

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

function pathKeys(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform !== 'win32') return ['PATH']
  const keys = Object.keys(env).filter((key) => key.toLowerCase() === 'path')
  return keys.length ? keys : ['PATH']
}

function dedupe(dirs: readonly string[], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const dir of dirs) {
    if (!dir) continue
    const key = platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    out.push(dir)
  }
  return out
}

export function pathEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const sep = platform === 'win32' ? ';' : ':'
  return dedupe(
    pathKeys(env, platform).flatMap((key) => (env[key] ?? '').split(sep)),
    platform
  )
}

/** Install folders of the claude CLI that a GUI app's PATH often lacks. */
function extraDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string[] {
  if (platform === 'win32') {
    return dedupe(
      [
        home ? win32.join(home, '.local', 'bin') : '',
        env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Programs', 'claude') : '',
        home ? win32.join(home, '.claude', 'local') : ''
      ],
      platform
    )
  }
  return dedupe(
    [
      home ? posix.join(home, '.local', 'bin') : '',
      home ? posix.join(home, '.claude', 'local') : '',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin'
    ],
    platform
  )
}

/** The child environment: the caller's, with the claude install folders on one merged `Path`/`PATH`. */
export function buildEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = env.USERPROFILE ?? env.HOME ?? homedir()
): NodeJS.ProcessEnv {
  const keys = pathKeys(env, platform)
  const sep = platform === 'win32' ? ';' : ':'
  const merged = dedupe([...pathEntries(env, platform), ...extraDirs(env, platform, home)], platform).join(sep)
  const next: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (platform === 'win32' && key.toLowerCase() === 'path') continue
    next[key] = value
  }
  next[keys[0]!] = merged
  return next
}

export class CommandError extends Error {
  readonly code: string
  constructor(message: string, code = 'action_failed') {
    super(message)
    this.name = 'CommandError'
    this.code = code
  }
}

/**
 * The absolute path of `claude`. On Windows only a real `claude.exe` is accepted (never a `.cmd`
 * shim, which `execFile` would need a shell for); elsewhere an absolute executable file.
 */
export function resolveClaude(options: ResolveOptions = {}): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.home ?? env.USERPROFILE ?? env.HOME ?? homedir()
  const isFile = options.isFile ?? defaultIsFile
  const api = platform === 'win32' ? win32 : posix
  const configured = env.SESSION_TIMELINE_CLAUDE?.trim()
  if (configured) {
    const ok = api.isAbsolute(configured) && isFile(configured) && (platform !== 'win32' || /\.exe$/i.test(configured))
    if (ok) return configured
  }
  const name = platform === 'win32' ? 'claude.exe' : 'claude'
  const dirs = dedupe([...pathEntries(env, platform), ...extraDirs(env, platform, home)], platform)
  const found = dirs
    .filter((dir) => api.isAbsolute(dir))
    .map((dir) => api.join(dir, name))
    .find((candidate) => isFile(candidate))
  if (!found) throw new CommandError('claude CLI not found on PATH or in ~/.local/bin', 'unavailable')
  return found
}

/** Runs a prompt through the given Claude model and resolves with its stdout. */
export type ClaudeRunner = (prompt: string, options: { model: string; signal?: AbortSignal }) => Promise<string>

export const SUMMARY_TIMEOUT_MS = 120_000

/** `claude -p --model <model>`: prompt on stdin, no tools, no MCP, no saved session, run in a scratch folder. */
export const runClaude: ClaudeRunner = (prompt, { model, signal }) =>
  new Promise<string>((resolve, reject) => {
    let executable: string
    try {
      executable = resolveClaude()
    } catch (error) {
      reject(error)
      return
    }
    // A scratch cwd keeps the project's CLAUDE.md out of the prompt and the run out of its transcripts.
    const cwd = (process.platform === 'win32' ? win32 : posix).join(tmpdir(), 'session-timeline-summary')
    try {
      mkdirSync(cwd, { recursive: true })
    } catch {
      // execFile reports a missing cwd
    }
    const args = [
      '-p',
      '--model',
      model,
      '--output-format',
      'text',
      '--no-session-persistence',
      '--strict-mcp-config',
      '--tools',
      ''
    ]
    const child = execFile(
      executable,
      args,
      {
        cwd,
        env: buildEnv(),
        timeout: SUMMARY_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        signal,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        const e = error as NodeJS.ErrnoException & { killed?: boolean }
        const reason = e.killed
          ? 'claude timed out'
          : e.code === 'ENOENT'
            ? 'claude CLI not found'
            : (stderr.trim().split('\n')[0] ?? e.message)
        reject(new CommandError(reason || 'claude failed'))
      }
    )
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(prompt)
  })
