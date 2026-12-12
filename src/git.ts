// Commits made in a workspace while a session ran: a bounded, read-only `git log` run without a
// shell, from a verified absolute `git`, only in a workspace that is itself a Git checkout.
import { execFile } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { CommandError, pathEntries } from './exec.ts'
import { hasUntrustedLink, pathApi, samePath } from './paths.ts'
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

/**
 * Environment variables that point `git` at another repository, index, object store or config, or
 * make it run something: none of them reaches the worker's `git`, so the workspace alone decides.
 */
const GIT_ENV_RE =
  /^(GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_NOSYSTEM|EXEC_PATH|EXTERNAL_DIFF|DIFF_OPTS|PAGER|EDITOR|SSH|SSH_COMMAND|ASKPASS|PROXY_COMMAND|REPLACE_REF_BASE|GRAFT_FILE|SHALLOW_FILE|TRACE\w*|REDIRECT_\w+|ATTR_SOURCE|NO_REPLACE_OBJECTS)|SSH_ASKPASS|PAGER|EDITOR|VISUAL|LESS|LESSOPEN|LESSCLOSE)$/i

/** The environment the worker's `git` runs with: the worker's own, without `GIT_ENV_RE`, prompts and pagers off. */
export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) if (!GIT_ENV_RE.test(key)) out[key] = value
  return {
    ...out,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    LC_ALL: 'C'
  }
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
        env: gitEnv(),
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

/** The path with system links such as `/tmp` → `/private/tmp` resolved, or itself when it cannot be. */
function realPath(p: string): string {
  try {
    return realpathSync.native(p)
  } catch {
    return p
  }
}

/** `git rev-parse` arguments that name the checkout `git` really works in: its top folder and its Git folder. */
export const GIT_TOPLEVEL_ARGS = [
  '-c',
  'core.fsmonitor=false',
  'rev-parse',
  '--path-format=absolute',
  '--show-toplevel',
  '--git-dir'
] as const

/**
 * True when `git rev-parse` says `git` works in the workspace itself: its top folder is the
 * workspace (not a parent repository), and its Git folder is the workspace's `.git`, or, for a
 * worktree, the folder that `.git` file points to, which points back at this `.git`.
 */
export function confirmsCheckout(
  stdout: string,
  workspacePath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const [top, gitDir] = stdout.split(/\r?\n/).map((l) => l.trim())
  if (!top || !gitDir) return false
  if (!samePath(top, workspacePath, platform) && !samePath(top, realPath(workspacePath), platform)) return false
  const path = pathApi(platform)
  const dotGit = path.join(workspacePath, '.git')
  if (samePath(gitDir, dotGit, platform) || samePath(gitDir, realPath(dotGit), platform)) return true
  try {
    const stat = lstatSync(dotGit)
    if (!stat.isFile()) return false
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim()
    if (!pointer || !samePath(path.resolve(workspacePath, pointer), gitDir, platform)) return false
    if (hasUntrustedLink(gitDir, platform)) return false
    // A linked worktree's Git folder names its checkout's `.git` back (`<gitdir>/gitdir`).
    const back = readFileSync(path.join(gitDir, 'gitdir'), 'utf8').trim()
    return samePath(path.resolve(gitDir, back), dotGit, platform)
  } catch {
    return false
  }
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
    // The repository git finds from the workspace must be the workspace's own, not a parent's or one elsewhere.
    if (!confirmsCheckout(await runner([...GIT_TOPLEVEL_ARGS], workspacePath), workspacePath, platform)) {
      return { git: false, commits: [] }
    }
    return { git: true, commits: parseGitLog(await runner(gitLogArgs(from, to), workspacePath)) }
  } catch {
    return { git: true, commits: [] }
  }
}

/**
 * The `git log` arguments that find a pull request's squash or merge commit by its `(#n)` subject,
 * on any branch the checkout knows (`--all`), newest first: one commit at most.
 */
export function mergeCommitArgs(number: number): string[] {
  if (!Number.isInteger(number) || number < 1 || number > 9_999_999) throw new Error('bad pull request number')
  return [
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.quotepath=off',
    '-c',
    'log.showSignature=false',
    'log',
    '--all',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--fixed-strings',
    `--grep=(#${number})`,
    '--max-count=1',
    `--format=${RECORD}%H${FIELD}%h${FIELD}%ct${FIELD}%s`,
    '--name-only'
  ]
}

/** A pull request's merge commit in a registered checkout, or null (no readable checkout, no such commit, git failed). */
export async function mergeCommit(
  workspacePath: string,
  number: number,
  runner: GitRunner = runGit,
  platform: NodeJS.Platform = process.platform
): Promise<CommitRef | null> {
  if (!isGitCheckout(workspacePath, platform)) return null
  try {
    if (!confirmsCheckout(await runner([...GIT_TOPLEVEL_ARGS], workspacePath), workspacePath, platform)) return null
    const found = parseGitLog(await runner(mergeCommitArgs(number), workspacePath))[0] ?? null
    // `--grep` matches the whole message: only a subject that names the pull request counts.
    return found && found.subject.includes(`(#${number})`) ? found : null
  } catch {
    return null
  }
}
