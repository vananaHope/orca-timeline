// Commits made in a workspace while a session ran: a bounded, read-only `git log` run without a
// shell, from a verified absolute `git`, only in a workspace that is itself a Git checkout.
import { execFile } from 'node:child_process'
import { lstatSync, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { CommandError, pathEntries } from './exec.ts'
import { hasUntrustedLink, pathApi } from './paths.ts'
import type { CommitRef } from './protocol.ts'

/** Commits one listing returns at most, newest first. */
export const MAX_COMMITS = 50
export const GIT_TIMEOUT_MS = 5000
/** Most bytes of `git log` output read; more fails the run instead of growing memory. */
export const GIT_MAX_OUTPUT_BYTES = 1024 * 1024
const MAX_SUBJECT_CHARS = 300

/** Runs `git <args>` in `cwd` and resolves with its stdout. Tests inject a fake. */
export type GitRunner = (args: readonly string[], cwd: string) => Promise<string>

type ResolveOptions = { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; isFile?: (p: string) => boolean }

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

/** The absolute path of `git` on PATH (`git.exe` on Windows: never a `.cmd` shim, which would need a shell). */
export function resolveGit(options: ResolveOptions = {}): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const check = options.isFile ?? isFile
  const api = platform === 'win32' ? win32 : posix
  const name = platform === 'win32' ? 'git.exe' : 'git'
  const extra = platform === 'win32' ? [] : ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']
  const found = [...pathEntries(env, platform), ...extra]
    .filter((dir) => api.isAbsolute(dir))
    .map((dir) => api.join(dir, name))
    .find((candidate) => check(candidate))
  if (!found) throw new CommandError('git not found on PATH', 'unavailable')
  return found
}

/** `git` itself: no prompts, no optional locks, no pager; killed after `GIT_TIMEOUT_MS`. */
export const runGit: GitRunner = (args, cwd) =>
  new Promise<string>((resolve, reject) => {
    let executable: string
    try {
      executable = resolveGit()
    } catch (error) {
      reject(error)
      return
    }
    execFile(
      executable,
      [...args],
      {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', LC_ALL: 'C' },
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_OUTPUT_BYTES,
        windowsHide: true,
        encoding: 'utf8'
      },
      (error, stdout) =>
        error ? reject(new CommandError(`git failed: ${error.message.split('\n')[0]}`)) : resolve(stdout)
    )
  })

/**
 * True when `workspacePath` is the top of a Git checkout the worker may read: a `.git` folder or
 * file (a worktree) right inside it, no symbolic link or junction anywhere along either path.
 */
export function isGitCheckout(workspacePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (hasUntrustedLink(workspacePath, platform)) return false
    const dotGit = lstatSync(pathApi(platform).join(workspacePath, '.git'))
    return !dotGit.isSymbolicLink() && (dotGit.isDirectory() || dotGit.isFile())
  } catch {
    return false
  }
}

const RECORD = '\x1e'
const FIELD = '\x1f'

/** The `git log` arguments: commits in `[from, to]` (epoch ms), newest first, with the files each changed. */
export function gitLogArgs(from: number, to: number, max = MAX_COMMITS): string[] {
  return [
    // Nothing the repository configures runs: no fsmonitor hook, no signature check, no external diff.
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.quotepath=off',
    '-c',
    'log.showSignature=false',
    'log',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    `--since=@${Math.floor(from / 1000)}`,
    `--until=@${Math.ceil(to / 1000)}`,
    `--max-count=${max}`,
    `--format=${RECORD}%H${FIELD}%h${FIELD}%ct${FIELD}%s`,
    '--name-only'
  ]
}

/** Commits from `git log` output in the `gitLogArgs` format. */
export function parseGitLog(stdout: string): CommitRef[] {
  const out: CommitRef[] = []
  for (const record of stdout.split(RECORD)) {
    const [head, ...rest] = record.split('\n')
    const fields = (head ?? '').split(FIELD)
    if (fields.length < 4) continue
    const [hash, short, time, ...subject] = fields
    if (!/^[0-9a-f]{7,64}$/i.test(hash ?? '')) continue
    const text = subject.join(FIELD).trim()
    out.push({
      hash: hash!,
      short: short || hash!.slice(0, 7),
      subject: text.length > MAX_SUBJECT_CHARS ? `${text.slice(0, MAX_SUBJECT_CHARS - 1)}…` : text,
      at: Number(time) * 1000 || 0,
      files: rest.filter((line) => line.trim()).length
    })
  }
  return out.slice(0, MAX_COMMITS)
}

/** Commits of `[from, to]` in the workspace, or none when it is no readable Git checkout or git fails. */
export async function sessionCommits(
  workspacePath: string,
  from: number,
  to: number,
  runner: GitRunner = runGit,
  platform: NodeJS.Platform = process.platform
): Promise<{ git: boolean; commits: CommitRef[] }> {
  if (!(to > from) || !isGitCheckout(workspacePath, platform)) return { git: false, commits: [] }
  try {
    return { git: true, commits: parseGitLog(await runner(gitLogArgs(from, to), workspacePath)) }
  } catch {
    return { git: true, commits: [] }
  }
}
