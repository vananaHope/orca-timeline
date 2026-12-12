// The three parsers share one cleaning and activity layer: noise never reaches a Turn, and the
// checklist, written files, open question and failures come out of synthetic transcripts.
import { assert, test } from 'orca/testing'
import { buildExcerpt } from '../redact.ts'
import {
  agyNoisyEntries,
  claudeNoisyEntries,
  codexNoisyEntries,
  evasiveSecretUrls,
  sensitiveUrls,
  T0
} from '../test-fixtures.ts'
import { parseAntigravityEntries } from './antigravity.ts'
import { parseClaudeEntries } from './claude.ts'
import { codexOutputOk, codexPatchOk, parseCodexEntries } from './codex.ts'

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
      ['user', '✉ worker_done · 1a2b3c4d: Session timeline redesign done\nAll checks pass; nothing left.'],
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
    updatedAt: parsed.progress!.updatedAt,
    counts: { done: 1, in_progress: 1, blocked: 0, pending: 1 }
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
      ['user', '✉ question · coordinator: Which port?\nShould the dev server use 5173 or 3000?', []],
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

test('codex: a patch that failed verification or that the user turned down is not a success', () => {
  for (const failed of [
    'apply_patch verification failed: Failed to find expected lines in src/a.ts',
    'patch rejected by user',
    'The patch was rejected',
    'Declined by the user',
    JSON.stringify({ output: 'apply_patch verification failed: no such file', metadata: { exit_code: 0 } }),
    { output: 'patch rejected by user' },
    { status: 'error' }
  ]) {
    assert.equal(codexOutputOk(failed), false, JSON.stringify(failed))
  }
  assert.equal(codexOutputOk('Exit code: 0\nSuccess. Updated the following files:\nA src/a.ts'), true)
  assert.equal(
    codexOutputOk(JSON.stringify({ output: 'Success. Updated the following files', metadata: { exit_code: 0 } })),
    true
  )
})

test('codex: a file whose apply_patch output reports a failed verification or a refusal is left out', () => {
  const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
  const item = (m: number, payload: Record<string, unknown>) => ({ timestamp: at(m), type: 'response_item', payload })
  const patch = (id: string | null, file: string) =>
    item(1, {
      type: 'custom_tool_call',
      name: 'apply_patch',
      ...(id ? { call_id: id } : {}),
      input: `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch`
    })
  const output = (id: string | null, text: string) =>
    item(2, { type: 'custom_tool_call_output', ...(id ? { call_id: id } : {}), output: text })
  const parsed = parseCodexEntries(
    [
      { timestamp: at(0), type: 'session_meta', payload: { id: 'x2', cwd: '/w/app' } },
      patch('v1', 'verify.ts'),
      patch('r1', 'refused.ts'),
      patch('j1', 'json.ts'),
      patch('ok', 'good.ts'),
      patch(null, 'unnamed.ts'),
      patch(null, 'unanswered.ts'),
      output('v1', 'apply_patch verification failed: Failed to find expected lines in verify.ts'),
      output('r1', 'patch rejected by user'),
      output('j1', JSON.stringify({ output: 'apply_patch verification failed', metadata: { exit_code: 0 } })),
      output('ok', 'Exit code: 0\nSuccess. Updated the following files:\nA good.ts'),
      output(null, 'apply_patch verification failed: no call id either')
    ] as Record<string, unknown>[],
    'x2'
  )
  assert.deepEqual(
    parsed.files.map((f) => f.path),
    ['good.ts'],
    'only the patch that applied counts; one with no id and no result counts neither'
  )
})

test('claude: a Write whose call and result carry no id counts only when its result succeeded', () => {
  const base = { cwd: '/w/app', sessionId: 'c9', isSidechain: false, userType: 'external' }
  const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
  const write = (m: number, file: string) => ({
    ...base,
    type: 'assistant',
    timestamp: at(m),
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', name: 'Write', input: { file_path: `/w/app/${file}` } }]
    }
  })
  const result = (m: number, extra: Record<string, unknown>) => ({
    ...base,
    type: 'user',
    timestamp: at(m),
    message: { role: 'user', content: [{ type: 'tool_result', content: 'done', ...extra }] }
  })
  const parsed = parseClaudeEntries(
    [
      { ...base, type: 'user', timestamp: at(0), message: { role: 'user', content: 'Write the files' } },
      write(1, 'failed.md'),
      result(2, { is_error: true, content: 'EACCES: permission denied' }),
      write(3, 'tool-error.md'),
      result(4, { content: '<tool_use_error>File has not been read yet</tool_use_error>' }),
      write(5, 'written.md'),
      result(6, {}),
      write(7, 'no-result.md')
    ] as Record<string, unknown>[],
    'c9'
  )
  assert.deepEqual(
    parsed.files.map((f) => f.path),
    ['/w/app/written.md'],
    'a failed Write, or one with no result yet, is never on the file list'
  )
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

// ---- tool calls matched to their results by call id ----

const claudeBase = { cwd: '/w/app', sessionId: 'c1', isSidechain: false, userType: 'external' }
const claudeUser = (m: number, content: unknown, extra: Record<string, unknown> = {}) => ({
  ...claudeBase,
  ...extra,
  type: 'user',
  timestamp: new Date(T0 + m * 60_000).toISOString(),
  message: { role: 'user', content }
})
const claudeAssistant = (m: number, content: unknown[]) => ({
  ...claudeBase,
  type: 'assistant',
  timestamp: new Date(T0 + m * 60_000).toISOString(),
  message: { role: 'assistant', content }
})
const result = (id: string, content: unknown, isError = false) => ({
  type: 'tool_result',
  tool_use_id: id,
  content,
  ...(isError ? { is_error: true } : {})
})

test('claude: a write whose result failed lists no file; one still running lists none yet', () => {
  const parsed = parseClaudeEntries(
    [
      claudeUser(0, 'Write the docs'),
      claudeAssistant(1, [
        { type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: '/w/app/ok.md', content: '#' } },
        { type: 'tool_use', id: 'w2', name: 'Write', input: { file_path: '/w/app/denied.md', content: '#' } },
        { type: 'tool_use', id: 'w3', name: 'Edit', input: { file_path: '/w/app/pending.md' } }
      ]),
      claudeUser(2, [result('w2', 'Permission denied', true), result('w1', 'File created')])
    ] as Record<string, unknown>[],
    'c1'
  )
  assert.deepEqual(
    parsed.files.map((f) => f.path),
    ['/w/app/ok.md']
  )
  assert.deepEqual(parsed.turns.find((t) => t.role === 'assistant')?.files, ['/w/app/ok.md'])
})

test('claude: only the question call’s own result answers it; another tool’s result leaves it open', () => {
  const ask = {
    type: 'tool_use',
    id: 'q1',
    name: 'AskUserQuestion',
    input: { questions: [{ question: 'Ship today?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
  }
  const entries = [
    claudeUser(0, 'Plan the release'),
    claudeAssistant(1, [ask, { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/w/app/a.ts' } }]),
    claudeUser(2, [result('r1', 'export {}')])
  ]
  const open = parseClaudeEntries(entries as Record<string, unknown>[], 'c1')
  assert.equal(open.openQuestion?.question, 'Ship today?', 'the Read result answers nothing')
  const answered = parseClaudeEntries(
    [...entries, claudeUser(3, [result('q1', 'User answered: Yes')])] as Record<string, unknown>[],
    'c1'
  )
  assert.equal(answered.openQuestion, null)
})

test('claude: TaskCreate takes the id its result reports; a failed TaskCreate adds no step', () => {
  const parsed = parseClaudeEntries(
    [
      claudeUser(0, 'Track the work'),
      claudeAssistant(1, [
        { type: 'tool_use', id: 'k1', name: 'TaskCreate', input: { subject: 'Write the parser' } },
        { type: 'tool_use', id: 'k2', name: 'TaskCreate', input: { subject: 'Never made' } },
        { type: 'tool_use', id: 'k3', name: 'TaskCreate', input: { subject: 'Draw the bar' } }
      ]),
      claudeUser(2, [result('k1', 'Task #7 created successfully: Write the parser')]),
      claudeUser(2, [result('k2', 'Error: task list is full', true)]),
      claudeUser(2, [result('k3', 'ok')], { toolUseResult: { task: { id: '12', subject: 'Draw the bar' } } }),
      claudeAssistant(3, [
        { type: 'tool_use', id: 'u1', name: 'TaskUpdate', input: { taskId: '7', status: 'completed' } },
        { type: 'tool_use', id: 'u2', name: 'TaskUpdate', input: { taskId: '12', status: 'in_progress' } },
        // A count-based guess would name the second task "2": that id is no task here.
        { type: 'tool_use', id: 'u3', name: 'TaskUpdate', input: { taskId: '2', status: 'completed' } }
      ])
    ] as Record<string, unknown>[],
    'c1'
  )
  assert.deepEqual(parsed.progress?.steps, [
    { text: 'Write the parser', status: 'done' },
    { text: 'Draw the bar', status: 'in_progress' }
  ])
})

test('codex: a patch whose call failed or a declined FileChange lists no file', () => {
  const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
  const item = (m: number, payload: Record<string, unknown>) => ({ timestamp: at(m), type: 'response_item', payload })
  const parsed = parseCodexEntries(
    [
      { timestamp: at(0), type: 'session_meta', payload: { id: 'x1', cwd: '/w/app' } },
      item(1, {
        type: 'custom_tool_call',
        name: 'apply_patch',
        call_id: 'p1',
        input: '*** Begin Patch\n*** Add File: good.ts\n+x\n*** End Patch'
      }),
      item(1, {
        type: 'custom_tool_call',
        name: 'apply_patch',
        call_id: 'p2',
        input: '*** Begin Patch\n*** Add File: bad.ts\n+x\n*** End Patch'
      }),
      item(2, { type: 'custom_tool_call_output', call_id: 'p2', output: 'Exit code: 1\npatch rejected' }),
      item(2, { type: 'custom_tool_call_output', call_id: 'p1', output: 'Exit code: 0\nDone' }),
      {
        timestamp: at(3),
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'FileChange', id: 'fc1', status: 'declined', changes: { 'declined.ts': { type: 'add' } } }
        }
      }
    ] as Record<string, unknown>[],
    'x1'
  )
  assert.deepEqual(
    parsed.files.map((f) => f.path),
    ['good.ts']
  )
})

test('antigravity: a write the next step reports failed lists no file', () => {
  const step = (i: number, extra: Record<string, unknown>) => ({
    step_index: i,
    source: 'MODEL',
    status: 'DONE',
    created_at: new Date(T0 + i * 60_000).toISOString(),
    ...extra
  })
  const parsed = parseAntigravityEntries(
    [
      step(0, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Write two files' }),
      step(1, {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'write_to_file', args: { TargetFile: '/w/app/first.md' } },
          { name: 'write_to_file', args: { TargetFile: '/w/app/second.md' } }
        ]
      }),
      step(2, { type: 'CODE_ACTION', status: 'DONE' }),
      step(3, { type: 'CODE_ACTION', status: 'ERROR' })
    ] as Record<string, unknown>[],
    'g1',
    { workspaces: ['/w/app'] }
  )
  assert.deepEqual(
    parsed.files.map((f) => f.path),
    ['/w/app/first.md']
  )
})

test('links: a URL with a secret in it (token, user:password, signature) is never listed', () => {
  const parsed = parseClaudeEntries(
    [
      claudeUser(
        0,
        `See https://example.com/docs and ${sensitiveUrls.query} and ${sensitiveUrls.userinfo} and ${sensitiveUrls.fragment} and ${sensitiveUrls.signature}`
      )
    ] as Record<string, unknown>[],
    'c1'
  )
  assert.deepEqual(
    parsed.links.map((l) => l.url),
    ['https://example.com/docs']
  )
})

test('codex: URL secrets a plain name check misses never reach turns, links or the Haiku excerpt', () => {
  const { urls, values } = evasiveSecretUrls()
  const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
  const parsed = parseCodexEntries(
    [
      { timestamp: at(0), type: 'session_meta', payload: { id: 'x3', cwd: '/w/app' } },
      {
        timestamp: at(1),
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Open ${urls[0]}` }] }
      },
      ...urls.map((url, i) => ({
        timestamp: at(2 + i),
        type: 'response_item',
        payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Done: ${url}` }] }
      }))
    ] as Record<string, unknown>[],
    'x3'
  )
  const seen = JSON.stringify([parsed.turns, parsed.links, parsed.firstPrompt])
  for (const value of values) assert.ok(!seen.includes(value), 'masked in turns, first prompt and links')
  assert.equal(parsed.links.filter((l) => /e[0-4]\.example\.com/.test(l.url)).length, 0, 'none is listed')
  const excerpt = buildExcerpt({ title: 'T', firstPrompt: parsed.firstPrompt, turns: parsed.turns })
  for (const value of values) assert.ok(!excerpt.includes(value))
})

test('codex: an apply_patch output counts only with evidence it was applied and no failure said', () => {
  for (const failed of [
    'Failed to write file src/a.ts',
    'apply_patch failed: permission denied',
    'Exit code: 0\nFailed to write file src/a.ts',
    JSON.stringify({ output: 'apply_patch failed: permission denied', metadata: { exit_code: 0 } }),
    JSON.stringify({ output: 'Success. Updated the following files:\nM a.ts', metadata: { exit_code: 1 } }),
    'Updated the files, I think',
    '',
    { status: 'declined' },
    { status: undefined }
  ]) {
    assert.equal(codexPatchOk(failed), false, JSON.stringify(failed))
  }
  for (const applied of [
    'Success. Updated the following files:\nA src/error-handler.ts\nM src/failed-jobs.ts',
    'Exit code: 0\nWall time: 0.1s\nOutput:\nSuccess. Updated the following files:\nM a.ts',
    JSON.stringify({ output: 'Done', metadata: { exit_code: 0 } }),
    { status: 'completed' }
  ]) {
    assert.equal(codexPatchOk(applied), true, JSON.stringify(applied))
  }
})

test('codex: a patch whose output says it could not write lists no file, named or not', () => {
  const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
  const item = (m: number, payload: Record<string, unknown>) => ({ timestamp: at(m), type: 'response_item', payload })
  const patch = (id: string | null, file: string) =>
    item(1, {
      type: 'custom_tool_call',
      name: 'apply_patch',
      ...(id ? { call_id: id } : {}),
      input: `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch`
    })
  const output = (id: string | null, text: string) =>
    item(2, { type: 'custom_tool_call_output', ...(id ? { call_id: id } : {}), output: text })
  const parsed = parseCodexEntries(
    [
      { timestamp: at(0), type: 'session_meta', payload: { id: 'x4', cwd: '/w/app' } },
      patch('w1', 'src/a.ts'),
      patch('p1', 'src/b.ts'),
      patch('s1', 'src/error-handler.ts'),
      patch('q1', 'src/quiet.ts'),
      patch(null, 'src/unnamed.ts'),
      item(1, { type: 'function_call', name: 'shell', arguments: '{"command":["ls"]}' }),
      output('w1', 'Failed to write file src/a.ts'),
      output('p1', 'apply_patch failed: permission denied'),
      output('s1', 'Success. Updated the following files:\nM src/error-handler.ts'),
      output('q1', 'no word on it'),
      output(null, 'apply_patch failed: permission denied'),
      output(null, 'plain listing')
    ] as Record<string, unknown>[],
    'x4'
  )
  assert.deepEqual(
    parsed.files.map((f) => f.path),
    ['src/error-handler.ts'],
    'only the patch whose output shows it applied is a deliverable'
  )
  assert.equal(parsed.failureStreak, 0, 'a shell with ordinary output is no failure')
})
