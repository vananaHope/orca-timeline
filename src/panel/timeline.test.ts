import { assert, test } from 'orca/testing'
import type { Shot, TimelineData, Turn } from '../protocol'
import { ago, dayLabel, duration } from '../ui/format'
import { clampPercent, keyStep } from '../ui/slider'
import {
  ATTENTION_TICK_MS,
  canSummarize,
  clearShots,
  isFrameVisible,
  loadSessionParts,
  PairLoadGate,
  refreshesQuietly,
  tickRefreshes,
  TimelineRefreshGate,
  type PanelView
} from './refresh'
import { buildTimeline, filterCount, joinOlderPage, mergeTurnPages, refreshTimeline, toggleFold } from './timeline'

const BASE = new Date(2026, 11, 12, 9, 0).getTime()
const min = (m: number) => BASE + m * 60_000

function turn(id: number, role: Turn['role'], m: number, state?: Turn['state']): Turn {
  return {
    id: `t${id}`,
    role,
    agent: 'claude',
    at: min(m),
    text: `${role} ${id}`,
    tools: [],
    ...(state ? { state } : {})
  }
}

const shot: Shot = {
  id: 'c2hvdA',
  fileName: 'a.png',
  path: '/a.png',
  title: 'Shot',
  note: '',
  url: null,
  at: min(16),
  mime: 'image/png',
  size: 1,
  source: 'folder'
}

function kinds(items: ReturnType<typeof buildTimeline>): string[] {
  return items.map((i) =>
    i.kind === 'turn'
      ? i.turn.id
      : i.kind === 'fold'
        ? `${i.open ? '-' : '+'}${i.count}`
        : i.kind === 'gap'
          ? `gap${i.label}`
          : i.kind === 'commit'
            ? `c:${i.commit.short}`
            : i.kind
  )
}

test('timeline: newest first with Now, a date header, gap markers and shots in place', () => {
  const turns = [turn(0, 'user', 0), turn(1, 'assistant', 1), turn(2, 'user', 80), turn(3, 'assistant', 81)]
  const items = buildTimeline(turns, [shot], { now: min(90), gapMs: 20 * 60_000, expanded: new Set() })
  assert.deepEqual(kinds(items), ['now', 'date', 't3', 't2', 'gap(1h 4m)', 'shot', 't1', 't0'])
})

test('timeline: consecutive turns of one speaker fold behind +N and open on demand', () => {
  const turns = [turn(0, 'user', 0), turn(1, 'assistant', 1), turn(2, 'assistant', 2), turn(3, 'assistant', 3)]
  const folded = buildTimeline(turns, [], { now: min(5), gapMs: 60 * 60_000, expanded: new Set() })
  assert.deepEqual(kinds(folded), ['now', 'date', 't3', '+2', 't0'])
  const expanded = new Set<string>()
  const fold = folded.find((i) => i.kind === 'fold')!
  assert.equal(fold.kind === 'fold' && fold.id, 'fold-t1', 'named by its oldest turn')
  if (fold.kind === 'fold') toggleFold(expanded, fold)
  const open = buildTimeline(turns, [], { now: min(5), gapMs: 60 * 60_000, expanded })
  assert.deepEqual(kinds(open), ['now', 'date', 't3', '-2', 't2', 't1', 't0'], 'the fold stays above, to fold again')
  const again = open.find((i) => i.kind === 'fold')!
  if (again.kind === 'fold') toggleFold(expanded, again)
  assert.equal(expanded.size, 0)
  assert.deepEqual(kinds(buildTimeline(turns, [], { now: min(5), gapMs: 60 * 60_000, expanded })), kinds(folded))
})

test('timeline: an opened run stays open when the same speaker adds a turn on top', () => {
  const turns = [turn(0, 'user', 0), turn(1, 'assistant', 1), turn(2, 'assistant', 2), turn(3, 'assistant', 3)]
  const expanded = new Set<string>()
  const fold = buildTimeline(turns, [], { now: min(5), gapMs: 60 * 60_000, expanded }).find((i) => i.kind === 'fold')!
  if (fold.kind === 'fold') toggleFold(expanded, fold)
  const grown = [...turns, turn(4, 'assistant', 4)]
  const items = buildTimeline(grown, [], { now: min(6), gapMs: 60 * 60_000, expanded })
  assert.deepEqual(kinds(items), ['now', 'date', 't4', '-3', 't3', 't2', 't1', 't0'])
  const again = items.find((i) => i.kind === 'fold')!
  assert.equal(again.kind === 'fold' && again.id, 'fold-t1', 'same fold, same key for focus and scroll')
})

test('timeline: a turn that asks or waits is never folded away', () => {
  const turns = [
    turn(0, 'assistant', 0),
    turn(1, 'assistant', 1, 'asked'),
    turn(2, 'assistant', 2),
    turn(3, 'assistant', 3)
  ]
  const items = buildTimeline(turns, [], { now: min(5), gapMs: 60 * 60_000, expanded: new Set() })
  assert.deepEqual(kinds(items), ['now', 'date', 't3', '+1', 't1', 't0'])
})

test('timeline: one header per day', () => {
  const turns = [turn(0, 'user', -24 * 60), turn(1, 'user', 0)]
  const items = buildTimeline(turns, [], { now: min(1), gapMs: 60 * 60_000, expanded: new Set() })
  assert.deepEqual(
    items.filter((i) => i.kind === 'date').map((i) => (i.kind === 'date' ? i.label : '')),
    ['Today', 'Yesterday']
  )
})

test('format: durations, relative times, day labels', () => {
  assert.equal(duration(62 * 60_000), '1h 2m')
  assert.equal(duration(45 * 60_000), '45m')
  assert.equal(duration(51 * 3_600_000), '2d 3h')
  assert.equal(ago(min(0), min(0) + 10_000), 'just now')
  assert.equal(ago(min(0), min(125)), '2h ago')
  assert.equal(dayLabel(new Date(2026, 11, 9).getTime(), min(0)), 'Wed, Dec 9')
})

test('slider: keyboard steps and bounds', () => {
  assert.equal(keyStep('ArrowLeft', false, 50), 48)
  assert.equal(keyStep('ArrowRight', true, 95), 100)
  assert.equal(keyStep('Home', false, 40), 0)
  assert.equal(keyStep('a', false, 40), null)
  assert.equal(clampPercent(-5), 0)
  assert.equal(clampPercent(Number.NaN), 50)
})

test('refresh: Haiku may start only while the Timeline tab shows in a visible panel', () => {
  const view = (over: Partial<PanelView> = {}): PanelView => ({
    visible: true,
    view: 'session',
    tab: 'timeline',
    ...over
  })
  assert.equal(canSummarize(view()), true)
  assert.equal(canSummarize(view({ visible: false })), false, 'hidden (whenHidden: keep)')
  assert.equal(canSummarize(view({ tab: 'deliverables' })), false, 'Deliverables tab')
  assert.equal(canSummarize(view({ view: 'active' })), false, 'All active')
  assert.equal(isFrameVisible({ visibilityState: 'visible' }, { innerWidth: 320, innerHeight: 600 }), true)
  assert.equal(isFrameVisible({ visibilityState: 'hidden' }, { innerWidth: 320, innerHeight: 600 }), false)
  assert.equal(isFrameVisible({ visibilityState: 'visible' }, { innerWidth: 0, innerHeight: 0 }), false)
})

test('refresh: changes heard while the Timeline is out of sight load once, when it shows again', () => {
  const gate = new TimelineRefreshGate()
  const shown: PanelView = { visible: true, view: 'session', tab: 'timeline' }
  assert.equal(gate.request(shown), true, 'visible Timeline: load now')
  assert.equal(gate.request({ ...shown, visible: false }), false, 'hidden: kept')
  assert.equal(gate.request({ ...shown, tab: 'deliverables' }), false, 'Deliverables: kept')
  assert.equal(gate.request({ ...shown, view: 'active' }), false, 'All active: kept')
  assert.equal(gate.hasPending, true)
  assert.equal(gate.resume({ ...shown, tab: 'deliverables' }), true, 'Deliverables shows: its timeline loads once')
  assert.equal(gate.resume({ ...shown, tab: 'deliverables' }), false, 'and only once; the summary still waits')
  assert.equal(gate.resume(shown), true, 'back on Timeline: one load')
  assert.equal(gate.resume(shown), false, 'nothing kept any more')
  assert.equal(gate.hasPending, false)
})

test('pages: a refreshed first page keeps the older turns the person loaded', () => {
  const older = [turn(0, 'user', 0), turn(1, 'assistant', 1), turn(2, 'user', 2)]
  const newer = [turn(2, 'user', 2), turn(3, 'assistant', 3)]
  assert.deepEqual(
    mergeTurnPages(older, newer).map((t) => t.id),
    ['t0', 't1', 't2', 't3']
  )
  assert.deepEqual(
    mergeTurnPages([], newer).map((t) => t.id),
    ['t2', 't3']
  )
})

test('refresh: a failed summary never keeps the timeline from showing, nor the other way round', async () => {
  const failed = await loadSessionParts(
    async () => ({ turns: 3 }),
    async () => {
      throw new Error('summary answer too large')
    }
  )
  assert.deepEqual(failed.timeline, { turns: 3 })
  assert.equal(failed.card, null)
  assert.match(String(failed.cardError), /too large/)
  assert.equal(failed.timelineError, null)
  const noTimeline = await loadSessionParts(
    () => Promise.reject(new Error('not in the focused workspace')),
    async () => ({ goal: 'g' })
  )
  assert.equal(noTimeline.timeline, null)
  assert.deepEqual(noTimeline.card, { goal: 'g' })
  assert.match(String(noTimeline.timelineError), /focused workspace/)
})

function page(turns: Turn[], window: number, olderCursor: number | null): TimelineData {
  return {
    session: { key: 'claude:s' } as TimelineData['session'],
    turns,
    shots: [],
    commits: [],
    attention: [],
    progress: null,
    stats: null,
    userPromptCount: 0,
    olderCursor,
    totalTurns: turns.length,
    truncated: window > 0,
    window
  }
}

test('pages: older pages join only within the same transcript window; a slid tail starts over', () => {
  const shown = page([turn(10, 'user', 10), turn(11, 'assistant', 11)], 500, 8)
  const older = page([turn(8, 'user', 8), turn(9, 'assistant', 9)], 500, 6)
  assert.deepEqual(
    joinOlderPage(shown, older)!.turns.map((t) => t.id),
    ['t8', 't9', 't10', 't11']
  )
  assert.equal(joinOlderPage(shown, page(older.turns, 900, 6)), null, 'a page of another window is not joined')

  const loaded = { ...shown, turns: [...older.turns, ...shown.turns], olderCursor: 6 }
  const sameWindow = refreshTimeline(
    loaded,
    page([turn(11, 'assistant', 11), turn(12, 'user', 12)], 500, 9),
    'claude:s'
  )
  assert.deepEqual(
    sameWindow.turns.map((t) => t.id),
    ['t8', 't9', 't10', 't11', 't12']
  )
  assert.equal(sameWindow.olderCursor, 6)
  // The tail slid: the refreshed page stands alone; its cursor counts from the new window.
  const slid = refreshTimeline(loaded, page([turn(11, 'assistant', 11), turn(12, 'user', 12)], 900, 3), 'claude:s')
  assert.deepEqual(
    slid.turns.map((t) => t.id),
    ['t11', 't12']
  )
  assert.equal(slid.olderCursor, 3)
})

test('inline compare: a pair is asked for once; after a failure only Retry or another pair asks again', () => {
  const gate = new PairLoadGate()
  assert.equal(gate.start('a|b'), true)
  assert.equal(gate.start('a|b'), false, 'no second request while it loads')
  assert.equal(gate.fail('a|b', 'image changed or not found'), true)
  assert.deepEqual(gate.stateOf('a|b'), { kind: 'failed', error: 'image changed or not found' })
  for (let i = 0; i < 5; i += 1) assert.equal(gate.start('a|b'), false, 'redrawing a failed pair asks for nothing')
  gate.retry('a|b')
  assert.equal(gate.start('a|b'), true, 'Retry asks again')
  assert.equal(gate.start('c|d'), true, 'another pair asks at once')
  assert.equal(gate.fail('a|b', 'late'), false, 'the answer of a pair no longer shown changes nothing')
  assert.deepEqual(gate.stateOf('a|b'), { kind: 'idle' })
  assert.equal(gate.succeed('c|d'), true)
  assert.deepEqual(gate.stateOf('c|d'), { kind: 'idle' })
})

test('timeline: commits show in place; filters keep questions, shots, files or commits, and fold nothing', () => {
  const turns = [
    turn(0, 'user', 0),
    { ...turn(1, 'assistant', 1), files: ['src/a.ts'] },
    turn(2, 'assistant', 2),
    turn(3, 'assistant', 3, 'asked'),
    turn(4, 'assistant', 4)
  ]
  const commits = [{ hash: 'f'.repeat(40), short: 'fffffff', subject: 'feat', at: min(5), files: 1 }]
  const base = { now: min(30), gapMs: 60 * 60_000, expanded: new Set<string>(), commits }
  assert.deepEqual(kinds(buildTimeline(turns, [shot], base)), [
    'now',
    'date',
    'shot',
    'c:fffffff',
    't4',
    't3',
    't2',
    '+1',
    't0'
  ])
  assert.deepEqual(kinds(buildTimeline(turns, [shot], { ...base, filter: 'questions' })), ['now', 'date', 't3'])
  assert.deepEqual(kinds(buildTimeline(turns, [shot], { ...base, filter: 'shots' })), ['now', 'date', 'shot'])
  assert.deepEqual(kinds(buildTimeline(turns, [shot], { ...base, filter: 'files' })), ['now', 'date', 't1'])
  assert.deepEqual(kinds(buildTimeline(turns, [shot], { ...base, filter: 'commits' })), ['now', 'date', 'c:fffffff'])
  assert.equal(filterCount(turns, [shot], commits, 'all'), 7)
  assert.equal(filterCount(turns, [shot], commits, 'questions'), 1)
  assert.equal(filterCount(turns, [shot], commits, 'shots'), 1)
  assert.equal(filterCount(turns, [shot], commits, 'files'), 1)
  assert.equal(filterCount(turns, [shot], commits, 'commits'), 1)
})

test('refresh: Deliverables still reloads the timeline (Questions, Stuck); the summary waits for Timeline', () => {
  const deliverables: PanelView = { visible: true, view: 'session', tab: 'deliverables' }
  assert.equal(refreshesQuietly(deliverables), true)
  assert.equal(canSummarize(deliverables), false, 'no Haiku run from Deliverables')
  assert.equal(refreshesQuietly({ ...deliverables, visible: false }), false, 'a hidden panel waits')
  assert.equal(refreshesQuietly({ ...deliverables, tab: 'timeline' }), false, 'the Timeline loads through the gate')
  assert.equal(refreshesQuietly({ ...deliverables, view: 'active' }), false)
})

test('refresh: a running session is looked at again every minute so Stuck shows in time; others are not', () => {
  assert.ok(ATTENTION_TICK_MS <= 60_000)
  assert.equal(tickRefreshes({ running: true }), true)
  assert.equal(tickRefreshes({ running: false }), false)
  assert.equal(tickRefreshes(null), false)
  // No timeline loaded yet (another session was picked while hidden): the listed session decides.
  assert.equal(tickRefreshes(null, { running: true }), true)
  assert.equal(tickRefreshes(undefined, { running: false }), false)
  assert.equal(tickRefreshes({ running: false }, { running: true }), false, 'the loaded timeline is newer')
})

test('refresh: hidden on Deliverables, a session switch loads its timeline and Questions when the panel shows', () => {
  const gate = new TimelineRefreshGate()
  const deliverables: PanelView = { visible: true, view: 'session', tab: 'deliverables' }
  const hidden = { ...deliverables, visible: false }
  // Another session took the place while the panel was hidden: nothing loads yet.
  assert.equal(gate.request(hidden), false)
  assert.equal(refreshesQuietly(hidden), false)
  // Shown again, still on Deliverables: the new session's timeline loads (no summary yet).
  assert.equal(gate.resume(deliverables), true)
  assert.equal(canSummarize(deliverables), false, 'the load is quiet: Haiku does not start')
  assert.equal(gate.resume(deliverables), false, 'a resize or focus later loads nothing more')
  // A tick on Deliverables loads quietly at once and keeps the summary for the Timeline.
  assert.equal(gate.request(deliverables) || refreshesQuietly(deliverables), true)
  assert.equal(gate.resume(deliverables), false)
  assert.equal(gate.resume({ ...deliverables, tab: 'timeline' }), true, 'the Timeline then loads with its summary')
})

test('shots: another workspace shows no shot, folder, page or pair of the previous one until its own load', () => {
  const shot = { id: 'old' }
  const state = {
    shots: [shot, { id: 'old-2' }],
    shotsFolder: '<screenshotsDir>/previous',
    shotsNext: 2,
    shotsTotal: 9,
    before: shot,
    after: { id: 'old-2' }
  }
  clearShots(state)
  assert.deepEqual(state, { shots: [], shotsFolder: null, shotsNext: null, shotsTotal: 0, before: null, after: null })
})
