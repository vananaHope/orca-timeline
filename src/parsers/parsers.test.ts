import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  agyEntries,
  claudeEntries,
  iso,
  jsonl,
  codexItemEntries,
  codexLegacyEntries,
  fakeSecrets,
  pbConcat,
  pbField,
  sandbox,
  unsplit,
  writeAntigravity,
  writeClaude,
  writeCodex
} from '../test-fixtures.ts'
import {
  conversationWorkspaces,
  findAntigravityTranscripts,
  matchesAntigravityWorkspace,
  parseAntigravityEntries,
  readPbtxtTitle
} from './antigravity.ts'
import { MAX_TOOLS_PER_TURN, MAX_TRANSCRIPT_BYTES, parseTranscriptFile, TurnBuilder } from './builder.ts'
import { findClaudeTranscripts, parseClaudeEntries } from './claude.ts'
import { findCodexTranscripts, parseCodexEntries, readCodexTitles } from './codex.ts'

test('claude: prompts, assistant turns, tools, links, refs, images and the asked state', () => {
  const parsed = parseClaudeEntries(claudeEntries('/w/app', 's1') as Record<string, unknown>[], 's1')
  assert.equal(parsed.title, 'Dashboard dark mode')
  assert.equal(parsed.cwd, '/w/app')
  assert.equal(parsed.userPromptCount, 2, 'sidechain, meta, slash-command and tool-result rows are not prompts')
  assert.deepEqual(
    parsed.turns.map((t) => [t.role, t.text.slice(0, 24), t.tools, t.state ?? null]),
    [
      ['user', 'Build the dashboard dark', [], null],
      ['assistant', 'I will start with the th', ['Bash'], null],
      ['assistant', 'Opened https://github.co', [], null],
      ['user', 'Ship it?', [], null],
      ['assistant', '', ['AskUserQuestion'], 'asked']
    ]
  )
  assert.deepEqual(parsed.links.map((l) => l.url).sort(), [
    'https://github.com/acme/app/pull/34',
    'https://preview.example.com/dark'
  ])
  assert.ok(parsed.references.some((r) => r.kind === 'pr' && r.number === 34 && r.url?.endsWith('/pull/34')))
  assert.ok(parsed.references.some((r) => r.kind === 'issue' && r.number === 12 && !r.url))
  assert.deepEqual(
    parsed.imagePaths.map((i) => i.path),
    ['shots/after-dark.png']
  )
})

test('claude: finds transcripts by the exact cwd and keeps bot homes apart', () => {
  const box = sandbox()
  try {
    const ws = join(box.root, 'work', 'app')
    const bot = join(box.env.home, '.orca', 'bots', 'ceo')
    writeClaude(box.env, ws, 'mine')
    writeClaude(box.env, bot, 'bot-session')
    // Same encoded folder name, different recorded cwd: not this workspace.
    writeClaude(box.env, ws, 'other', claudeEntries(join(box.root, 'work', 'app-x'), 'other'))
    assert.deepEqual(
      findClaudeTranscripts(box.env, ws).map((t) => t.sessionId),
      ['mine']
    )
    assert.deepEqual(
      findClaudeTranscripts(box.env, bot).map((t) => t.sessionId),
      ['bot-session']
    )
    assert.deepEqual(findClaudeTranscripts(box.env, join(box.env.home)), [])
  } finally {
    box.dispose()
  }
})

test('codex: item_completed rollouts', () => {
  const parsed = parseCodexEntries(
    codexItemEntries('/w/app', 'c1') as Record<string, unknown>[],
    'fallback',
    'Login bug'
  )
  assert.equal(parsed.sessionId, 'c1')
  assert.equal(parsed.cwd, '/w/app')
  assert.equal(parsed.title, 'Login bug')
  assert.equal(parsed.userPromptCount, 1, 'environment context is not a prompt')
  assert.deepEqual(
    parsed.turns.map((t) => [t.role, t.tools, t.state ?? null]),
    [
      ['user', [], null],
      ['assistant', ['shell', 'apply_patch'], null],
      ['assistant', [], 'asked']
    ]
  )
  assert.ok(parsed.references.some((r) => r.kind === 'pr' && r.number === 9))
  assert.ok(parsed.references.some((r) => r.kind === 'issue' && r.number === 7))
})

test('codex: legacy user_message and agent_message rollouts', () => {
  const parsed = parseCodexEntries(codexLegacyEntries('/w/app', 'c2') as Record<string, unknown>[], 'c2')
  assert.deepEqual(
    parsed.turns.map((t) => [t.role, t.text, t.tools]),
    [
      ['user', 'Add a CSV export', []],
      ['assistant', 'Export added.', ['shell']]
    ]
  )
  assert.deepEqual(
    parsed.imagePaths.map((i) => i.path),
    ['C:\\shots\\csv.png']
  )
})

test('codex: matches rollouts by session_meta cwd, titles from session_index, bot homes apart', () => {
  const box = sandbox()
  try {
    const ws = join(box.root, 'work', 'app')
    const bot = join(box.env.home, '.orca', 'bots', 'qa')
    writeCodex(
      box.env,
      '01a26391-1c80-7c71-8779-5c448cfda67a',
      codexItemEntries(ws, '01a26391-1c80-7c71-8779-5c448cfda67a')
    )
    writeCodex(
      box.env,
      '01a26391-1c80-7c71-8779-5c448cfda67b',
      codexItemEntries(bot, '01a26391-1c80-7c71-8779-5c448cfda67b'),
      '11'
    )
    const index = join(box.env.home, '.codex', 'session_index.jsonl')
    writeFileSync(
      index,
      `${JSON.stringify({ id: '01a26391-1c80-7c71-8779-5c448cfda67a', thread_name: 'Login bug' })}\n`
    )
    assert.deepEqual(
      findCodexTranscripts(box.env, ws).map((t) => t.sessionId),
      ['01a26391-1c80-7c71-8779-5c448cfda67a']
    )
    assert.deepEqual(
      findCodexTranscripts(box.env, bot).map((t) => t.sessionId),
      ['01a26391-1c80-7c71-8779-5c448cfda67b']
    )
    assert.equal(readCodexTitles(box.env).get('01a26391-1c80-7c71-8779-5c448cfda67a'), 'Login bug')
  } finally {
    box.dispose()
  }
})

test('antigravity: user requests, planner turns, tool calls and the asked state', () => {
  const parsed = parseAntigravityEntries(agyEntries() as Record<string, unknown>[], 'g1', {
    title: 'Review',
    workspaces: ['file:///C:/w/app']
  })
  assert.equal(parsed.title, 'Review')
  assert.equal(parsed.userPromptCount, 1)
  assert.deepEqual(
    parsed.turns.map((t) => [t.role, t.tools, t.state ?? null]),
    [
      ['user', [], null],
      ['assistant', ['run_command'], 'asked']
    ]
  )
  assert.equal(parsed.turns[0]!.text, 'Review PR #21 please')
  assert.ok(parsed.references.some((r) => r.kind === 'pr' && r.number === 21 && r.url))
})

test('antigravity: workspace folders from the summaries protobuf', () => {
  const pb = pbConcat(
    pbField(1, pbConcat(pbField(1, 'conv-a'), pbField(2, 'A'), pbField(5, pbField(1, 'file:///C:/w/app')))),
    pbField(
      1,
      pbConcat(pbField(1, 'conv-b'), pbField(2, 'B'), pbField(5, pbField(1, 'file:///C:/Users/me/.orca/bots/ceo')))
    )
  )
  const map = conversationWorkspaces(pb, ['conv-a', 'conv-b', 'conv-c'])
  assert.deepEqual(map.get('conv-a'), ['file:///C:/w/app'])
  assert.deepEqual(map.get('conv-b'), ['file:///C:/Users/me/.orca/bots/ceo'])
  assert.equal(map.has('conv-c'), false)
})

test('antigravity: a bot-home conversation never matches another folder, even one it also names', () => {
  const bot = ['file:///C:/Users/me/.orca/bots/ceo', 'file:///C:/Users/me']
  assert.equal(matchesAntigravityWorkspace(bot, 'C:\\Users\\me', 'win32'), false)
  assert.equal(matchesAntigravityWorkspace(bot, 'C:\\Users\\me\\.orca\\bots\\ceo', 'win32'), true)
  assert.equal(matchesAntigravityWorkspace(['file:///C:/w/app'], 'c:\\W\\App\\', 'win32'), true)
  assert.equal(matchesAntigravityWorkspace([], 'C:\\w\\app', 'win32'), false)
})

test('antigravity: finds conversations of the focused folder on disk', () => {
  const box = sandbox()
  try {
    const ws = join(box.root, 'work', 'app')
    const bot = join(box.env.home, '.orca', 'bots', 'ceo')
    writeAntigravity(box.env, 'h1', [
      { id: 'conv-app', title: 'App work', workspaces: [ws] },
      { id: 'conv-bot', title: 'Bot chores', workspaces: [bot, ws] }
    ])
    const found = findAntigravityTranscripts(box.env, ws)
    assert.deepEqual(
      found.map((c) => [c.sessionId, c.title]),
      [['conv-app', 'App work']]
    )
    assert.deepEqual(
      findAntigravityTranscripts(box.env, bot).map((c) => c.sessionId),
      ['conv-bot']
    )
  } finally {
    box.dispose()
  }
})

test('antigravity: pbtxt titles with octal UTF-8 escapes', () => {
  assert.equal(readPbtxtTitle('title:"\\353\\241\\234\\354\\273\\254 \\"x\\""'), '로컬 "x"')
  assert.equal(readPbtxtTitle('nothing'), null)
})

test('codex: a log that mixes Codex versions keeps every prompt once', () => {
  const meta = { timestamp: iso(0), type: 'session_meta', payload: { id: 'mix', cwd: '/w/app' } }
  const userEvent = (m: number, message: string) => ({
    timestamp: iso(m),
    type: 'event_msg',
    payload: { type: 'user_message', message }
  })
  const agentEvent = (m: number, message: string) => ({
    timestamp: iso(m),
    type: 'event_msg',
    payload: { type: 'agent_message', message }
  })
  const response = (m: number, role: string, text: string) => ({
    timestamp: iso(m),
    type: 'response_item',
    payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] }
  })
  const item = (m: number, type: string, text: string) => ({
    timestamp: iso(m),
    type: 'event_msg',
    payload: { type: 'item_completed', item: { type, content: [{ type: 'text', text }] } }
  })
  const entries = [
    meta,
    // Older Codex: event and response copies of each message.
    response(0, 'user', 'First prompt from the old version'),
    userEvent(0, 'First prompt from the old version'),
    agentEvent(1, 'Old answer'),
    response(1, 'assistant', 'Old answer'),
    // The person asks the same short thing twice: two prompts, not one.
    response(2, 'user', 'continue'),
    userEvent(2, 'continue'),
    agentEvent(3, 'Continuing'),
    response(4, 'user', 'continue'),
    userEvent(4, 'continue'),
    // Codex updated mid-session: item_completed copies now too.
    response(5, 'user', 'Second prompt after the update'),
    userEvent(5, 'Second prompt after the update'),
    item(5, 'UserMessage', 'Second prompt after the update'),
    item(6, 'AgentMessage', 'New answer'),
    agentEvent(6, 'New answer'),
    response(6, 'assistant', 'New answer'),
    // A prompt only the response copy holds.
    response(7, 'user', 'Third prompt, response only')
  ] as Record<string, unknown>[]
  const parsed = parseCodexEntries(entries, 'mix')
  assert.deepEqual(
    parsed.turns.filter((t) => t.role === 'user').map((t) => t.text),
    [
      'First prompt from the old version',
      'continue',
      'continue',
      'Second prompt after the update',
      'Third prompt, response only'
    ]
  )
  assert.equal(parsed.userPromptCount, 5)
  assert.deepEqual(
    parsed.turns.filter((t) => t.role === 'assistant').map((t) => t.text),
    ['Old answer', 'Continuing', 'New answer']
  )
})

test('huge transcripts: the tail gives the turns, the head keeps the first prompt, start time and cwd', () => {
  const box = sandbox()
  try {
    const common = { cwd: '/w/app', sessionId: 'big', isSidechain: false, userType: 'external' }
    const entries: unknown[] = [
      { ...common, type: 'user', timestamp: iso(0), message: { role: 'user', content: 'The very first request' } }
    ]
    for (let i = 1; i <= 400; i++) {
      entries.push({
        ...common,
        type: 'user',
        timestamp: iso(i),
        message: { role: 'user', content: `prompt ${i} ${'p'.repeat(200)}` }
      })
    }
    const file = join(box.root, 'big.jsonl')
    writeFileSync(file, jsonl(entries))
    // A 24 KiB "limit" stands in for the real 24 MiB one.
    const parsed = parseTranscriptFile(file, (e) => parseClaudeEntries(e, 'big'), 24 * 1024, 4 * 1024)
    assert.equal(parsed.truncated, true)
    assert.equal(parsed.firstPrompt, 'The very first request')
    assert.equal(parsed.startedAt, Date.parse(iso(0)))
    assert.equal(parsed.cwd, '/w/app')
    assert.ok(parsed.userPromptCount < 400, 'only the tail was parsed')
    assert.equal(parsed.promptTimes.at(-1), Date.parse(iso(400)), 'the newest prompt is there')
    assert.ok(parsed.bytes > 24 * 1024)
    const whole = parseTranscriptFile(file, (e) => parseClaudeEntries(e, 'big'))
    assert.equal(whole.truncated, false)
    assert.equal(whole.userPromptCount, 401)
  } finally {
    box.dispose()
  }
})

test('turns: secrets are masked before the text is cut, so the turn text never holds part of one', () => {
  const builder = new TurnBuilder('claude')
  builder.user(`${'x'.repeat(590)} ${fakeSecrets.githubToken('Q')}`, 1)
  builder.assistantText(unsplit(`${'y'.repeat(580)} pass~word: "${'Z'.repeat(40)}"`), 2)
  const parsed = builder.finish({ sessionId: 's', cwd: null, title: null })
  assert.ok(!parsed.turns[0]!.text.includes(fakeSecrets.githubToken('Q').slice(0, 5)), parsed.turns[0]!.text.slice(-40))
  assert.ok(!parsed.turns[1]!.text.includes('ZZZ'), parsed.turns[1]!.text.slice(-40))
  assert.deepEqual(parsed.promptTimes, [1])
})

test('codex: the same prompt again after the agent answered is a new prompt, even from another source', () => {
  const at = (m: number) => iso(m)
  const entries = [
    { timestamp: at(0), type: 'session_meta', payload: { id: 'again', cwd: '/w/app' } },
    {
      timestamp: at(0),
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'continue' }] }
    },
    { timestamp: at(0), type: 'event_msg', payload: { type: 'user_message', message: 'continue' } },
    { timestamp: at(1), type: 'event_msg', payload: { type: 'agent_message', message: 'Done with step one.' } },
    // Only the event copy of the second "continue" is in the log, a minute later.
    { timestamp: at(2), type: 'event_msg', payload: { type: 'user_message', message: 'continue' } },
    { timestamp: at(3), type: 'event_msg', payload: { type: 'agent_message', message: 'Done with step two.' } }
  ] as Record<string, unknown>[]
  const parsed = parseCodexEntries(entries, 'again')
  assert.deepEqual(
    parsed.turns.map((t) => [t.role, t.text]),
    [
      ['user', 'continue'],
      ['assistant', 'Done with step one.'],
      ['user', 'continue'],
      ['assistant', 'Done with step two.']
    ]
  )
  assert.equal(parsed.userPromptCount, 2)
})

test('huge transcripts: a file one byte over 24 MiB still keeps its first prompt, start time and cwd', () => {
  const box = sandbox()
  try {
    const common = { cwd: '/w/app', sessionId: 'edge', isSidechain: false, userType: 'external' }
    const first = `${JSON.stringify({ ...common, type: 'user', timestamp: iso(0), message: { role: 'user', content: 'The very first request' } })}\n`
    const filler = (i: number) =>
      `${JSON.stringify({ ...common, type: 'progress', timestamp: iso(1), pad: 'p'.repeat(4000), i })}\n`
    const parts: string[] = [first]
    let size = Buffer.byteLength(first)
    for (let i = 0; size < MAX_TRANSCRIPT_BYTES - 8192; i++) {
      const line = filler(i)
      parts.push(line)
      size += Buffer.byteLength(line)
    }
    const last = `${JSON.stringify({ ...common, type: 'user', timestamp: iso(5), message: { role: 'user', content: 'latest' } })}\n`
    parts.push(last)
    size += Buffer.byteLength(last)
    // Pad with blank lines (skipped by the parser) to exactly 24 MiB + 1 byte.
    parts.push('\n'.repeat(MAX_TRANSCRIPT_BYTES + 1 - size))
    const file = join(box.root, 'edge.jsonl')
    writeFileSync(file, parts.join(''))
    const parsed = parseTranscriptFile(file, (e) => parseClaudeEntries(e, 'edge'))
    assert.equal(parsed.bytes, MAX_TRANSCRIPT_BYTES + 1)
    assert.equal(parsed.truncated, true)
    assert.equal(parsed.firstPrompt, 'The very first request', 'the head is read in full, not 1 byte')
    assert.equal(parsed.startedAt, Date.parse(iso(0)))
    assert.equal(parsed.cwd, '/w/app')
  } finally {
    box.dispose()
  }
})

test('turns: tools per turn are capped, with the rest counted, and long tool names are cut', () => {
  const builder = new TurnBuilder('claude')
  builder.assistantText('working', 1)
  for (let i = 0; i < 100; i++) builder.tool(`tool_${i}`, 2)
  builder.tool('x'.repeat(500), 2)
  builder.user('next', 3)
  builder.assistantText('again', 4)
  builder.tool('y'.repeat(500), 5)
  const parsed = builder.finish({ sessionId: 's', cwd: null, title: null })
  const tools = parsed.turns[0]!.tools
  assert.equal(tools.length, MAX_TOOLS_PER_TURN + 1)
  assert.equal(tools.at(-1), '+69 more')
  assert.equal(parsed.turns[2]!.tools[0]!.length, 64, 'a long name is cut')
})

test('huge transcripts: turn ids stay the same while the tail slides, and never repeat', () => {
  const box = sandbox()
  try {
    const common = { cwd: '/w/app', sessionId: 'slide', isSidechain: false, userType: 'external' }
    const exchange = (i: number): unknown[] => [
      {
        ...common,
        type: 'user',
        timestamp: iso(i * 2),
        message: { role: 'user', content: `prompt ${i} ${'p'.repeat(300)}` }
      },
      {
        ...common,
        type: 'assistant',
        timestamp: iso(i * 2 + 1),
        message: { role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${'a'.repeat(300)}` }] }
      }
    ]
    const file = join(box.root, 'slide.jsonl')
    writeFileSync(file, jsonl(Array.from({ length: 60 }, (_, i) => exchange(i)).flat()))
    const parse = () => parseTranscriptFile(file, (e) => parseClaudeEntries(e, 'slide'), 16 * 1024, 2 * 1024)
    const before = parse()
    // The session goes on: the 16 KiB tail moves forward, its first turns fall out of it.
    appendFileSync(file, jsonl(Array.from({ length: 10 }, (_, i) => exchange(60 + i)).flat()))
    const after = parse()
    assert.ok(after.tailStart > before.tailStart, 'the parsed window moved')
    for (const parsed of [before, after]) {
      const ids = parsed.turns.map((t) => t.id)
      assert.equal(new Set(ids).size, ids.length, 'ids are unique within a parse')
    }
    const byTime = new Map(before.turns.map((t) => [`${t.role}@${t.at}`, t.id]))
    const shared = after.turns.filter((t) => byTime.has(`${t.role}@${t.at}`))
    assert.ok(shared.length > 10, 'the two tails share turns')
    for (const t of shared) assert.equal(t.id, byTime.get(`${t.role}@${t.at}`), 'a turn keeps its id in either tail')
    const beforeIds = new Set(before.turns.map((t) => t.id))
    for (const t of after.turns.filter((x) => !byTime.has(`${x.role}@${x.at}`))) {
      assert.ok(!beforeIds.has(t.id), `a new turn never takes the id of an older one (${t.id})`)
    }
    // A whole file starts at byte 0.
    assert.equal(parseTranscriptFile(file, (e) => parseClaudeEntries(e, 'slide')).tailStart, 0)
  } finally {
    box.dispose()
  }
})
