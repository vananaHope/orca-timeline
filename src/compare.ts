// Compare Sessions: temporary `.shotcompare.json` files the compare editor opens, kept out of `git status`.
//
// Every path written is checked first: no symbolic link or junction anywhere from the workspace
// to the file, a Git folder that really is this workspace's, files created only when new
// (`wx`), and only files this worker created (by path and inode) are ever deleted.
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeSync,
  type Stats
} from 'node:fs'
import { hasUntrustedLink, normalizePath, pathApi } from './paths.ts'
import type { CompareDescriptor } from './protocol.ts'

/** The folder inside the workspace that holds compare files. It ignores itself (`.gitignore` with `*`). */
export const COMPARE_DIR = '.session-timeline'
export const COMPARE_EXTENSION = '.shotcompare.json'
const COMPARE_NAME = /^compare-\d{8}T\d{6}-[a-z0-9]{6}\.shotcompare\.json$/

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

/** A real folder: exists, and is not a symbolic link or junction. */
function isRealDir(path: string): boolean {
  const stat = lstatOrNull(path)
  return stat !== null && !stat.isSymbolicLink() && stat.isDirectory()
}

/** A real file: exists, and is not a symbolic link. */
function isRealFile(path: string): boolean {
  const stat = lstatOrNull(path)
  return stat !== null && !stat.isSymbolicLink() && stat.isFile()
}

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  return normalizePath(a, platform) === normalizePath(b, platform)
}

/** `child` is a real folder directly inside `parent`, by their real paths: no link or junction in between. */
function isRealChildDir(parent: string, child: string, platform: NodeJS.Platform): boolean {
  if (!isRealDir(child)) return false
  try {
    const path = pathApi(platform)
    return samePath(realpathSync.native(child), path.join(realpathSync.native(parent), path.basename(child)), platform)
  } catch {
    return false
  }
}

/** A random token naming one comparison; the worker keeps which shots it compares. */
export function newCompareToken(): string {
  return randomBytes(24).toString('base64url')
}

/**
 * The file's whole content: its kind, schema version and the token. Titles, notes, file names
 * and paths stay in the worker; the editor gets them with `compare.resolve`.
 */
export function buildDescriptor(token: string): CompareDescriptor {
  return { kind: 'session-timeline.compare', version: 3, token }
}

/** Every folder from the root down to `target` is a real one: no link or junction someone made. */
function linkFree(target: string, platform: NodeJS.Platform): boolean {
  try {
    return !hasUntrustedLink(target, platform)
  } catch {
    return false
  }
}

/**
 * The `info/exclude` file of the repository holding the workspace, or null when the Git folder
 * is not verifiably this workspace's: `.git`, the worktree's Git folder, the `worktrees` folder
 * above it and the common folder, with every folder above each of them, must have no link or
 * junction someone made; a worktree's Git folder must point back at this workspace's `.git`, and
 * its common folder must be the one holding it (`<common>/worktrees/<name>`).
 */
export function gitExcludeFile(workspacePath: string, platform: NodeJS.Platform = process.platform): string | null {
  const path = pathApi(platform)
  const dotGit = path.join(workspacePath, '.git')
  const dotGitStat = lstatOrNull(dotGit)
  if (!dotGitStat || dotGitStat.isSymbolicLink() || !linkFree(dotGit, platform)) return null
  let commonDir: string
  if (dotGitStat.isDirectory()) {
    commonDir = dotGit
  } else if (dotGitStat.isFile() && dotGitStat.size <= 4096) {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))
    if (!m) return null
    const gitDir = path.resolve(workspacePath, m[1]!.trim())
    // The Git folder, its `worktrees` parent and everything above them.
    if (!isRealDir(gitDir) || !linkFree(gitDir, platform)) return null
    // The worktree's Git folder names this workspace's `.git` file back.
    const back = path.join(gitDir, 'gitdir')
    if (!isRealFile(back)) return null
    const backTarget = path.resolve(gitDir, readFileSync(back, 'utf8').trim())
    if (!samePath(backTarget, dotGit, platform)) return null
    const commondirFile = path.join(gitDir, 'commondir')
    if (!isRealFile(commondirFile)) return null
    commonDir = path.resolve(gitDir, readFileSync(commondirFile, 'utf8').trim())
    if (!samePath(path.dirname(path.dirname(gitDir)), commonDir, platform)) return null
    if (path.basename(path.dirname(gitDir)) !== 'worktrees') return null
  } else {
    return null
  }
  if (!isRealDir(commonDir) || !linkFree(commonDir, platform)) return null
  if (!isRealFile(path.join(commonDir, 'HEAD'))) return null
  return path.join(commonDir, 'info', 'exclude')
}

/** Adds `/.session-timeline/` to `info/exclude` once; refuses links, best effort otherwise. */
function registerExclude(exclude: string, platform: NodeJS.Platform): void {
  const path = pathApi(platform)
  const info = path.dirname(exclude)
  const infoStat = lstatOrNull(info)
  if (infoStat && (infoStat.isSymbolicLink() || !infoStat.isDirectory())) return
  if (!infoStat) mkdirSync(info)
  const line = `/${COMPARE_DIR}/`
  const existing = lstatOrNull(exclude)
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isFile() || existing.size > 1024 * 1024) return
    const current = readFileSync(exclude, 'utf8')
    if (current.split(/\r?\n/).includes(line)) return
    const nofollow = (constants as Record<string, number | undefined>).O_NOFOLLOW ?? 0
    const fd = openSync(exclude, constants.O_WRONLY | constants.O_APPEND | nofollow)
    try {
      writeSync(fd, `${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`)
    } finally {
      closeSync(fd)
    }
    return
  }
  const fd = openSync(exclude, 'wx')
  try {
    writeSync(fd, `${line}\n`)
  } finally {
    closeSync(fd)
  }
}

/**
 * Creates the compare folder: a real folder directly inside the workspace (never a link or
 * junction), a `.gitignore` of `*` inside it, and (best effort) a line in `info/exclude`.
 */
export function ensureCompareDir(workspacePath: string, platform: NodeJS.Platform = process.platform): string {
  const path = pathApi(platform)
  const dir = path.join(workspacePath, COMPARE_DIR)
  const stat = lstatOrNull(dir)
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw fail('not_permitted', `${COMPARE_DIR} is not a plain folder; compare files are not written there`)
  }
  if (!stat) mkdirSync(dir)
  if (!isRealChildDir(workspacePath, dir, platform)) {
    throw fail('not_permitted', `${COMPARE_DIR} is not a plain folder; compare files are not written there`)
  }
  const ignore = path.join(dir, '.gitignore')
  if (!lstatOrNull(ignore)) {
    try {
      const fd = openSync(ignore, 'wx')
      try {
        writeSync(fd, '# Session Timeline compare files: never committed.\n*\n')
      } finally {
        closeSync(fd)
      }
    } catch {
      // created at the same moment by another write; it holds the same line
    }
  }
  const exclude = gitExcludeFile(workspacePath, platform)
  if (exclude) {
    try {
      registerExclude(exclude, platform)
    } catch {
      // the folder's own .gitignore already keeps it out of git status
    }
  }
  return dir
}

/** A compare file this worker created: its path and inode, so a replaced file is never deleted. */
export type OwnedCompareFile = { path: string; ino: string }

/** Writes a new compare file (never over an existing one) and returns it as an owned file. */
export function writeCompareFile(
  workspacePath: string,
  descriptor: CompareDescriptor,
  createdAt: number,
  platform: NodeJS.Platform = process.platform
): OwnedCompareFile {
  const dir = ensureCompareDir(workspacePath, platform)
  const stamp = new Date(createdAt).toISOString().replace(/[-:]/g, '').replace(/\..+$/, '')
  const unique = randomBytes(3).toString('hex')
  const file = pathApi(platform).join(dir, `compare-${stamp}-${unique}${COMPARE_EXTENSION}`)
  const fd = openSync(file, 'wx')
  try {
    writeSync(fd, `${JSON.stringify(descriptor, null, 2)}\n`)
  } finally {
    closeSync(fd)
  }
  return { path: file, ino: String(lstatSync(file, { bigint: true }).ino) }
}

/** The stored list of owned files, keeping only well-formed entries. */
export function ownedFiles(value: unknown): OwnedCompareFile[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null
    return record && typeof record.path === 'string' && typeof record.ino === 'string'
      ? [{ path: record.path, ino: record.ino }]
      : []
  })
}

/**
 * Deletes compare files this worker created. A file is removed only when it is still the same
 * plain file (same inode, not a link), named as this worker names them, in a real compare folder.
 * Returns the ones removed or already gone (both are done with).
 */
export function removeCompareFiles(
  files: readonly OwnedCompareFile[],
  platform: NodeJS.Platform = process.platform
): OwnedCompareFile[] {
  const path = pathApi(platform)
  const done: OwnedCompareFile[] = []
  for (const owned of files) {
    const file = owned.path
    const dir = path.dirname(file)
    if (!COMPARE_NAME.test(path.basename(file)) || path.basename(dir) !== COMPARE_DIR) continue
    if (!isRealChildDir(path.dirname(dir), dir, platform)) continue
    let stat
    try {
      stat = lstatSync(file, { bigint: true })
    } catch {
      done.push(owned)
      continue
    }
    if (stat.isSymbolicLink() || !stat.isFile() || String(stat.ino) !== owned.ino) continue
    try {
      rmSync(file, { force: true })
      done.push(owned)
    } catch {
      // locked; the next cleanup tries again
    }
  }
  return done
}
