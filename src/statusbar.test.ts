import { assert, test } from 'orca/testing'
import { statusBarState } from './statusbar.ts'

test('status bar: quiet with no agents, a count while they work', () => {
  assert.deepEqual(statusBarState([]).text, 'Timeline')
  assert.equal(statusBarState([]).tone, 'neutral')
  assert.equal(statusBarState([{ state: 'done' }]).text, 'Timeline', 'a finished agent is not active')
  const working = statusBarState([{ state: 'working' }, { state: 'working' }, { state: 'done' }])
  assert.deepEqual([working.text, working.tone], ['2 active', 'neutral'])
})

test('status bar: agents waiting on the person come first, warning when one is blocked', () => {
  const waiting = statusBarState([{ state: 'waiting' }, { state: 'waiting' }, { state: 'working' }])
  assert.deepEqual([waiting.text, waiting.tone], ['? 2 waiting · 3 active', 'accent'])
  const blocked = statusBarState([
    { state: 'blocked' },
    { state: 'working' },
    { state: 'working' },
    { state: 'working' }
  ])
  assert.deepEqual([blocked.text, blocked.tone], ['? 1 waiting · 4 active', 'warning'])
  assert.match(blocked.tooltip, /1 blocked/)
  const onlyWaiting = statusBarState([{ state: 'waiting' }])
  assert.equal(onlyWaiting.text, '? 1 waiting', 'no active count when every running agent waits')
})

test('status bar: the local bots’ Needs you questions come first, with their running workers', () => {
  const bots = statusBarState([{ state: 'working' }], { needsYou: 2, workers: 3 })
  assert.deepEqual([bots.text, bots.tone], ['? 2 needs you · 3 workers', 'accent'])
  assert.match(bots.tooltip, /Answer in the bot's chat/)
  assert.equal(statusBarState([], { needsYou: 1, workers: 1 }).text, '? 1 needs you · 1 worker')
  assert.equal(statusBarState([], { needsYou: 1, workers: 0 }).text, '? 1 needs you')
  // The CLI had more pages than were read: at least this many.
  assert.equal(statusBarState([], { needsYou: 500, workers: 0, more: true }).text, '? 500+ needs you')
  assert.equal(
    statusBarState([{ state: 'waiting' }], { needsYou: 0, workers: 2 }).text,
    '? 1 waiting',
    'no question: agents as before'
  )
  assert.equal(statusBarState([], null).text, 'Timeline', 'without the CLI: as before')
})
