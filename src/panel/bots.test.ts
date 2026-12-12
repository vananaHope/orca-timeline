import { assert, test } from 'orca/testing'
import type { BotsOverview, Milestone, Turn } from '../protocol'
import {
  answerDraftKey,
  botsLine,
  isPullUrl,
  mailExtra,
  mailLine,
  milestoneTone,
  questionsNote,
  replyText,
  sourceTag,
  switchEffects,
  waitingCount
} from './bots'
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
    text: '✉ worker_done · 11111111: Done\nBuilt it.',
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

test('bot timeline: a turn bundling several mails or the person’s words is never hidden; pairs are one to one', () => {
  const A = 'ctx_00000000000a'
  const B = 'ctx_00000000000b'
  const settledA = { ...milestone('settle', 19, 'done'), dispatchIds: [A] }
  const base = turn('x', 'user', 20, { kind: 'worker_done', from: '11111111', subject: 'Done' })
  const solo = (id: string, m: number, dispatchId = A): Turn => ({
    ...base,
    id,
    at: min(m),
    text: '✉ worker_done · 11111111: Done',
    dispatchId
  })
  // Two mails in one prompt: the second worker's report would go with it.
  const bundle: Turn = {
    ...solo('bundle', 20),
    text: '✉ worker_done · 11111111: Done\n✉ worker_done · 22222222: Also done'
  }
  // The person's own words before the mail.
  const typed: Turn = { ...solo('typed', 20), text: 'Please look at this first\n✉ worker_done · 11111111: Done' }
  assert.deepEqual(
    withoutDoubledMail([bundle], [settledA]).map((t) => t.id),
    ['bundle']
  )
  assert.deepEqual(
    withoutDoubledMail([typed], [settledA]).map((t) => t.id),
    ['typed']
  )
  // Two solo mails of one dispatch near one milestone: which one it doubles is unclear, both stay.
  assert.deepEqual(
    withoutDoubledMail([solo('first', 20), solo('again', 21)], [settledA]).map((t) => t.id),
    ['first', 'again']
  )
  // Two finished milestones carrying one dispatch near one mail: it stays too.
  const settledA2 = { ...milestone('settle-2', 21, 'failed'), dispatchIds: [A, B] }
  assert.deepEqual(
    withoutDoubledMail([solo('one', 20)], [settledA, settledA2]).map((t) => t.id),
    ['one']
  )
  // The person's sentence after the mail (kept by the cleaning below its line): never hidden.
  const after: Turn = {
    ...solo('after', 20),
    text: '✉ worker_done · 11111111: Done\nBuilt it.\nAlso check the dark theme.'
  }
  assert.deepEqual(
    withoutDoubledMail([after], [settledA]).map((t) => t.id),
    ['after']
  )
  // One mail, one milestone: hidden; a mail naming another task's dispatch stays.
  assert.deepEqual(
    withoutDoubledMail([solo('one', 20), solo('b', 20, B)], [settledA]).map((t) => t.id),
    ['b']
  )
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
    questionsTotal: 0,
    questionsTruncated: false,
    questionsMore: false,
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

test('bot panel: each question keeps its own answer draft, a new question on the same item starts empty', () => {
  const q = { id: 'Helper Bot#8', eventId: 'e1', since: 1 }
  assert.notEqual(answerDraftKey(q), answerDraftKey({ ...q, id: 'Helper Bot#9' }), 'another item')
  assert.notEqual(answerDraftKey(q), answerDraftKey({ ...q, eventId: 'e2' }), 'a new question on the same item')
  assert.notEqual(answerDraftKey({ ...q, eventId: null }), answerDraftKey({ ...q, eventId: null, since: 2 }))
  assert.equal(answerDraftKey(q), answerDraftKey({ ...q }))
  // A map of drafts, one per question: switching questions never mixes them.
  const drafts = new Map<string, string>()
  drafts.set(answerDraftKey(q), 'merge it')
  assert.equal(drafts.get(answerDraftKey({ ...q, id: 'Reviewer Bot#8' })), undefined)
})

test('bot panel: the question count is the whole total, with a note when not all are listed', () => {
  const base: BotsOverview = {
    available: true,
    notice: null,
    bots: [],
    questions: [],
    questionsTotal: 0,
    questionsTruncated: false,
    questionsMore: false,
    workers: [],
    at: 0
  }
  const q = (item: number) => ({
    id: `b#${item}`,
    bot: 'b',
    item,
    title: 't',
    context: '',
    decisions: [],
    chatTitle: null,
    since: item,
    eventId: null,
    workspaceId: null,
    terminalId: null
  })
  const cut = { ...base, questions: [q(1), q(2)], questionsTotal: 100, questionsTruncated: true }
  assert.equal(waitingCount(cut), '100')
  assert.equal(botsLine(cut), '100 needs you · 0 workers')
  assert.match(questionsNote(cut) ?? '', /oldest 2 of 100/)
  assert.equal(waitingCount({ ...cut, questionsTotal: 500, questionsMore: true }), '500+')
  const whole = { ...base, questions: [q(1)], questionsTotal: 1 }
  assert.equal(waitingCount(whole), '1')
  assert.equal(questionsNote(whole), null)
  assert.equal(waitingCount(base), null)
})

test('bot panel: words added after a mail show under its row; the mail alone adds nothing', () => {
  assert.equal(mailExtra('✉ worker_done · 11111111: Done\nBuilt it.'), null)
  assert.equal(mailExtra('✉ worker_done · 11111111: Done'), null)
  assert.equal(
    mailExtra('✉ worker_done · 11111111: Done\nBuilt it.\nAlso check the dark theme.'),
    'Also check the dark theme.'
  )
})
