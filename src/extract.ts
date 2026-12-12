// Rule-based extraction from transcript text: links, pull requests and issues, image paths.
import { cleanMessage } from './clean.ts'
import type { IssueRef, LinkRef } from './protocol.ts'
import { isSensitiveUrl } from './redact.ts'

const URL_RE = /\bhttps?:\/\/[^\s<>"'`\])}]+/gi
const GITHUB_REF_RE = /\bhttps?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/(\d+)\b/gi
const HASH_REF_RE = /(^|[\s(\[,;:])(?:(PR|pull request|issue|이슈|풀 ?리퀘스트)\s*)?#(\d{1,6})(?![\w-])/gi

function trimUrl(url: string): string {
  return url.replace(/[.,;:!?)]+$/, '')
}

/** Every http(s) URL in the text, in order. */
export function findUrls(text: string): string[] {
  return [...text.matchAll(URL_RE)].map((m) => trimUrl(m[0]))
}

export function linkLabel(url: string): string {
  try {
    const u = new URL(url)
    const gh = /^\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/(\d+)/.exec(u.pathname)
    if (u.hostname === 'github.com' && gh) return `${gh[1]}/${gh[2]} ${gh[3] === 'pull' ? 'PR' : 'issue'} #${gh[4]}`
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/$/, '') : ''
    const short = `${u.hostname}${path}`
    return short.length > 60 ? `${short.slice(0, 57)}…` : short
  } catch {
    return url.slice(0, 60)
  }
}

/** Pull requests and issues: GitHub URLs, and `#123` with `PR`/`issue` context (a bare `#123` counts as an issue). */
export function findReferences(text: string): IssueRef[] {
  const out: IssueRef[] = []
  for (const m of text.matchAll(GITHUB_REF_RE)) {
    out.push({
      kind: m[3]!.toLowerCase() === 'pull' ? 'pr' : 'issue',
      number: Number(m[4]),
      url: `https://github.com/${m[1]}/${m[2]}/${m[3]!.toLowerCase()}/${m[4]}`,
      repo: `${m[1]}/${m[2]}`
    })
  }
  const withoutUrls = text.replace(URL_RE, ' ')
  for (const m of withoutUrls.matchAll(HASH_REF_RE)) {
    const context = (m[2] ?? '').toLowerCase()
    const kind: IssueRef['kind'] =
      context === 'pr' || context.startsWith('pull') || context.startsWith('풀') ? 'pr' : 'issue'
    out.push({ kind, number: Number(m[3]) })
  }
  return out
}

/** Merges references: one per number and kind; a URL beats a bare `#123`, and a bare ref adopts a URL ref's kind. */
export function mergeReferences(refs: readonly IssueRef[]): IssueRef[] {
  const byNumber = new Map<string, IssueRef>()
  const withUrl = new Map<number, IssueRef>()
  for (const ref of refs) if (ref.url) withUrl.set(ref.number, withUrl.get(ref.number) ?? ref)
  for (const ref of refs) {
    const resolved = ref.url ? ref : (withUrl.get(ref.number) ?? ref)
    const key = `${resolved.repo ?? ''}:${resolved.kind}:${resolved.number}`
    if (!byNumber.has(key)) byNumber.set(key, resolved)
  }
  return [...byNumber.values()].slice(0, 40)
}

export class LinkCollector {
  private readonly seen = new Map<string, LinkRef>()

  add(text: string, timestamp: number): void {
    for (const url of findUrls(text)) {
      // A link with a secret in it (`?token=`, `user:pass@`) is left out: it cannot be shown masked and still work.
      if (this.seen.has(url) || isSensitiveUrl(url)) continue
      this.seen.set(url, { label: linkLabel(url), url, timestamp })
    }
  }

  list(limit = 40): LinkRef[] {
    return [...this.seen.values()].sort((a, b) => b.timestamp - a.timestamp).slice(0, limit)
  }
}

const IMAGE_EXT = '(?:png|jpe?g|webp)'
const WIN_IMAGE_RE = new RegExp(
  // Windows paths may hold spaces: match lazily up to the extension (only existing files are kept later).
  `(?<![\\w/])[A-Za-z]:[\\\\/][^"'<>|*?\\r\\n:]*?\\.${IMAGE_EXT}\\b`,
  'gi'
)
const FILE_URI_IMAGE_RE = new RegExp(`file:///[^\\s"'<>]+?\\.${IMAGE_EXT}\\b`, 'gi')
const POSIX_IMAGE_RE = new RegExp(
  `(?<![\\w:/.~])(?:~/|/)(?:[^\\s"'<>|*?:\\r\\n/]+/)*[^\\s"'<>|*?:\\r\\n/]+\\.${IMAGE_EXT}\\b`,
  'gi'
)
const RELATIVE_IMAGE_RE = new RegExp(
  `(?<![\\w:/\\\\.~-])(?:\\.{1,2}[\\\\/])?(?:[\\w.-]+[\\\\/])+[\\w.-]+\\.${IMAGE_EXT}\\b`,
  'gi'
)

/**
 * Local image paths mentioned in the text: Windows (`C:\…`), `file:///` URIs, POSIX (`/…`, `~/…`) and
 * relative (`shots/a.png`, resolved later against the workspace). Escaped JSON backslashes are folded first.
 */
export function findImagePaths(text: string): string[] {
  const unescaped = text.replace(/\\\\/g, '\\')
  const found: string[] = []
  for (const m of unescaped.matchAll(FILE_URI_IMAGE_RE)) found.push(m[0])
  const withoutUris = unescaped.replace(FILE_URI_IMAGE_RE, ' ').replace(URL_RE, ' ')
  for (const m of withoutUris.matchAll(WIN_IMAGE_RE)) found.push(m[0])
  const withoutWin = withoutUris.replace(WIN_IMAGE_RE, ' ')
  for (const m of withoutWin.matchAll(POSIX_IMAGE_RE)) found.push(m[0])
  const withoutPosix = withoutWin.replace(POSIX_IMAGE_RE, ' ')
  for (const m of withoutPosix.matchAll(RELATIVE_IMAGE_RE)) found.push(m[0])
  return [...new Set(found)]
}

/** Collapses whitespace and cuts to `max` characters. */
export function preview(text: string, max = 600): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * Keeps a message's shape (line breaks, paragraphs, lists, code blocks) and cuts it to `max`
 * characters: spaces at line ends go and runs of blank lines fold to one.
 */
export function keepLines(text: string, max = 600): string {
  const kept = text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\s+$/g, '')
  return kept.length > max ? `${kept.slice(0, max - 1)}…` : kept
}

/** Removes what agents and Orca inject into a message (`<system-reminder>`, `[Orca: …]`, mail boilerplate). */
export function stripInjected(text: string): string {
  return cleanMessage(text)
}

/** True when the last sentence of an assistant message asks the person something. */
export function endsWithQuestion(text: string): boolean {
  const tail = text.trim().split(/\n/).pop() ?? ''
  return /[?？]\s*(\*\*)?\s*$/.test(tail)
}
