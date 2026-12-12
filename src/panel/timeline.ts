// Builds the drawn timeline from turns and shots. Pure: unit-tested in Node.
import type { CommitRef, Milestone, Shot, TimelineData, Turn } from '../protocol'
import { dayKey, dayLabel, duration } from '../ui/format'

export type TimelineItem =
  | { kind: 'now'; at: number }
  | { kind: 'date'; key: string; label: string }
  | { kind: 'gap'; ms: number; label: string }
  | { kind: 'turn'; turn: Turn }
  /** A run of folded turns: `+N` while closed; while `open`, a button that folds them again, drawn above them. */
  | { kind: 'fold'; id: string; ids: string[]; count: number; role: Turn['role']; open: boolean }
  | { kind: 'shot'; shot: Shot }
  | { kind: 'commit'; commit: CommitRef }
  /** A bot chat's worker, pull request or item, on one line. */
  | { kind: 'milestone'; milestone: Milestone }

/** The one-click filters above the timeline. */
export type TimelineFilter = 'all' | 'questions' | 'shots' | 'files' | 'commits'

export const TIMELINE_FILTERS: { id: TimelineFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'questions', label: 'Questions' },
  { id: 'shots', label: 'Shots' },
  { id: 'files', label: 'Files' },
  { id: 'commits', label: 'Commits' }
]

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
  /** Commits made while the session ran, drawn in place. */
  commits?: readonly CommitRef[]
  /** Only questions, shots, turns that wrote files, or commits; nothing folds then. */
  filter?: TimelineFilter
  /** A bot chat's milestones, drawn in place (only under `All`). */
  milestones?: readonly Milestone[]
}

type Entry = { at: number; turn?: Turn; shot?: Shot; commit?: CommitRef; milestone?: Milestone }

/** A worker's `worker_done` mail and the CLI's record of that worker finishing are one event when this close. */
export const SAME_EVENT_MS = 10 * 60 * 1000

/**
 * A turn that is one `worker_done` mail alone: its mail line and at most the first line of its
 * body, nothing typed before or after it (a sentence the person added after the payload stays).
 */
function soloMail(t: Turn): boolean {
  if (t.role !== 'user' || t.mail?.kind !== 'worker_done' || !t.dispatchId) return false
  const lines = t.text.split('\n').filter((line) => line.trim())
  return t.text.startsWith('✉ ') && lines.length <= 2 && (t.text.match(/^✉ /gm) ?? []).length === 1
}

/**
 * The turns of a bot chat to draw: a worker's `worker_done` mail is left out only when it pairs,
 * one to one, with the milestone of that same worker finishing. The mail is alone in its turn (no
 * other mail, no words of the person) and names its dispatch; within `SAME_EVENT_MS` of each other,
 * exactly one finished milestone carries that dispatch and exactly one such mail names it. The
 * milestone has its report, pull request and workspace. Anything else stays.
 */
export function withoutDoubledMail(turns: readonly Turn[], milestones: readonly Milestone[]): Turn[] {
  const settled = milestones.filter((m) => (m.kind === 'done' || m.kind === 'failed') && m.dispatchIds?.length)
  if (!settled.length) return [...turns]
  const mails = turns.filter(soloMail)
  const near = (a: { at: number }, b: { at: number }) => Math.abs(a.at - b.at) <= SAME_EVENT_MS
  const milestonesOf = (t: Turn) => settled.filter((m) => m.dispatchIds!.includes(t.dispatchId!) && near(m, t))
  const mailsOf = (m: Milestone) => mails.filter((t) => m.dispatchIds!.includes(t.dispatchId!) && near(m, t))
  const hidden = new Set<string>()
  for (const t of mails) {
    const pair = milestonesOf(t)
    if (pair.length !== 1) continue
    const back = mailsOf(pair[0]!)
    if (back.length === 1 && back[0] === t) hidden.add(t.id)
  }
  return turns.filter((t) => !hidden.has(t.id))
}

/** True when an entry shows under `filter`. */
function shows(entry: Entry, filter: TimelineFilter): boolean {
  if (filter === 'all') return true
  if (entry.milestone) return filter === 'questions' && entry.milestone.kind === 'ask'
  if (filter === 'questions') return !!entry.turn?.state
  if (filter === 'shots') return !!entry.shot
  if (filter === 'commits') return !!entry.commit
  return !!entry.turn?.files?.length
}

/** How many items a filter keeps, for the count on its chip. */
export function filterCount(
  turns: readonly Turn[],
  shots: readonly Shot[],
  commits: readonly CommitRef[],
  filter: TimelineFilter
): number {
  if (filter === 'all') return turns.length + shots.length + commits.length
  if (filter === 'questions') return turns.filter((t) => t.state).length
  if (filter === 'shots') return shots.length
  if (filter === 'commits') return commits.length
  return turns.filter((t) => t.files?.length).length
}

function foldable(turn: Turn): boolean {
  return !turn.state && !turn.mail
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
  const filter = options.filter ?? 'all'
  const entries: Entry[] = [
    ...turns.map((turn): Entry => ({ at: turn.at, turn })),
    ...shots.map((shot): Entry => ({ at: shot.at, shot })),
    ...(options.commits ?? []).map((commit): Entry => ({ at: commit.at, commit })),
    ...(options.milestones ?? []).map((milestone): Entry => ({ at: milestone.at, milestone }))
  ]
    .filter((entry) => shows(entry, filter))
    .sort((a, b) => b.at - a.at || (a.turn && b.turn ? (order.get(b.turn.id) ?? 0) - (order.get(a.turn.id) ?? 0) : 0))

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
    if (entry.milestone) {
      items.push({ kind: 'milestone', milestone: entry.milestone })
      lastAt = entry.at
      i++
      continue
    }
    if (entry.shot || entry.commit) {
      items.push(entry.shot ? { kind: 'shot', shot: entry.shot } : { kind: 'commit', commit: entry.commit! })
      lastAt = entry.at
      i++
      continue
    }
    const turn = entry.turn!
    items.push({ kind: 'turn', turn })
    lastAt = entry.at
    i++
    if (filter !== 'all' || !foldable(turn)) continue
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
