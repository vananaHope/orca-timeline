// What a session produced and what it needs: the workspace files it wrote, its counts, and the
// questions and stuck states the person should see. Pure but for the file checks.
import { lstatSync, realpathSync } from 'node:fs'
import type { FileTouch } from './activity.ts'
import type { ParsedTranscript } from './parsers/builder.ts'
import { hasUntrustedLink, isInside, normalizePath, pathApi, samePath } from './paths.ts'
import type { AttentionItem, FileDeliverable, SessionInfo, SessionStats } from './protocol.ts'
import { preview } from './extract.ts'

/** Files one session lists at most. */
export const MAX_DELIVERABLE_FILES = 200
/** A working agent with no new activity for this long is stuck. */
export const STUCK_IDLE_MS = 15 * 60 * 1000
/** This many failed tool calls in a row is stuck. */
export const STUCK_FAILURES = 3

/** Folders whose files are never deliverables: dependencies, Git's own, the compare files. */
const SKIPPED_SEGMENT_RE = /(^|\/)(node_modules|\.git|\.session-timeline)(\/|$)/i

/**
 * Who a workspace file is now, or null when it may not be opened: `relative` must stay inside the
 * workspace, be a plain file with no symbolic link or junction anywhere along its path, and resolve
 * (`realpath`) to itself. The answer (`device:inode`) changes when the file is swapped for another.
 */
export function workspaceFileIdentity(
  workspacePath: string | null,
  relative: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (!workspacePath || !relative || relative.length > 4096 || /^[\\/]|^[A-Za-z]:|\0/.test(relative)) return null
  const path = pathApi(platform)
  const absolute = path.resolve(workspacePath, relative)
  if (!isInside(absolute, workspacePath, platform) || samePath(absolute, workspacePath, platform)) return null
  if (SKIPPED_SEGMENT_RE.test(relative.replace(/\\/g, '/'))) return null
  try {
    if (hasUntrustedLink(absolute, platform)) return null
    const stat = lstatSync(absolute, { bigint: true })
    if (!stat.isFile()) return null
    const real = realpathSync.native(absolute)
    const realRoot = realpathSync.native(workspacePath)
    if (!samePath(real, absolute, platform) && !isInside(real, realRoot, platform)) return null
    return `${stat.dev}:${stat.ino}`
  } catch {
    return null
  }
}

/**
 * The workspace files a session wrote or edited that still exist: inside the workspace (relative
 * paths resolved against it), plain files, no symbolic link or junction anywhere along their path.
 * Newest first, at most `MAX_DELIVERABLE_FILES`, paths relative with forward slashes.
 */
/** A listed file with who it was when listed (`workspaceFileIdentity`); the identity stays in the worker. */
export type ListedFile = FileDeliverable & { identity: string }

export function workspaceFiles(
  touches: readonly (FileTouch & { at: number })[],
  workspacePath: string | null,
  platform: NodeJS.Platform = process.platform
): ListedFile[] {
  if (!workspacePath) return []
  const path = pathApi(platform)
  const root = normalizePath(workspacePath, platform)
  const seen = new Set<string>()
  const out: ListedFile[] = []
  for (const touch of touches) {
    if (out.length >= MAX_DELIVERABLE_FILES) break
    if (touch.kind === 'delete') continue
    const raw = touch.path.trim()
    if (!raw || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) continue
    // A Windows drive path never names a file on macOS or Linux, and a POSIX root path never one on Windows.
    if (platform !== 'win32' && /^[A-Za-z]:[\\/]/.test(raw)) continue
    const absolute = path.resolve(workspacePath, raw)
    if (!isInside(absolute, workspacePath, platform)) continue
    const rel = normalizePath(absolute, platform) === root ? '' : path.relative(workspacePath, absolute)
    const relative = rel.split(/[\\/]+/).join('/')
    if (!relative || relative.startsWith('..') || SKIPPED_SEGMENT_RE.test(relative)) continue
    const key = platform === 'win32' ? relative.toLowerCase() : relative
    if (seen.has(key)) continue
    seen.add(key)
    const identity = workspaceFileIdentity(workspacePath, relative, platform)
    if (!identity) continue
    const name = path.basename(absolute)
    out.push({
      identity,
      path: relative,
      name,
      at: touch.at,
      kind: touch.kind === 'write' ? 'write' : 'edit',
      markdown: /\.(md|mdx|markdown)$/i.test(name)
    })
  }
  return out
}

/** The files as the panel gets them: without their identities. */
export function publicFiles(files: readonly ListedFile[]): FileDeliverable[] {
  return files.map(({ identity: _identity, ...file }) => file)
}

export function sessionStats(
  parsed: ParsedTranscript | null,
  counts: { files: number; commits: number; shots: number }
): SessionStats {
  return {
    turnCount: parsed?.turns.length ?? 0,
    fileCount: counts.files,
    commitCount: counts.commits,
    shotCount: counts.shots,
    activeMs: parsed?.activeMs ?? 0
  }
}

/**
 * What needs the person in one session:
 * - a `question` when a question tool waits on its answer, or the agent waits (or is blocked)
 *   right after a message of its own;
 * - `stuck` when the agent is blocked, works with no new activity for `STUCK_IDLE_MS`, or its
 *   last `STUCK_FAILURES` or more tool calls failed in a row.
 */
export function attentionFor(parsed: ParsedTranscript | null, info: SessionInfo | null, now: number): AttentionItem[] {
  const out: AttentionItem[] = []
  const running = info?.running === true
  const state = running ? info?.state : null
  const terminalId = info?.terminalId ?? null
  const key = info?.key ?? parsed?.sessionId ?? 'session'
  const last = parsed?.turns.at(-1) ?? null
  const lastAt = parsed?.updatedAt ?? info?.updatedAt ?? now
  const open = parsed?.openQuestion ?? null
  // A finished session's open question was left behind, not asked now.
  if (open && (running || !info)) {
    out.push({
      kind: 'question',
      id: `${key}:q:${open.at}`,
      title: open.question,
      detail: open.more ? `+${open.more} more question${open.more > 1 ? 's' : ''}` : null,
      options: open.options,
      since: open.at,
      reason: 'asked',
      terminalId
    })
  } else if ((state === 'waiting' || state === 'blocked') && last?.role === 'assistant' && last.text) {
    out.push({
      kind: 'question',
      id: `${key}:w:${last.at}`,
      title: preview(last.text, 400),
      detail: null,
      options: [],
      since: last.at,
      reason: 'waiting',
      terminalId
    })
  }
  if (state === 'blocked') {
    out.push({
      kind: 'stuck',
      id: `${key}:blocked`,
      title: 'The agent is blocked and needs you',
      detail: null,
      options: [],
      since: Math.min(info?.updatedAt ?? lastAt, now),
      reason: 'blocked',
      terminalId
    })
  } else if (state === 'working' && now - lastAt >= STUCK_IDLE_MS) {
    out.push({
      kind: 'stuck',
      id: `${key}:idle`,
      title: 'Working, but nothing new for a while',
      detail: null,
      options: [],
      since: lastAt,
      reason: 'idle',
      terminalId
    })
  }
  if (running && state !== 'blocked' && (parsed?.failureStreak ?? 0) >= STUCK_FAILURES) {
    out.push({
      kind: 'stuck',
      id: `${key}:failures`,
      title: `${parsed!.failureStreak} tool calls failed in a row`,
      detail: null,
      options: [],
      since: lastAt,
      reason: 'failures',
      terminalId
    })
  }
  return out
}
