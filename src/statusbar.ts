// The status bar badge: agents waiting on the person and agents running, in every workspace. Pure: unit-tested.
import type { AgentState } from './protocol.ts'

export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
export type StatusBarState = { text: string; tone: StatusBarTone; tooltip: string }

/**
 * `? 2 waiting · 3 active` while agents need the person (warning when one is blocked, accent when
 * they only wait), `3 active` while they work, and a quiet `Timeline` when none runs.
 */
export function statusBarState(
  agents: readonly { state: AgentState }[],
  bots: { needsYou: number; workers: number; more?: boolean } | null = null
): StatusBarState {
  // A local bot's Needs you items come first: they wait on the person until answered in Orca.
  // `more`: the CLI had more than were read, so the count is at least this many (`500+`).
  if (bots && bots.needsYou > 0) {
    const plus = bots.more ? '+' : ''
    const parts = [
      `${bots.needsYou}${plus} needs you`,
      bots.workers > 0 ? `${bots.workers} worker${bots.workers > 1 ? 's' : ''}` : null
    ]
    return {
      text: `? ${parts.filter(Boolean).join(' · ')}`,
      tone: 'accent',
      tooltip: `Session Timeline: ${bots.needsYou}${plus} bot question${bots.needsYou > 1 ? 's' : ''} wait${bots.needsYou > 1 ? '' : 's'} on you${bots.workers ? `, ${bots.workers} worker${bots.workers > 1 ? 's' : ''} running` : ''}. Answer in the bot's chat. Click to open the Timeline.`
    }
  }
  const blocked = agents.filter((a) => a.state === 'blocked').length
  const waiting = agents.filter((a) => a.state === 'waiting').length + blocked
  const active = agents.filter((a) => a.state !== 'done').length
  if (waiting > 0) {
    const parts = [`${waiting} waiting`, active > waiting ? `${active} active` : null].filter(Boolean)
    return {
      text: `? ${parts.join(' · ')}`,
      tone: blocked > 0 ? 'warning' : 'accent',
      tooltip: `Session Timeline: ${waiting} agent${waiting > 1 ? 's' : ''} need${waiting > 1 ? '' : 's'} you${blocked ? ` (${blocked} blocked)` : ''}, ${active} running. Click to open the Timeline.`
    }
  }
  if (active > 0) {
    return {
      text: `${active} active`,
      tone: 'neutral',
      tooltip: `Session Timeline: ${active} agent${active > 1 ? 's' : ''} working. Click to open the Timeline.`
    }
  }
  return { text: 'Timeline', tone: 'neutral', tooltip: 'Session Timeline: no agent is running. Click to open it.' }
}
