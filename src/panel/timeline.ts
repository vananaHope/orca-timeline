// Builds the drawn timeline from turns and shots. Pure: unit-tested in Node.
import type { Shot, TimelineData, Turn } from '../protocol'
import { dayKey, dayLabel, duration } from '../ui/format'

export type TimelineItem =
  | { kind: 'now'; at: number }
  | { kind: 'date'; key: string; label: string }
  | { kind: 'gap'; ms: number; label: string }
  | { kind: 'turn'; turn: Turn }
  /** A run of folded turns: `+N` while closed; while `open`, a button that folds them again, drawn above them. */
  | { kind: 'fold'; id: string; ids: string[]; count: number; role: Turn['role']; open: boolean }
  | { kind: 'shot'; shot: Shot }

/** Zoom levels: gaps shorter than `gapMs` are not marked; `lines` is how much text a turn shows. */
export const ZOOM_LEVELS = [
  { gapMs: 4 * 60 * 60 * 1000, lines: 1, thumb: 64 },
  { gapMs: 60 * 60 * 1000, lines: 2, thumb: 96 },
  { gapMs: 20 * 60 * 1000, lines: 4, thumb: 140 },
  { gapMs: 5 * 60 * 1000, lines: 10, thumb: 220 }
] as const

export type TimelineOptions = {
  now: number
  gapMs: number
  /** Ids of folded turns the person opened: a run stays open while any of its turns is in it. */
  expanded: ReadonlySet<string>
}

type Entry = { at: number; turn?: Turn; shot?: Shot }

function foldable(turn: Turn): boolean {
  return !turn.state
}

/**
 * Newest first: `Now`, then a date header per day, a gap marker between events further apart than
 * `gapMs`, and runs of consecutive turns by the same speaker folded behind a `+N` after the first;
 * an opened run keeps its fold item above its turns, to fold it again. Turns that ask or wait on
 * the person are never folded.
 */
export function buildTimeline(
  turns: readonly Turn[],
  shots: readonly Shot[],
  options: TimelineOptions
): TimelineItem[] {
  const order = new Map(turns.map((turn, index) => [turn.id, index]))
  const entries: Entry[] = [
    ...turns.map((turn): Entry => ({ at: turn.at, turn })),
    ...shots.map((shot): Entry => ({ at: shot.at, shot }))
  ].sort((a, b) => b.at - a.at || (a.turn && b.turn ? (order.get(b.turn.id) ?? 0) - (order.get(a.turn.id) ?? 0) : 0))

  const items: TimelineItem[] = [{ kind: 'now', at: options.now }]
  let lastDay: string | null = null
  let lastAt: number | null = null
  let i = 0
  while (i < entries.length) {
    const entry = entries[i]!
    const day = dayKey(entry.at)
    if (lastAt !== null && lastAt - entry.at >= options.gapMs && day === lastDay) {
      items.push({ kind: 'gap', ms: lastAt - entry.at, label: `(${duration(lastAt - entry.at)})` })
    }
    if (day !== lastDay) {
      items.push({ kind: 'date', key: day, label: dayLabel(entry.at, options.now) })
      lastDay = day
    }
    if (entry.shot) {
      items.push({ kind: 'shot', shot: entry.shot })
      lastAt = entry.at
      i++
      continue
    }
    const turn = entry.turn!
    items.push({ kind: 'turn', turn })
    lastAt = entry.at
    i++
    if (!foldable(turn)) continue
    // The rest of the run: same speaker, same day, no gap, no shot between, nothing asking.
    const run: Turn[] = []
    let j = i
    let prevAt = entry.at
    while (j < entries.length) {
      const next = entries[j]!
      if (!next.turn || next.turn.role !== turn.role || !foldable(next.turn)) break
      if (dayKey(next.at) !== day || prevAt - next.at >= options.gapMs) break
      run.push(next.turn)
      prevAt = next.at
      j++
    }
    if (!run.length) continue
    // Named by its oldest turn: a new turn by the same speaker joins the run at the top and keeps it open.
    const ids = run.map((t) => t.id)
    const open = ids.some((id) => options.expanded.has(id))
    items.push({ kind: 'fold', id: `fold-${ids[ids.length - 1]}`, ids, count: run.length, role: turn.role, open })
    if (open) for (const t of run) items.push({ kind: 'turn', turn: t })
    lastAt = prevAt
    i = j
  }
  return items
}

/** Opens a folded run by adding its turns to `expanded`, or folds it again by taking them out. */
export function toggleFold(expanded: Set<string>, fold: { ids: readonly string[]; open: boolean }): void {
  for (const id of fold.ids) {
    if (fold.open) expanded.delete(id)
    else expanded.add(id)
  }
}

export function agentName(agent: Turn['agent']): string {
  return agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex' : 'Antigravity'
}

/**
 * A refreshed first page of turns, with the older turns the person loaded before kept below it:
 * the refreshed page wins for any turn it holds.
 */
export function mergeTurnPages(older: readonly Turn[], newer: readonly Turn[]): Turn[] {
  if (!older.length) return [...newer]
  const ids = new Set(newer.map((t) => t.id))
  const first = newer[0]?.at ?? Number.POSITIVE_INFINITY
  return [...older.filter((t) => !ids.has(t.id) && t.at <= first), ...newer]
}

/**
 * A refreshed newest page of `key`, with the older turns the person loaded kept below it, but
 * only when both come from the same part of the transcript (`window`): the tail of a huge file
 * slides as it grows, and turns of an earlier tail would not line up with the new one.
 */
export function refreshTimeline(previous: TimelineData | null, next: TimelineData, key: string): TimelineData {
  const keep =
    previous !== null &&
    previous.session?.key === key &&
    previous.window === next.window &&
    previous.turns.length > next.turns.length
  return keep && previous
    ? { ...next, turns: mergeTurnPages(previous.turns, next.turns), olderCursor: previous.olderCursor }
    : next
}

/**
 * The shown timeline with an older page joined below it, or null when the page comes from
 * another part of the transcript than the one shown: then the timeline is loaded again instead.
 */
export function joinOlderPage(shown: TimelineData, older: TimelineData): TimelineData | null {
  if (older.window !== shown.window) return null
  return { ...shown, turns: mergeTurnPages(older.turns, shown.turns), olderCursor: older.olderCursor }
}
