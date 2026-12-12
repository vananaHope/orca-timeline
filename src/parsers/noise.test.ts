// The three parsers share one cleaning and activity layer: noise never reaches a Turn, and the
// checklist, written files, open question and failures come out of synthetic transcripts.
import { assert, test } from 'orca/testing'
import { agyNoisyEntries, claudeNoisyEntries, codexNoisyEntries } from '../test-fixtures.ts'
import { parseAntigravityEntries } from './antigravity.ts'
import { parseClaudeEntries } from './claude.ts'
import { codexOutputOk, parseCodexEntries } from './codex.ts'

const NOISE =
  /NO_REPLY|NO REPLY|\[Orca|SOUL\.md|<system-reminder|<SYSTEM_MESSAGE|<ADDITIONAL_METADATA|<USER_REQUEST|\[Payload|To give this worker|────/

test('claude: wrappers, notices and silent replies never become turns; mail folds to its subject', () => {
  const parsed = parseClaudeEntries(claudeNoisyEntries('/w/app', 'n1') as Record<string, unknown>[], 'n1')
  assert.deepEqual(
    parsed.turns.map((t) => [t.role, t.text]),
    [
      ['user', 'Add a progress bar to the panel'],
      ['assistant', 'Planning the work.'],
      ['user', 'Please also update the README.'],
      ['user', '✉ worker_done · 1a2b3c4d: Session timeline redesign done All checks pass; nothing left.'],
      ['assistant', 'Writing the bar.']
    ]
  )
  assert.ok(parsed.turns.every((t) => !NOISE.test(t.text)))
  assert.equal(parsed.userPromptCount, 3, 'a notice-only message is no prompt')
  assert.equal(parsed.firstPrompt, 'Add a progress bar to the panel')
})

test('claude: TodoWrite progress, written files, the open AskUserQuestion and a failed tool call', () => {
  const parsed = parseClaudeEntries(claudeNoisyEntries('/w/app', 'n1') as Record<string, unknown>[], 'n1')
  assert.deepEqual(parsed.progress, {
    steps: [
      { text: 'Parse the checklist', status: 'done' },
      { text: 'Draw the bar', status: 'in_progress' },
      { text: 'Write tests', status: 'pending' }
    ],
    done: 1,
    total: 3,
    percent: 33,
    updatedAt: parsed.progress!.updatedAt
  })
  assert.deepEqual(
    parsed.files.map((f) => [f.path, f.kind]),
    [
      ['src/panel/bar.ts', 'edit'],
      ['/w/app/docs/progress.md', 'write']
    ]
  )
  const last = parsed.turns.at(-1)!
  assert.deepEqual(last.files, ['/w/app/docs/progress.md', 'src/panel/bar.ts'])
  assert.equal(last.state, 'asked')
  assert.equal(parsed.openQuestion?.question, 'Which colour should done steps use?')
  assert.deepEqual(
    parsed.openQuestion?.options.map((o) => [o.label, o.recommended]),
    [
      ['Green (Recommended)', true],
      ['Blue', false]
    ]
  )
  assert.equal(parsed.failureStreak, 1)
  assert.ok(parsed.activeMs >= 10 * 60_000 && parsed.activeMs <= 11 * 60_000)
})

test('claude: an answered question is closed, and a success ends a run of failures', () => {
  const entries = claudeNoisyEntries('/w/app', 'n1') as Record<string, unknown>[]
  const answered = [
    ...entries,
    {
      cwd: '/w/app',
      type: 'user',
      timestamp: '2026-12-12T02:12:00.000Z',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't5', content: 'Green' }] }
    }
  ]
  const parsed = parseClaudeEntries(answered, 'n1')
  assert.equal(parsed.openQuestion, null)
  assert.equal(parsed.failureStreak, 0)
})

test('codex: wrappers and NO REPLY go; update_plan, apply_patch files, mail and failing commands', () => {
  const parsed = parseCodexEntries(codexNoisyEntries('/w/app', 'c9') as Record<string, unknown>[], 'c9')
  assert.deepEqual(
    parsed.turns.map((t) => [t.role, t.text, t.tools]),
    [
      ['user', 'Port the parser to Rust', []],
      ['assistant', '', ['update_plan', 'apply_patch']],
      ['user', '✉ question · coordinator: Which port? Should the dev server use 5173 or 3000?', []],
      ['assistant', '', ['shell']]
    ]
  )
  assert.ok(parsed.turns.every((t) => !NOISE.test(t.text)))
  assert.deepEqual(
    parsed.progress?.steps.map((s) => s.status),
    ['done', 'in_progress', 'pending'],
    'a cancelled step leaves the list'
  )
  assert.equal(parsed.progress?.percent, 33)
  assert.deepEqual(
    parsed.files.map((f) => [f.path, f.kind]),
    [
      ['README.md', 'edit'],
      ['crates/parser/src/lib.rs', 'write']
    ]
  )
  assert.equal(parsed.failureStreak, 3)
  assert.equal(parsed.openQuestion, null)
})

test('codex: tool output success from exit codes, JSON metadata and status', () => {
  assert.equal(codexOutputOk('Exit code: 0\nok'), true)
  assert.equal(codexOutputOk('Exit code: 2\nboom'), false)
  assert.equal(codexOutputOk(JSON.stringify({ output: 'x', metadata: { exit_code: 1 } })), false)
  assert.equal(codexOutputOk({ type: 'CommandExecution', exit_code: 0 }), true)
  assert.equal(codexOutputOk({ status: 'failed' }), false)
  assert.equal(codexOutputOk('plain output'), true)
})

test('antigravity: USER_REQUEST and metadata unwrapped, notices and silent replies gone, steps and question kept', () => {
  const parsed = parseAntigravityEntries(agyNoisyEntries() as Record<string, unknown>[], 'g1', {
    workspaces: ['file:///C:/work/app']
  })
  assert.deepEqual(
    parsed.turns.map((t) => [t.role, t.text, t.tools, t.state ?? null]),
    [
      ['user', 'Tidy the settings page', [], null],
      ['assistant', 'Starting with the layout.', ['update_steps', 'write_to_file', 'ask_question'], 'asked']
    ]
  )
  assert.equal(parsed.userPromptCount, 1, 'a request holding only a system message is no prompt')
  assert.deepEqual(
    parsed.progress?.steps.map((s) => [s.text, s.status]),
    [
      ['Audit the page', 'done'],
      ['Fix spacing', 'blocked']
    ]
  )
  assert.deepEqual(
    parsed.files.map((f) => f.path),
    ['C:\\work\\app\\docs\\settings.md']
  )
  assert.equal(parsed.openQuestion?.question, 'Keep the old toggle?')
  assert.deepEqual(
    parsed.openQuestion?.options.map((o) => o.label),
    ['Yes', 'No']
  )
})
