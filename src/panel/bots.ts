// What the panel shows of bots, computed apart from the DOM: mail and milestone lines, the answer
// text a quick reply copies, the pull request links it may open. Pure: unit-tested in Node.
import type {
  BotDecision,
  BotQuestion,
  BotsOverview,
  MailRef,
  Milestone,
  PanelMode,
  QuestionOption,
  WorkerSource
} from '../protocol'

/** The icon of a piece of agent mail by its kind. */
export function mailIcon(kind: string): string {
  if (kind === 'worker_done') return '✓'
  if (kind === 'escalation') return '⚠'
  if (kind === 'question' || kind === 'decision_gate') return '?'
  if (kind === 'handoff') return '↪'
  return '✉'
}

/** One line for a mail turn: `↪ Reviewer Bot · PR #7 merged`. */
export function mailLine(mail: MailRef): string {
  return `${mailIcon(mail.kind)} ${mail.from}${mail.subject ? ` · ${mail.subject}` : ` · ${mail.kind}`}`
}

/** The tone a milestone row is drawn in. */
export function milestoneTone(m: Pick<Milestone, 'kind'>): 'ok' | 'bad' | 'ask' | 'info' {
  if (m.kind === 'done' || m.kind === 'item') return 'ok'
  if (m.kind === 'failed') return 'bad'
  if (m.kind === 'ask') return 'ask'
  return 'info'
}

/**
 * What a quick reply copies: its label, or with several decisions in one question, which
 * decision it answers too (`<question> → <label>`), as Orca's own quick reply posts it.
 */
export function replyText(decisions: readonly BotDecision[], decision: BotDecision, option: QuestionOption): string {
  return decisions.length > 1 ? `${decision.question} → ${option.label}` : option.label
}

/** Only a GitHub pull request address the worker made: the panel opens nothing else. */
export function isPullUrl(url: string | null | undefined): url is string {
  return typeof url === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url)
}

/** The small tag naming which worker a file, commit or shot came from. */
export function sourceTag(
  worker: string | null | undefined,
  workers: readonly WorkerSource[] | undefined
): string | null {
  if (!worker) return null
  return workers?.find((w) => w.id === worker)?.label ?? null
}

/**
 * How many questions wait, as the panel writes it: every bot's together, even those the answer
 * left out (`questionsTotal`); `500+` when the CLI had more than were read.
 */
export function waitingCount(overview: BotsOverview | null): string | null {
  if (!overview?.available) return null
  const total = Math.max(overview.questionsTotal ?? 0, overview.questions.length)
  if (!total) return null
  return `${total}${overview.questionsMore ? '+' : ''}`
}

/** A line under the questions when not all of them are listed, or null when all are. */
export function questionsNote(overview: BotsOverview | null): string | null {
  const count = waitingCount(overview)
  if (!overview || !count || !overview.questionsTruncated) return null
  return `Showing the oldest ${overview.questions.length} of ${count} questions: the rest show here as these are answered.`
}

/**
 * The key a question's own answer draft is kept under: its id (bot and item) and the question
 * event, so a new question on the same item starts from an empty draft.
 */
export function answerDraftKey(q: Pick<BotQuestion, 'id' | 'eventId' | 'since'>): string {
  return JSON.stringify([q.id, q.eventId ?? `at:${q.since}`])
}

/**
 * What a mail turn holds besides the mail line and the first line of its body: words the person
 * added (after the payload, or a second mail's line), shown under the row so nothing is hidden
 * behind it. Null when the turn is the mail alone.
 */
export function mailExtra(text: string): string | null {
  const lines = text.split('\n').filter((line) => line.trim())
  return lines.length > 2 ? lines.slice(2).join(' ') : null
}

/** `? 2 needs you · 3 workers` for the Bots & Workers tab and the strip. */
export function botsLine(overview: BotsOverview | null): string | null {
  if (!overview?.available) return null
  const working = overview.workers.filter((w) => w.live && /working|running/i.test(w.state)).length
  const waiting = waitingCount(overview)
  const parts = [waiting ? `${waiting} needs you` : null, `${working} worker${working === 1 ? '' : 's'}`].filter(
    Boolean
  )
  return parts.join(' · ')
}

/** What the panel shows, as far as a switch goes: the workspace, its mode, the session picked. */
export type ShownPlace = { workspace: string | null; mode: PanelMode; key: string | null }

/**
 * What a new listing or pick makes the panel drop at once, before anything new arrives: another
 * workspace or session drops the old timeline and its sheets; any switch drops the old shots (a
 * failing request for the new ones never leaves the old thumbnails on show); a switch between bot
 * and coding mode closes the bot question sheets too.
 */
export function switchEffects(
  before: ShownPlace,
  after: ShownPlace
): { resetSession: boolean; forgetShots: boolean; closeQuestions: boolean } {
  const workspace = before.workspace !== after.workspace
  const session = before.key !== after.key
  const mode = before.mode !== after.mode
  return { resetSession: workspace || session, forgetShots: workspace || session || mode, closeQuestions: mode }
}
