// Shots: screenshots from the convention folder, from transcripts and from tool-call hooks,
// plus chunked image reads that stay far below plugin.request's 1 MiB answer limit.
//
// A frame never names a file: the worker approves each image it found (a plain file, not a
// symbolic link or junction) and gives it a random id; reads go by that id only, and check
// that the file there is still the one approved.
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
  type Dir
} from 'node:fs'
import { hasUntrustedLink, imageMime, isStaticAsset, normalizePath, pathApi } from './paths.ts'
import type { ImageChunk, Shot, ShotSource } from './protocol.ts'

/** Raw bytes per chunk: 288 KiB, which is 384 KiB of base64, well under the 1 MiB JSON answer. */
export const CHUNK_BYTES = 288 * 1024
/** Images larger than this are skipped. */
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024
/** `.json` / `.txt` notes beside an image larger than this are ignored. */
export const MAX_SIDECAR_BYTES = 64 * 1024
const MAX_TITLE_CHARS = 300
const MAX_NOTE_CHARS = 4000

/** `O_NOFOLLOW` where the system has it (not Windows, where links are refused before opening). */
const NOFOLLOW = (constants as Record<string, number | undefined>).O_NOFOLLOW ?? 0

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

/** The file's identity: device and inode (file index on Windows), exact as bigints. */
function identity(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}`
}

/**
 * The file's content version: size and modification time to the nanosecond. A screenshot written
 * again at the same path keeps its inode but not its version.
 */
function contentVersion(stat: BigIntStats): string {
  return `${stat.size}:${stat.mtimeNs}`
}

type CheckedImage = { real: string; identity: string; version: string; size: number; mtimeMs: number }

/** Who a checked image is, exactly: device, inode, size and modification time. */
export function fingerprint(checked: Pick<CheckedImage, 'identity' | 'version'>): string {
  return `${checked.identity}|${checked.version}`
}

/**
 * The image at `file` when it is a plain image file reached through no link or junction (see
 * `hasUntrustedLink`), non-empty and at most `MAX_IMAGE_BYTES`. Its real path must still be the
 * file first checked: a file swapped between the checks is refused.
 */
export function inspectImage(file: string, platform: NodeJS.Platform = process.platform): CheckedImage | null {
  if (!imageMime(file)) return null
  try {
    const stat = lstatSync(file, { bigint: true })
    if (stat.isSymbolicLink() || !stat.isFile()) return null
    const size = Number(stat.size)
    if (size === 0 || size > MAX_IMAGE_BYTES) return null
    if (hasUntrustedLink(file, platform)) return null
    const real = realpathSync.native(file)
    const again = lstatSync(real, { bigint: true })
    if (!again.isFile() || identity(again) !== identity(stat) || contentVersion(again) !== contentVersion(stat))
      return null
    return { real, identity: identity(stat), version: contentVersion(stat), size, mtimeMs: Number(stat.mtimeMs) }
  } catch {
    return null
  }
}

type Approved = {
  id: string
  path: string
  real: string
  identity: string
  /** The content version approved: a file written again gets a new id, so no cache shows the old image. */
  version: string
  /** Workspaces whose listing showed this image: a panel may read it only while one of them is focused. */
  workspaces: Set<string>
  /** The listings that approved it and are still being built or were answered last. */
  batches: Set<number>
}

export type ApprovedImage = { id: string; size: number; mtimeMs: number }

/**
 * Approves images for one listing of one workspace. With `expected` (a `fingerprint`), only the
 * very file first checked: another file, or the same one written again, is refused.
 */
export type ShotApprover = { approve(file: string, expected?: string): ApprovedImage | null }

const UNAPPROVED = 'unapproved:'

/**
 * Checks images without approving any: shots collected with it carry no id a frame could use
 * (`unapproved:<fingerprint>`) until `approveShots` approves the ones a filter kept.
 */
export function probeApprover(platform: NodeJS.Platform = process.platform): ShotApprover {
  return {
    approve: (file) => {
      const checked = inspectImage(file, platform)
      return checked
        ? { id: `${UNAPPROVED}${fingerprint(checked)}`, size: checked.size, mtimeMs: checked.mtimeMs }
        : null
    }
  }
}

/**
 * The shots kept after filtering, approved now with `approver`, each only while it is still the
 * file `probeApprover` checked (same device, inode, size and time): a file swapped or written
 * again meanwhile is left out.
 */
export function approveShots(shots: readonly Shot[], approver: ShotApprover): Shot[] {
  const out: Shot[] = []
  for (const shot of shots) {
    if (!shot.id.startsWith(UNAPPROVED)) continue
    const approved = approver.approve(shot.path, shot.id.slice(UNAPPROVED.length))
    if (approved) out.push({ ...shot, id: approved.id, size: approved.size })
  }
  return out
}

/**
 * The images the worker found, by the random ids it gave them. Frames can read only these.
 *
 * Above `limit` entries the oldest are dropped, but never ones of a listing still being built or
 * answered and not yet replaced by a newer answer (the panel has just received those ids), in
 * whatever order listings end, nor ones an open comparison pins: a listing larger than the limit
 * lets the registry grow until a later listing ends.
 */
export class ShotRegistry {
  private readonly byId = new Map<string, Approved>()
  private readonly byPath = new Map<string, string>()
  private readonly platform: NodeJS.Platform
  private readonly limit: number
  private batch = 0
  /**
   * Listings answered and not yet replaced, each with the last listing begun when it ended. One
   * is replaced only when a listing begun after it ended has ended too: the panel then holds
   * newer ids. The order listings begin in does not matter, nor how they overlap.
   */
  private readonly answered = new Map<number, number>()
  private readonly activeBatches = new Set<number>()
  private readonly pins = new Map<string, number>()

  constructor(platform: NodeJS.Platform = process.platform, limit = 5000) {
    this.platform = platform
    this.limit = limit
  }

  get size(): number {
    return this.byId.size
  }

  /** Starts a listing; its ids are kept until a later listing has ended. */
  beginBatch(): number {
    this.batch += 1
    this.activeBatches.add(this.batch)
    return this.batch
  }

  endBatch(batch: number): void {
    if (!this.activeBatches.delete(batch)) return
    for (const [done, lastBegun] of this.answered) if (batch > lastBegun) this.answered.delete(done)
    this.answered.set(batch, this.batch)
    this.evict()
  }

  /** The listing is being built, or was answered and no newer answer replaced it. */
  private isLive(batch: number): boolean {
    return this.activeBatches.has(batch) || this.answered.has(batch)
  }

  /** An approver for one listing (`batch`) of `workspace`. */
  scope(workspace: string, batch: number = this.batch): ShotApprover {
    return { approve: (file, expected) => this.approve(file, workspace, batch, expected) }
  }

  /**
   * Approves an image file: its id, size and time, or null. The id stays while the file and its
   * content stay the same; a file replaced or written again at the same path gets a new one.
   */
  approve(file: string, workspace = '', batch: number = this.batch, expected?: string): ApprovedImage | null {
    const checked = inspectImage(file, this.platform)
    if (!checked) return null
    // Approved as the file first checked, or not at all: the id is tied to this identity and version.
    if (expected !== undefined && fingerprint(checked) !== expected) return null
    const key = normalizePath(checked.real, this.platform)
    const knownId = this.byPath.get(key)
    const known = knownId ? this.byId.get(knownId) : undefined
    if (known && known.identity === checked.identity && known.version === checked.version) {
      // Most recently listed last, so the oldest go first when the registry is full.
      this.byId.delete(known.id)
      this.byId.set(known.id, known)
      if (workspace) known.workspaces.add(workspace)
      for (const b of known.batches) if (!this.isLive(b)) known.batches.delete(b)
      known.batches.add(batch)
      return { id: known.id, size: checked.size, mtimeMs: checked.mtimeMs }
    }
    if (known) this.drop(known)
    const id = randomBytes(18).toString('base64url')
    this.byId.set(id, {
      id,
      path: file,
      real: checked.real,
      identity: checked.identity,
      version: checked.version,
      workspaces: new Set(workspace ? [workspace] : []),
      batches: new Set([batch])
    })
    this.byPath.set(key, id)
    this.evict()
    return { id, size: checked.size, mtimeMs: checked.mtimeMs }
  }

  has(id: string): boolean {
    return this.byId.has(id)
  }

  /** The image was listed for one of `workspaces`. */
  allowedIn(id: string, workspaces: readonly string[]): boolean {
    const entry = this.byId.get(id)
    return entry !== undefined && workspaces.some((w) => entry.workspaces.has(w))
  }

  resolve(id: string): Approved | null {
    return this.byId.get(id) ?? null
  }

  /** Keeps an id while an open comparison shows it. */
  pin(id: string): void {
    this.pins.set(id, (this.pins.get(id) ?? 0) + 1)
  }

  unpin(id: string): void {
    const count = (this.pins.get(id) ?? 0) - 1
    if (count > 0) this.pins.set(id, count)
    else this.pins.delete(id)
  }

  /** In a listing being built or just answered, or shown by an open comparison: never evicted. */
  private isKept(entry: Approved): boolean {
    if (this.pins.has(entry.id)) return true
    for (const b of entry.batches) if (this.isLive(b)) return true
    return false
  }

  private drop(entry: Approved): void {
    this.byId.delete(entry.id)
    const key = normalizePath(entry.real, this.platform)
    if (this.byPath.get(key) === entry.id) this.byPath.delete(key)
  }

  private evict(): void {
    if (this.byId.size <= this.limit) return
    for (const entry of [...this.byId.values()]) {
      if (this.byId.size <= this.limit) return
      if (!this.isKept(entry)) this.drop(entry)
    }
  }
}

function titleFromWords(text: string): string {
  return text.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Time and title from a file name such as `2026-12-12-1155-dashboard-dark.png` or `Screenshot 2026-12-12 at 11.55.00.png`. */
export function inferFromFileName(fileName: string): { at: number | null; title: string } {
  const stem = fileName.replace(/\.[^.]+$/, '')
  const strict = /^(\d{4})-?(\d{2})-?(\d{2})(?:[-_T ](\d{2})[-:.]?(\d{2})(?:[-:.]?(\d{2}))?)?(?:[-_ ]+(.*))?$/.exec(
    stem
  )
  const loose = strict ? null : /(\d{4})-(\d{2})-(\d{2})\D{1,6}(\d{1,2})[.:-](\d{2})(?:[.:-](\d{2}))?/.exec(stem)
  const m = strict ?? loose
  if (!m) return { at: null, title: titleFromWords(stem) || fileName }
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map((v) => (v ? Number(v) : 0)) as number[]
  const valid = mo! >= 1 && mo! <= 12 && d! >= 1 && d! <= 31 && h! < 24 && mi! < 60 && s! < 60
  const at = valid ? new Date(y!, mo! - 1, d!, h, mi, s).getTime() : null
  const rest = strict ? (m[7] ?? '') : stem.replace(m[0], ' ')
  return { at, title: titleFromWords(rest) || titleFromWords(stem) || fileName }
}

type ShotMeta = { title: string; note: string; url: string | null; at: number | null }

/**
 * A note file's text: a plain file (no link) of at most `MAX_SIDECAR_BYTES`, else null.
 * `beforeOpen` runs between the check and the open (tests swap the file there).
 */
export function readSidecar(file: string, options: { beforeOpen?: () => void } = {}): string | null {
  let fd: number
  let named: BigIntStats
  try {
    // No link at the name, then one descriptor for the rest: what is read is the file first checked.
    named = lstatSync(file, { bigint: true })
    if (named.isSymbolicLink() || !named.isFile()) return null
    options.beforeOpen?.()
    fd = openSync(file, constants.O_RDONLY | NOFOLLOW)
  } catch {
    return null
  }
  try {
    const stat = fstatSync(fd, { bigint: true })
    // The opened file must be the one the first check saw, not whatever the name points at now.
    if (!stat.isFile() || identity(stat) !== identity(named)) return null
    if (stat.size > BigInt(MAX_SIDECAR_BYTES)) return null
    // One byte more than allowed tells a file that grew after the check.
    const buffer = Buffer.alloc(MAX_SIDECAR_BYTES + 1)
    let read = 0
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, read)
      if (n === 0) break
      read += n
    }
    if (read > MAX_SIDECAR_BYTES) return null
    return buffer.subarray(0, read).toString('utf8')
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

function cap(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function readShotMeta(file: string, platform: NodeJS.Platform = process.platform): ShotMeta {
  const path = pathApi(platform)
  const stemPath = file.slice(0, file.length - path.extname(file).length)
  const fromName = inferFromFileName(path.basename(file))
  const json = readSidecar(`${stemPath}.json`)
  if (json !== null) {
    try {
      const value = JSON.parse(json) as Record<string, unknown>
      const at = typeof value.at === 'string' || typeof value.at === 'number' ? new Date(value.at).getTime() : NaN
      const title = typeof value.title === 'string' && value.title.trim() ? value.title.trim() : fromName.title
      const url = typeof value.url === 'string' && /^https?:\/\//.test(value.url) ? value.url : null
      return {
        title: cap(title, MAX_TITLE_CHARS),
        note: cap(typeof value.note === 'string' ? value.note.trim() : '', MAX_NOTE_CHARS),
        url: url && url.length <= 2048 ? url : null,
        at: Number.isFinite(at) ? at : fromName.at
      }
    } catch {
      // fall through to .txt
    }
  }
  const txt = readSidecar(`${stemPath}.txt`)
  if (txt !== null) {
    const [first = '', ...rest] = txt.replace(/^\uFEFF/, '').split(/\r?\n/)
    return {
      title: cap(first.trim() || fromName.title, MAX_TITLE_CHARS),
      note: cap(rest.join('\n').trim(), MAX_NOTE_CHARS),
      url: null,
      at: fromName.at
    }
  }
  return { title: cap(fromName.title, MAX_TITLE_CHARS), note: '', url: null, at: fromName.at }
}

function toShot(
  file: string,
  source: ShotSource,
  fallbackAt: number | null,
  approver: ShotApprover,
  platform: NodeJS.Platform,
  notAfter?: number
): Shot | null {
  const mime = imageMime(file)
  if (!mime) return null
  const stat = approver.approve(file)
  if (!stat) return null
  if (notAfter !== undefined && stat.mtimeMs > notAfter) return null
  const meta = readShotMeta(file, platform)
  return {
    id: stat.id,
    fileName: pathApi(platform).basename(file),
    path: file,
    title: meta.title,
    note: meta.note,
    url: meta.url,
    at: meta.at ?? fallbackAt ?? stat.mtimeMs,
    mime,
    size: stat.size,
    source
  }
}

/** At most this many images are looked at per folder listing, newest names first. */
export const MAX_FOLDER_IMAGES = 2000
/** Folder entries read per listing, files and folders together: a huge folder is not read to its end. */
export const MAX_SCANNED_ENTRIES = 20_000

/**
 * Image files in `dirs` and their subfolders down to `depth`, links and hidden folders skipped.
 * Entries are read one at a time and the walk stops after `maxEntries`, without recursion.
 */
export function folderImages(
  dirs: readonly string[],
  platform: NodeJS.Platform = process.platform,
  options: { depth?: number; maxEntries?: number } = {}
): string[] {
  const path = pathApi(platform)
  const maxEntries = options.maxEntries ?? MAX_SCANNED_ENTRIES
  const pending = [...dirs].reverse().map((dir) => ({ dir, depth: options.depth ?? 1 }))
  const out: string[] = []
  let scanned = 0
  while (pending.length && scanned < maxEntries) {
    const { dir, depth } = pending.pop()!
    let handle: Dir
    try {
      handle = opendirSync(dir)
    } catch {
      continue
    }
    try {
      for (let entry = handle.readSync(); entry && scanned < maxEntries; entry = handle.readSync()) {
        scanned += 1
        if (entry.isSymbolicLink()) continue
        const full = path.join(dir, entry.name)
        if (entry.isFile() && imageMime(entry.name)) out.push(full)
        else if (entry.isDirectory() && depth > 0 && !entry.name.startsWith('.')) {
          pending.push({ dir: full, depth: depth - 1 })
        }
      }
    } catch {
      // an unreadable folder adds what was read before the error
    } finally {
      handle.closeSync()
    }
  }
  return out
}

/** The convention folders that exist: `<root>/<name>` for each project or workspace name. */
export function conventionDirs(
  root: string,
  names: readonly (string | null | undefined)[],
  platform = process.platform
): string[] {
  const path = pathApi(platform)
  const seen = new Set<string>()
  const out: string[] = []
  for (const name of names) {
    if (!name || /[\\/]|^\.\.?$/.test(name)) continue
    const dir = path.join(root, name)
    const key = normalizePath(dir, platform)
    if (seen.has(key)) continue
    seen.add(key)
    try {
      // The project folder itself must be a folder, not a link or junction to somewhere else.
      if (lstatSync(dir).isDirectory()) out.push(dir)
    } catch {
      // no folder for this name
    }
  }
  return out
}

/** Images in the convention folders and their direct subfolders. */
export function collectFolderShots(
  dirs: readonly string[],
  approver: ShotApprover,
  platform = process.platform
): Shot[] {
  return (
    folderImages(dirs, platform)
      // Convention names start with the date: the newest sort last by name.
      .sort((a, b) => pathApi(platform).basename(b).localeCompare(pathApi(platform).basename(a)))
      .slice(0, MAX_FOLDER_IMAGES)
      .flatMap((file) => toShot(file, 'folder', null, approver, platform) ?? [])
  )
}

/**
 * An image an agent mentioned. `notAfter`: the file must not have changed since this time (the end
 * of the dispatch that mentioned it): an image written again after it is that later work's, not this one's.
 */
export type DetectedImage = {
  path: string
  at: number
  source: Extract<ShotSource, 'transcript' | 'hook'>
  notAfter?: number
}

/** A mentioned path made absolute: `file://` decoded, `~` expanded, relative ones resolved against the workspace. */
export function resolveMentionedPath(
  raw: string,
  workspacePath: string | null,
  home: string,
  platform: NodeJS.Platform
): string | null {
  const path = pathApi(platform)
  let p = raw.trim()
  if (/^file:\/\//i.test(p)) {
    try {
      p = decodeURIComponent(p.replace(/^file:\/\//i, ''))
    } catch {
      return null
    }
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1)
  }
  if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(home, p.slice(2))
  if (platform === 'win32' && /^[A-Za-z]:/.test(p)) return path.normalize(p)
  if (path.isAbsolute(p)) return platform === 'win32' ? null : path.normalize(p)
  return workspacePath ? path.resolve(workspacePath, p) : null
}

/**
 * Images agents mentioned: only files that exist, and never a repository's static assets
 * (`src/`, `public/`, `assets/`, `static/`, `dist/`, `build/` of the workspace, or any `node_modules/`, `.git/`).
 */
export function collectDetectedShots(
  images: readonly DetectedImage[],
  workspacePath: string | null,
  home: string,
  approver: ShotApprover,
  platform = process.platform
): Shot[] {
  const out: Shot[] = []
  // A file is listed once, at its first mention that holds: a mention whose `notAfter` the file
  // changed since does not hide a later mention of the same file.
  const listed = new Set<string>()
  const tried = new Set<string>()
  for (const image of images) {
    const file = resolveMentionedPath(image.path, workspacePath, home, platform)
    if (!file || !imageMime(file)) continue
    const key = normalizePath(file, platform)
    const attempt = `${key}\n${image.notAfter ?? ''}`
    if (listed.has(key) || tried.has(attempt)) continue
    tried.add(attempt)
    if (isStaticAsset(file, workspacePath, platform)) continue
    const shot = toShot(file, image.source, image.at, approver, platform, image.notAfter)
    if (shot) {
      listed.add(key)
      out.push(shot)
    }
  }
  return out
}

/** Folder shots win over detections of the same file; newest first. Paths compare as the platform does. */
export function mergeShots(lists: readonly (readonly Shot[])[], platform: NodeJS.Platform = process.platform): Shot[] {
  const byPath = new Map<string, Shot>()
  for (const list of lists) {
    for (const shot of list) {
      const key = normalizePath(shot.path, platform)
      if (!byPath.has(key)) byPath.set(key, shot)
    }
  }
  return [...byPath.values()].sort((a, b) => b.at - a.at)
}

/**
 * One chunk of an approved shot's bytes as base64. The id must be one the registry gave out, and
 * the file there must still be that plain file (same device and inode, no link in its name).
 */
export function readImageChunk(
  registry: ShotRegistry,
  shotId: string,
  offset: number,
  chunkBytes = CHUNK_BYTES,
  platform: NodeJS.Platform = process.platform
): ImageChunk {
  if (typeof shotId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(shotId)) throw fail('invalid_params', 'bad shot id')
  if (!Number.isInteger(offset) || offset < 0) throw fail('invalid_params', 'bad offset')
  const approved = registry.resolve(shotId)
  if (!approved) throw fail('not_found', 'unknown shot: list the shots again')
  const mime = imageMime(approved.real)
  if (!mime) throw fail('invalid_params', 'not an image')
  const checked = inspectImage(approved.path, platform)
  const same =
    checked !== null &&
    checked.identity === approved.identity &&
    checked.version === approved.version &&
    normalizePath(checked.real, platform) === normalizePath(approved.real, platform)
  if (!same) throw fail('action_failed', 'image changed or not found')
  let fd: number
  try {
    fd = openSync(approved.real, constants.O_RDONLY | NOFOLLOW)
  } catch {
    throw fail('action_failed', 'image not found')
  }
  try {
    const stat = fstatSync(fd, { bigint: true })
    // Same file, same content: chunks of one image never come from two versions of it.
    if (!stat.isFile() || identity(stat) !== approved.identity || contentVersion(stat) !== approved.version)
      throw fail('action_failed', 'image changed or not found')
    const size = Number(stat.size)
    if (size > MAX_IMAGE_BYTES) throw fail('too_large', 'image too large')
    if (offset > size) throw fail('invalid_params', 'offset past the end')
    const length = Math.min(Math.min(chunkBytes, CHUNK_BYTES), size - offset)
    const buffer = Buffer.alloc(length)
    const read = readSync(fd, buffer, 0, length, offset)
    return {
      shotId,
      mime,
      size,
      offset,
      data: buffer.subarray(0, read).toString('base64'),
      done: offset + read >= size
    }
  } finally {
    closeSync(fd)
  }
}
