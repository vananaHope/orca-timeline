// What the panel shows, computed apart from the DOM: counts, the progress bar, the agent strip,
// the Deliverables filters, and the drill-down sheets. Pure: unit-tested in Node.
import type {
  ActiveWorkspace,
  Deliverables,
  Progress,
  QuestionOption,
  SessionStats,
  StepStatus,
  WorkspaceRef
} from '../protocol'
import { duration } from '../ui/format'

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** `14 turns · 6 files · 2 commits · 42m active` (shots only when there are some). */
export function statsLine(stats: SessionStats | null | undefined): string {
  if (!stats) return ''
  const parts = [plural(stats.turnCount, 'turn'), plural(stats.fileCount, 'file'), plural(stats.commitCount, 'commit')]
  if (stats.shotCount) parts.push(plural(stats.shotCount, 'shot'))
  if (stats.activeMs >= 60_000) parts.push(`${duration(stats.activeMs)} active`)
  return parts.join(' · ')
}

export type ProgressSegment = { status: StepStatus; count: number; percent: number }

/** The order the bar draws its parts in: done, then in progress, blocked and waiting. */
const SEGMENT_ORDER: StepStatus[] = ['done', 'in_progress', 'blocked', 'pending']

/**
 * The coloured parts of the progress bar, in drawing order, without empty ones: from the whole
 * checklist's counts, so a list longer than the steps carried still draws every step.
 */
export function progressSegments(progress: Progress | null | undefined): ProgressSegment[] {
  if (!progress?.total) return []
  const counted = progress.counts
  const countOf = (status: StepStatus) =>
    counted ? counted[status] : progress.steps.filter((s) => s.status === status).length
  const total = counted ? SEGMENT_ORDER.reduce((n, status) => n + counted[status], 0) : progress.steps.length
  if (!total) return []
  return SEGMENT_ORDER.map((status) => {
    const count = countOf(status)
    return { status, count, percent: (count / total) * 100 }
  }).filter((s) => s.count > 0)
}

/** `3 of 7 steps done`. */
export function progressLabel(progress: Progress): string {
  return `${progress.done} of ${plural(progress.total, 'step')} done`
}

export type DeliverableFilter = 'all' | 'shots' | 'files' | 'commits'

/** The Deliverables filter chips with their counts; without a session only All and Shots. */
export function deliverableFilters(
  d: Pick<Deliverables, 'files' | 'commits'>,
  shotsTotal: number,
  hasSession: boolean
): { id: DeliverableFilter; label: string; n: number }[] {
  const all: { id: DeliverableFilter; label: string; n: number }[] = [
    { id: 'all', label: 'All', n: 0 },
    { id: 'shots', label: 'Shots', n: shotsTotal },
    { id: 'files', label: 'Files', n: d.files.length },
    { id: 'commits', label: 'Commits', n: d.commits.length }
  ]
  return hasSession ? all : all.filter((x) => x.id === 'all' || x.id === 'shots')
}

/**
 * The count on the Deliverables tab: shots, files and commits. Before the deliverables load, the
 * session's stats stand in for them.
 */
export function deliverableCount(
  d: Pick<Deliverables, 'files' | 'commits'> | null,
  stats: Pick<SessionStats, 'fileCount' | 'commitCount'> | null | undefined,
  shotsTotal: number,
  hasSession: boolean
): number {
  if (!hasSession) return shotsTotal
  if (d) return d.files.length + d.commits.length + shotsTotal
  return stats ? stats.fileCount + stats.commitCount + shotsTotal : 0
}

export type AgentStrip = {
  /** `2 agents working · 1 waiting`, or `No agents running`. */
  text: string
  /** Where they run: `repo/branch`, or `3 workspaces`. */
  where: string | null
  working: number
  waiting: number
}

/** The one-line strip under the header: agents running in every workspace, those waiting first. */
export function agentStrip(active: readonly ActiveWorkspace[], focused: WorkspaceRef | null = null): AgentStrip {
  const agents = active.flatMap((w) => w.agents.map((a) => ({ ...a, workspace: w })))
  const waiting = agents.filter((a) => a.state === 'waiting' || a.state === 'blocked').length
  const working = agents.filter((a) => a.state === 'working').length
  const busy = active.filter((w) => w.agents.some((a) => a.state !== 'done'))
  if (!working && !waiting) return { text: 'No agents running', where: null, working, waiting }
  const parts = [working ? `${plural(working, 'agent')} working` : null, waiting ? `${waiting} waiting` : null]
  const one = busy.length === 1 ? busy[0]! : null
  const name = (w: { project: string | null; name: string; branch: string | null }) =>
    [w.project ?? w.name, w.branch].filter(Boolean).join('/')
  const where = one ? name(one) : busy.length > 1 ? `${busy.length} workspaces` : focused ? name(focused) : null
  return { text: parts.filter(Boolean).join(' · '), where, working, waiting }
}

/** A drill-down sheet: what it shows, where the panel was (its reading position), and the control that opened it. */
export type SheetEntry<T, P> = { sheet: T; position: P; opener: string | null }

/**
 * Sheets opened over the panel, deepest last. The panel underneath keeps its place: closing the
 * last sheet gives back the position and the opener noted when the first one opened.
 */
export class SheetStack<T, P = number> {
  private readonly entries: SheetEntry<T, P>[] = []

  get current(): T | null {
    return this.entries.at(-1)?.sheet ?? null
  }

  get depth(): number {
    return this.entries.length
  }

  open(sheet: T, position: P, opener: string | null = null): void {
    this.entries.push({ sheet, position, opener })
  }

  /** Replaces the sheet shown, keeping where the panel was. */
  replace(sheet: T): void {
    const top = this.entries.at(-1)
    if (top) top.sheet = sheet
  }

  /** `← Back`: one sheet closes; the panel's position comes back when it was the last. */
  back(): SheetEntry<T, P> | null {
    const entry = this.entries.pop() ?? null
    return this.entries.length ? null : entry
  }

  /** True when an open sheet matches: to close sheets that show what no longer applies. */
  some(match: (sheet: T) => boolean): boolean {
    return this.entries.some((entry) => match(entry.sheet))
  }

  /** Closes every sheet matching `match`, keeping the others in order. */
  drop(match: (sheet: T) => boolean): void {
    const kept = this.entries.filter((entry) => !match(entry.sheet))
    this.entries.length = 0
    this.entries.push(...kept)
  }

  /** `×`: every sheet closes; the panel's position from before the first comes back. */
  close(): SheetEntry<T, P> | null {
    const first = this.entries[0] ?? null
    this.entries.length = 0
    return first
  }
}

/**
 * Shots newest first, as the Timeline and the Shots grid both draw them: the shot sheet's → goes
 * down the list (to an older shot) wherever it was opened.
 */
export function shotsNewestFirst<S extends { at: number }>(shots: readonly S[]): S[] {
  return [...shots].sort((a, b) => b.at - a.at)
}

/** The shot `delta` steps from `index` in a list of `length`, or null past either end. */
export function shotStep(index: number, length: number, delta: number): number | null {
  const next = index + delta
  return next >= 0 && next < length ? next : null
}

/**
 * A settings field's draft once its save has answered: cleared (the field shows the saved value)
 * when it still holds what was sent; kept when the person typed on while the save ran.
 */
export function settledDraft(sent: string | null, current: string | null): string | null {
  return current === sent ? null : current
}

/** The rule agents follow to save screenshots the Timeline shows, for `CLAUDE.md` / `AGENTS.md`. */
export function screenshotRule(folder: string): string {
  const root = (folder.trim() || '~/screenshots').replace(/[\\/]+$/, '')
  return [
    '## Screenshots',
    '',
    `When you take a screenshot to check UI work, save it under \`${root}/<project name>/\` as`,
    '`YYYY-MM-DD-HHMM-<short-kebab-title>.png` (local time), and write a sibling `.json` with the same name:',
    '`{ "title": "<what the screen shows>", "note": "<what changed or what to look at>" }`.',
    'Save one before and one after a visual change, and mention the saved path in your reply.',
    ''
  ].join('\n')
}

/** An option's label without the "(Recommended)" marker the badge beside it already shows. */
export function optionLabel(option: QuestionOption): string {
  if (!option.recommended) return option.label
  const bare = option.label.replace(/\s*[([]\s*(recommended|추천|권장)\s*[)\]]\s*/gi, ' ').trim()
  return bare || option.label
}
