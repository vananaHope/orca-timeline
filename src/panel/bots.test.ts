import { assert, test } from 'orca/testing'
import type { BotsOverview, Milestone, Turn } from '../protocol'
import { botsLine, isPullUrl, mailLine, milestoneTone, replyText, sourceTag, switchEffects } from './bots'
import { buildTimeline, filterCount, SAME_EVENT_MS, withoutDoubledMail } from './timeline'

const BASE = new Date(2026, 11, 12, 9, 0).getTime()
const min = (m: number) => BASE + m * 60_000

function milestone(id: string, m: number, kind: Milestone['kind']): Milestone {
  return {
    id,
    at: min(m),
    kind,
    label: `${kind} ${id}`,
    detail: null,
    item: 7,
    agent: 'claude',
    prUrl: null,
    workspace: null
  }
}

function turn(id: string, role: Turn['role'], m: number, mail?: Turn['mail']): Turn {
  return { id, role, agent: 'claude', at: min(m), text: `${role} ${id}`, tools: [], ...(mail ? { mail } : {}) }
}

test('bot timeline: milestones sit between the turns by time; mail rows never fold into prompts', () => {
  const turns = [
    turn('u1', 'user', 0),
    turn('a1', 'assistant', 1),
    turn('m1', 'user', 20, { kind: 'handoff', from: 'Reviewer Bot', subject: 'PR merged' }),
    turn('u2', 'user', 21),
    turn('u3', 'user', 22)
  ]
  const items = buildTimeline(turns, [], {
    now: min(30),
    gapMs: 60 * 60_000,
    expanded: new Set(),
    milestones: [milestone('start', 2, 'start'), milestone('done', 19, 'done')]
  })
  assert.deepEqual(
    items.map((i) =>
      i.kind === 'turn'
        ? i.turn.id
        : i.kind === 'milestone'
          ? `◆${i.milestone.id}`
          : i.kind === 'fold'
            ? `+${i.count}`
            : i.kind
    ),
    ['now', 'date', 'u3', '+1', 'm1', '◆done', '◆start', 'a1', 'u1']
  )
  const asks = buildTimeline(turns, [], {
    now: min(30),
    gapMs: 60 * 60_000,
    expanded: new Set(),
    filter: 'questions',
    milestones: [milestone('q', 5, 'ask'), milestone('done', 19, 'done')]
  })
  assert.deepEqual(
    asks.filter((i) => i.kind === 'milestone').map((i) => i.kind === 'milestone' && i.milestone.id),
    ['q'],
    'the Questions filter keeps a bot question'
  )
  assert.equal(filterCount(turns, [], [], 'all'), 5)
})

test('bot timeline: a worker_done mail hides only behind the same worker’s done milestone', () => {
  const A = 'ctx_00000000000a'
  const B = 'ctx_00000000000b'
  const mail = (id: string, m: number, dispatchId?: string): Turn => ({
    ...turn(id, 'user', m, { kind: 'worker_done', from: '11111111', subject: 'Done' }),
    ...(dispatchId ? { dispatchId } : {})
  })
  const settledA = { ...milestone('settle', 19, 'done'), dispatchIds: [A] }
  const reply = turn('m3', 'user', 21, { kind: 'handoff', from: 'Reviewer Bot', subject: 'Merged' })
  const kept = withoutDoubledMail(
    [mail('same', 20, A), mail('other', 20, B), mail('unnamed', 20), mail('late', 60, A), reply],
    [settledA]
  )
  assert.deepEqual(
    kept.map((t) => t.id),
    ['other', 'unnamed', 'late', 'm3'],
    'another worker’s mail, a mail naming no dispatch, and one far from the milestone all stay'
  )
  // A milestone with no dispatch (an older answer) hides nothing.
  assert.equal(withoutDoubledMail([mail('same', 20, A)], [milestone('settle', 19, 'done')]).length, 1)
  assert.equal(withoutDoubledMail([mail('same', 20, A)], []).length, 1, 'without milestones (no CLI) the mail stays')
  assert.ok(SAME_EVENT_MS >= 5 * 60_000)
})

test('bot panel: a switch of mode drops the question sheets; any switch drops the old shots at once', () => {
  const bot = { workspace: 'wl-bot', mode: 'bot' as const, key: 'claude:chat-a' }
  assert.deepEqual(switchEffects(bot, { ...bot, key: 'claude:chat-b' }), {
    resetSession: true,
    forgetShots: true,
    closeQuestions: false
  })
  assert.deepEqual(switchEffects(bot, { workspace: 'wl-code', mode: 'workspace', key: 'claude:c1' }), {
    resetSession: true,
    forgetShots: true,
    closeQuestions: true
  })
  assert.deepEqual(switchEffects(bot, { ...bot, mode: 'workspace' }), {
    resetSession: false,
    forgetShots: true,
    closeQuestions: true
  })
  assert.deepEqual(switchEffects(bot, { ...bot }), { resetSession: false, forgetShots: false, closeQuestions: false })
})

test('bot panel: mail lines, tones, quick reply text and the only links it opens', () => {
  assert.equal(mailLine({ kind: 'worker_done', from: 'abc', subject: 'Done' }), '✓ abc · Done')
  assert.equal(mailLine({ kind: 'escalation', from: 'abc', subject: '' }), '⚠ abc · escalation')
  assert.equal(mailLine({ kind: 'handoff', from: 'QA Bot', subject: 'PR #5 merged' }), '↪ QA Bot · PR #5 merged')
  assert.equal(milestoneTone({ kind: 'failed' }), 'bad')
  assert.equal(milestoneTone({ kind: 'ask' }), 'ask')
  const one = { question: 'Merge?', options: [{ label: 'Yes', description: null, recommended: true }], multi: false }
  const two = { question: 'Tag?', options: [{ label: 'v1', description: null, recommended: false }], multi: false }
  assert.equal(replyText([one], one, one.options[0]!), 'Yes')
  assert.equal(replyText([one, two], two, two.options[0]!), 'Tag? → v1')
  assert.equal(isPullUrl('https://github.com/example/app/pull/7'), true)
  for (const bad of [
    'javascript:alert(1)',
    'https://github.com/example/app/pull/7?x=1',
    'https://evil.example/a/b/pull/1',
    null
  ]) {
    assert.equal(isPullUrl(bad), false)
  }
  assert.equal(
    sourceTag('ctx_1', [{ id: 'ctx_1', label: 'export-button', agent: null, state: null, live: true }]),
    'export-button'
  )
  assert.equal(sourceTag(null, []), null)
  const overview: BotsOverview = {
    available: true,
    notice: null,
    bots: [],
    questions: [],
    workers: [
      {
        id: 'a',
        bot: 'b',
        title: 't',
        agent: null,
        state: 'working',
        workspaceName: null,
        workspaceId: null,
        branch: null,
        live: true,
        prUrl: null,
        startedAt: null
      },
      {
        id: 'b',
        bot: 'b',
        title: 't',
        agent: null,
        state: 'completed',
        workspaceName: null,
        workspaceId: null,
        branch: null,
        live: false,
        prUrl: null,
        startedAt: null
      }
    ],
    at: 0
  }
  assert.equal(botsLine(overview), '1 worker')
  assert.equal(botsLine({ ...overview, available: false }), null)
})
