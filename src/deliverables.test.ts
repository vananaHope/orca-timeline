import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { ACTIVE_GAP_MS, type ParsedTranscript } from './parsers/builder.ts'
import { attentionFor, sessionStats, STUCK_IDLE_MS, workspaceFiles } from './deliverables.ts'
import type { SessionInfo } from './protocol.ts'
import { link, sandbox, T0, write } from './test-fixtures.ts'

test('files: only plain files inside the workspace, relative, newest first, no links or escapes', () => {
  const box = sandbox()
  try {
    const ws = join(box.root, 'ws')
    const outside = write(join(box.root, 'secret.md'), '# not yours')
    write(join(ws, 'docs', 'plan.md'), '# plan')
    write(join(ws, 'src', 'a.ts'), 'a')
    write(join(ws, 'node_modules', 'x', 'index.js'), 'x')
    write(join(ws, '.session-timeline', 'c.shotcompare.json'), '{}')
    const real = join(box.root, 'elsewhere')
    mkdirSync(real, { recursive: true })
    write(join(real, 'linked.md'), 'linked')
    const linked = link(real, join(ws, 'via-link'), 'dir')
    const touches = [
      { path: join(ws, 'docs', 'plan.md'), kind: 'write' as const, at: T0 + 3 },
      { path: 'src/a.ts', kind: 'edit' as const, at: T0 + 2 },
      { path: 'src\\a.ts', kind: 'edit' as const, at: T0 + 1 },
      { path: '../secret.md', kind: 'write' as const, at: T0 },
      { path: outside, kind: 'write' as const, at: T0 },
      { path: 'node_modules/x/index.js', kind: 'edit' as const, at: T0 },
      { path: '.session-timeline/c.shotcompare.json', kind: 'write' as const, at: T0 },
      { path: 'via-link/linked.md', kind: 'write' as const, at: T0 },
      { path: 'gone.ts', kind: 'write' as const, at: T0 },
      { path: 'docs', kind: 'write' as const, at: T0 },
      { path: 'docs/plan.md', kind: 'delete' as const, at: T0 },
      { path: 'https://example.com/a.md', kind: 'write' as const, at: T0 }
    ]
    const files = workspaceFiles(touches, ws, process.platform)
    assert.deepEqual(
      files,
      [
        { path: 'docs/plan.md', name: 'plan.md', at: T0 + 3, kind: 'write', markdown: true },
        { path: 'src/a.ts', name: 'a.ts', at: T0 + 2, kind: 'edit', markdown: false }
      ],
      'outside, escaping, dependency, compare, missing, folder and deleted paths are left out; one path once'
    )
    if (linked) assert.ok(!files.some((f) => f.path.startsWith('via-link')), 'a path through a link is left out')
    assert.deepEqual(workspaceFiles(touches, null), [])
  } finally {
    box.dispose()
  }
})

test('files: a Windows drive path never names a file on macOS or Linux', () => {
  assert.deepEqual(workspaceFiles([{ path: 'C:\\w\\a.ts', kind: 'write', at: 1 }], '/w', 'linux'), [])
})

function parsed(over: Partial<ParsedTranscript> = {}): ParsedTranscript {
  return {
    agent: 'claude',
    sessionId: 's',
    cwd: '/w',
    workspaces: [],
    title: null,
    firstPrompt: null,
    turns: [{ id: 'a1', role: 'assistant', agent: 'claude', at: T0, text: 'Should I merge it?', tools: [] }],
    links: [],
    references: [],
    imagePaths: [],
    userPromptCount: 1,
    promptTimes: [T0],
    startedAt: T0 - 60_000,
    updatedAt: T0,
    truncated: false,
    bytes: 1,
    tailStart: 0,
    progress: null,
    files: [],
    openQuestion: null,
    failureStreak: 0,
    activeMs: 0,
    ...over
  }
}

function info(state: SessionInfo['state'], running = true): SessionInfo {
  return {
    key: 'claude:s',
    agent: 'claude',
    sessionId: 's',
    title: 't',
    createdAt: T0,
    updatedAt: T0,
    running,
    state,
    terminalId: 'term-1',
    hasTranscript: true
  }
}

test('attention: an open question tool, with its options and terminal', () => {
  const items = attentionFor(
    parsed({
      openQuestion: {
        question: 'Which colour?',
        options: [{ label: 'Green', description: null, recommended: true }],
        more: 2,
        at: T0
      }
    }),
    info('waiting'),
    T0 + 60_000
  )
  assert.equal(items.length, 1)
  assert.deepEqual(
    [
      items[0]!.kind,
      items[0]!.title,
      items[0]!.reason,
      items[0]!.detail,
      items[0]!.terminalId,
      items[0]!.options.length
    ],
    ['question', 'Which colour?', 'asked', '+2 more questions', 'term-1', 1]
  )
  assert.deepEqual(
    attentionFor(parsed({ openQuestion: { question: 'Old?', options: [], more: 0, at: T0 } }), info(null, false), T0),
    [],
    'a finished session asks nothing now'
  )
})

test('attention: a waiting agent asks with its last message; a blocked one is also stuck', () => {
  const waiting = attentionFor(parsed(), info('waiting'), T0)
  assert.deepEqual(
    waiting.map((i) => [i.kind, i.reason, i.title]),
    [['question', 'waiting', 'Should I merge it?']]
  )
  const blocked = attentionFor(parsed(), info('blocked'), T0)
  assert.deepEqual(
    blocked.map((i) => [i.kind, i.reason]),
    [
      ['question', 'waiting'],
      ['stuck', 'blocked']
    ]
  )
  assert.deepEqual(attentionFor(parsed(), info('done'), T0), [])
})

test('attention: working without news for 15 minutes, or failing again and again, is stuck', () => {
  assert.deepEqual(attentionFor(parsed(), info('working'), T0 + STUCK_IDLE_MS - 1), [])
  const idle = attentionFor(parsed(), info('working'), T0 + STUCK_IDLE_MS)
  assert.deepEqual(
    idle.map((i) => [i.kind, i.reason, i.since]),
    [['stuck', 'idle', T0]]
  )
  const failing = attentionFor(parsed({ failureStreak: 4 }), info('working'), T0 + 1000)
  assert.deepEqual(
    failing.map((i) => [i.kind, i.reason, i.title]),
    [['stuck', 'failures', '4 tool calls failed in a row']]
  )
  assert.deepEqual(attentionFor(parsed({ failureStreak: 2 }), info('working'), T0 + 1000), [])
  assert.deepEqual(
    attentionFor(parsed({ failureStreak: 9 }), info(null, false), T0),
    [],
    'not running: nothing to fix now'
  )
})

test('stats: counts at once, without Haiku', () => {
  assert.deepEqual(sessionStats(parsed({ activeMs: 2 * ACTIVE_GAP_MS }), { files: 6, commits: 2, shots: 1 }), {
    turnCount: 1,
    fileCount: 6,
    commitCount: 2,
    shotCount: 1,
    activeMs: 2 * ACTIVE_GAP_MS
  })
  assert.deepEqual(sessionStats(null, { files: 0, commits: 0, shots: 0 }).turnCount, 0)
})
