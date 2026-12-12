// Path rules shared by the parsers, the shot collector and the session tracker.
import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

/** Where the agents keep their transcripts on this machine. Tests point it at fixture folders. */
export type LocalEnv = {
  platform: NodeJS.Platform
  home: string
  /** `%APPDATA%` on Windows; null elsewhere. */
  appData: string | null
}

export function defaultEnv(env: NodeJS.ProcessEnv = process.env, platform = process.platform): LocalEnv {
  const home = env.USERPROFILE && platform === 'win32' ? env.USERPROFILE : (env.HOME ?? homedir())
  return {
    platform,
    home,
    appData: platform === 'win32' ? (env.APPDATA ?? win32.join(home, 'AppData', 'Roaming')) : null
  }
}

export function pathApi(platform: NodeJS.Platform): typeof posix {
  return platform === 'win32' ? win32 : posix
}

/** A comparable form: forward slashes, no trailing slash, `file://` URIs decoded, Windows drive and case folded. */
export function normalizePath(input: string, platform: NodeJS.Platform = process.platform): string {
  let p = input.trim()
  if (/^file:\/\//i.test(p)) {
    p = p.replace(/^file:\/\//i, '')
    try {
      p = decodeURIComponent(p)
    } catch {
      // keep the raw text
    }
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1)
  }
  p = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (p.length > 1 && p.endsWith('/') && !/^[A-Za-z]:\/$/.test(p)) p = p.slice(0, -1)
  const windowsLike = platform === 'win32' || /^[A-Za-z]:\//.test(p)
  return windowsLike ? p.toLowerCase() : p
}

export function samePath(a: string | null | undefined, b: string | null | undefined, platform = process.platform) {
  if (!a || !b) return false
  return normalizePath(a, platform) === normalizePath(b, platform)
}

/** True when `child` is `parent` or inside it. */
export function isInside(child: string, parent: string, platform = process.platform): boolean {
  const c = normalizePath(child, platform)
  const p = normalizePath(parent, platform)
  return c === p || c.startsWith(p.endsWith('/') ? p : `${p}/`)
}

/** The agent an agent name (`claude`, `Codex CLI`, `agy`, …) stands for, or null for one the Timeline cannot read. */
export function agentKind(agent: string | null | undefined): 'claude' | 'codex' | 'antigravity' | null {
  if (!agent) return null
  if (/claude/i.test(agent)) return 'claude'
  if (/codex/i.test(agent)) return 'codex'
  if (/antigravity|^agy/i.test(agent)) return 'antigravity'
  return null
}

/** An Orca bot home: `~/.orca/bots/<bot>` or anything inside it. */
export function isBotPath(p: string | null | undefined): boolean {
  if (!p) return false
  return /(^|\/)\.orca\/bots\/[^/]+/i.test(normalizePath(p, 'linux'))
}

/** The bot home folder a path belongs to (`.../.orca/bots/<bot>`), normalized, or null. */
export function botRoot(p: string | null | undefined): string | null {
  if (!p) return null
  const m = /^(.*?\/\.orca\/bots\/[^/]+)/i.exec(normalizePath(p, 'linux'))
  return m ? m[1]!.toLowerCase() : null
}

/**
 * Bot isolation: a session recorded under a bot home only belongs to a workspace that is that
 * same bot home (or inside it). Sessions of ordinary folders never mix with bot sessions either way.
 */
export function belongsToWorkspace(sessionCwd: string, workspacePath: string, platform = process.platform): boolean {
  const sessionBot = botRoot(sessionCwd)
  const workspaceBot = botRoot(workspacePath)
  if (sessionBot !== workspaceBot) return false
  return samePath(sessionCwd, workspacePath, platform)
}

/** Claude Code's project folder name for a cwd: every character outside [A-Za-z0-9] becomes `-`. */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-')
}

/** Expands a leading `~` to the home folder. */
export function expandHome(p: string, home: string, platform: NodeJS.Platform): string {
  if (p === '~') return home
  if (/^~[\\/]/.test(p)) return pathApi(platform).join(home, p.slice(2))
  return p
}

export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'] as const

export function imageMime(fileName: string): string | null {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  return null
}

/** Folders whose images are a repository's own assets, not screenshots an agent took. */
export const STATIC_ASSET_SEGMENTS = ['src', 'public', 'assets', 'static', 'node_modules', '.git', 'dist', 'build']

/** True when the image sits in a static asset folder of the workspace (or any `node_modules`/`.git`). */
export function isStaticAsset(file: string, workspacePath: string | null, platform = process.platform): boolean {
  const norm = normalizePath(file, platform)
  if (/(^|\/)(node_modules|\.git)\//i.test(norm)) return true
  if (!workspacePath || !isInside(file, workspacePath, platform)) return false
  const rel = norm.slice(normalizePath(workspacePath, platform).length).replace(/^\//, '')
  const segments = rel.split('/').slice(0, -1)
  return segments.some((segment) => STATIC_ASSET_SEGMENTS.includes(segment.toLowerCase()))
}

/**
 * True when a symbolic link or junction someone made sits anywhere along `target`'s path, the
 * target included: every link on Windows; on macOS and Linux every link not owned by root, so
 * system links such as `/tmp` → `/private/tmp` keep working. A missing part throws.
 */
export function hasUntrustedLink(target: string, platform: NodeJS.Platform = process.platform): boolean {
  const path = pathApi(platform)
  const resolved = path.resolve(target)
  const { root } = path.parse(resolved)
  let current = root
  for (const part of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    const stat = lstatSync(current)
    if (stat.isSymbolicLink() && (platform === 'win32' || stat.uid !== 0)) return true
  }
  return false
}
