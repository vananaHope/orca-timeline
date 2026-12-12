// Reading a compare file in the editor. Pure: unit-tested in Node.
import type { CompareDescriptor, CompareFileSide } from '../protocol'

/**
 * The descriptor in a `.shotcompare.json` text, or null when it is not one. It holds only a
 * token, which the worker resolves to the two shots it approved for that comparison; anything
 * else in the file is ignored.
 */
export function parseCompareText(text: string): CompareDescriptor | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (v.kind !== 'session-timeline.compare' || v.version !== 3) return null
  if (typeof v.token !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(v.token)) return null
  return { kind: 'session-timeline.compare', version: 3, token: v.token }
}

/** `compare-<before>-vs-<after>.png`, safe as a file name. */
export function snapshotName(before: CompareFileSide, after: CompareFileSide): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'shot'
  return `compare-${slug(before.title)}-vs-${slug(after.title)}.png`
}
