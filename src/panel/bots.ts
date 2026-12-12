// What the panel shows of bots, computed apart from the DOM: mail and milestone lines, the answer
// text a quick reply copies, the pull request links it may open. Pure: unit-tested in Node.
import type { BotDecision, BotsOverview, MailRef, Milestone, QuestionOption, WorkerSource } from '../protocol'

/** The icon of a piece of agent mail by its kind. */
export function mailIcon(kind: string): string {
  if (kind === 'worker_done') return '✓'
  if (kind === 'escalation') return '⚠'
  if (kind === 'question' || kind === 'decision_gate') return '?'
  if (kind === 'handoff') return '↪'
  return '✉'
}

/** One line for a mail turn: `✓ QA, PR 담당 · PR #5 병합`. */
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

/** `? 2 needs you · 3 workers` for the Bots & Workers tab and the strip. */
export function botsLine(overview: BotsOverview | null): string | null {
  if (!overview?.available) return null
  const working = overview.workers.filter((w) => w.live && /working|running/i.test(w.state)).length
  const parts = [
    overview.questions.length ? `${overview.questions.length} needs you` : null,
    `${working} worker${working === 1 ? '' : 's'}`
  ].filter(Boolean)
  return parts.join(' · ')
}
