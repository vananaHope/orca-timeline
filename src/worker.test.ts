// Runs the worker's activate(orca) over Orca's mock host, with fixture transcripts and a fake Haiku.
import { existsSync, readdirSync, readFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { JsonValue } from 'orca'
import { ANSWER_BUDGET_BYTES, jsonBytes } from './budget.ts'
import type { ClaudeRunner } from './exec.ts'
import type { InfoCard } from './protocol.ts'
import { claudeEntries, iso, png, sandbox, T0, write, writeClaude } from './test-fixtures.ts'
import { createWorker, KEEP_COMPARE_FILES, shotReadRoute } from './worker.ts'

const NOW = T0 + 80 * 60_000

async function until(check: () => boolean, label: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const HAIKU_ANSWER = '{"goal":"다크 모드 완성","status":"PR 리뷰 대기","nextStep":"PR #34 병합 여부 결정"}'

function setup(options: { runner?: ClaudeRunner; storage?: Record<string, JsonValue> } = {}) {
  const box = sandbox()
  const ws = join(box.root, 'ws')
  const screenshots = join(box.root, 'screenshots')
  writeClaude(box.env, ws, 's1')
  write(join(ws, 'shots', 'after-dark.png'), png())
  const folderShot = write(join(screenshots, 'app', 'header.png'), png())
  write(join(screenshots, 'app', 'header.txt'), 'Header before\nOld colours')
  const at = new Date(T0 + 30 * 60_000)
  utimesSync(folderShot, at, at)
  const prompts: string[] = []
  const worker = createWorker({
    env: box.env,
    now: () => NOW,
    runner:
      options.runner ??
      (async (prompt) => {
        prompts.push(prompt)
        return HAIKU_ANSWER
      })
  })
  const host = mockHost({
    settings: { screenshotsDir: screenshots },
    ...(options.storage ? { storage: options.storage } : {}),
    results: {
      'workspace.readContext': { workspaceId: 'ctx-1', branch: 'main', displayName: 'app', terminals: [] },
      'workspace.list': {
        workspaces: [
          {
            id: 'wl-1',
            kind: 'folder',
            name: 'app',
            project: 'app',
            path: ws,
            branch: 'main',
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: T0 }
          }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-1',
            title: 'Claude',
            agent: 'claude',
            state: 'waiting',
            stateStartedAt: T0 + 71 * 60_000,
            sessionId: 's1'
          }
        ]
      },
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 's1',
            agent: 'claude',
            title: 'Dark mode',
            workspaceId: 'wl-1',
            hostId: 'local',
            branch: 'main',
            createdAt: T0,
            updatedAt: T0 + 71 * 60_000,
            messageCount: 6,
            totalTokens: 100,
            running: true
          }
        ],
        truncated: false
      },
      'editor.open': { opened: true },
      'terminal.focus': { focused: true },
      'workspace.open': { opened: true }
    }
  })
  return { box, ws, screenshots, host, worker, prompts }
}

/** Focus moves to another workspace, `other`, at `otherPath`. */
function focusOther(host: ReturnType<typeof mockHost>, ws: string, otherPath: string) {
  host.respond('workspace.readContext', { workspaceId: 'ctx-2', branch: 'dev', displayName: 'other', terminals: [] })
  host.respond('workspace.list', {
    workspaces: [
      { id: 'wl-1', kind: 'folder', name: 'app', project: 'app', path: ws, branch: 'main', hostId: 'local' },
      { id: 'wl-2', kind: 'folder', name: 'other', project: 'other', path: otherPath, branch: 'dev', hostId: 'local' }
    ],
    truncated: false
  })
  host.respond('agents.list', { agents: [] })
  host.respond('agent.listSessions', { sessions: [], truncated: false })
}

test('worker: sessions, timeline, Info Card with a lazy Haiku run, shots and chunks', async () => {
  const { box, ws, host, worker: w, prompts } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const list = await worker.request('sessions.list')
    assert.equal(list.workspace?.path, ws)
    assert.equal(list.workspace?.isBot, false)
    assert.deepEqual(
      list.sessions.map((s) => [s.key, s.running, s.state, s.hasTranscript, s.title]),
      [['claude:s1', true, 'waiting', true, 'Dark mode']]
    )
    assert.equal(list.selectedKey, 'claude:s1')

    const timeline = await worker.request('session.timeline', { key: 'claude:s1' })
    assert.equal(timeline.userPromptCount, 2)
    assert.equal(timeline.turns.at(-1)?.state, 'waiting', 'the running agent waits on the person')
    assert.deepEqual(timeline.shots.map((s) => [s.title, s.source]).sort(), [
      ['Header before', 'folder'],
      ['after dark', 'transcript']
    ])

    const hidden = await worker.request('session.summary', { key: 'claude:s1' })
    assert.equal(hidden.pending, false, 'no Haiku run unless the panel shows the Timeline')
    assert.equal(prompts.length, 0)
    const card = await worker.request('session.summary', { key: 'claude:s1', allowSummarize: true })
    assert.equal(card.pending, true)
    assert.equal(card.engine, 'rules')
    assert.ok(card.references.some((r) => r.kind === 'pr' && r.number === 34))
    await until(() => worker.posts.some((p) => p.event === 'summary.updated'), 'summary.updated')
    const updated = worker.posts.find((p) => p.event === 'summary.updated')!.payload as InfoCard
    assert.equal(updated.goal, '다크 모드 완성')
    assert.equal(updated.engine, 'haiku')
    assert.equal(prompts.length, 1)
    assert.match(prompts[0]!, /Korean/)
    assert.ok(host.data().storage['summary:claude:s1'])
    const cached = await worker.request('session.summary', { key: 'claude:s1', allowSummarize: true })
    assert.equal(cached.pending, false)
    assert.equal(prompts.length, 1, 'cached until 3 more prompts')

    const shots = await worker.request('shots.list', { key: 'claude:s1' })
    assert.equal(shots.shots.length, 2)
    assert.equal(shots.total, 2)
    assert.equal(shots.nextCursor, null)
    const chunk = await worker.request('shot.readImageChunk', { shotId: shots.shots[0]!.id, offset: 0 })
    assert.equal(chunk.done, true)
    assert.equal(chunk.mime, 'image/png')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: compare tabs open by token; the file names no image; compare files go on deactivate', async () => {
  const { box, ws, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const { shots } = await worker.request('shots.list', { key: 'claude:s1' })
    const [a, b] = shots
    const first = await worker.request('compare.open', { before: a!.id, after: b!.id })
    assert.equal(first.opened, true)
    assert.ok(existsSync(first.path))
    assert.deepEqual(host.callsOf('editor.open').at(-1), { workspaceId: 'wl-1', path: first.relativePath })
    const text = readFileSync(first.path, 'utf8')
    assert.ok(!text.includes(a!.id) && !text.includes(a!.path), 'no shot id or path in the file')
    const token = (JSON.parse(text) as { token: string }).token
    const resolved = await worker.request('compare.resolve', { token })
    assert.deepEqual([resolved.before.shotId, resolved.after.shotId], [a!.id, b!.id])
    await assert.rejects(worker.request('compare.resolve', { token: 'A'.repeat(32) }), /expired/)
    await assert.rejects(
      worker.request('compare.open', { before: Buffer.from(join(ws, 'x.png')).toString('base64url'), after: b!.id }),
      /Pick two listed shots/
    )

    const second = await worker.request('compare.open', { before: b!.id, after: a!.id })
    assert.equal(existsSync(first.path), true, 'a recent compare file stays: its tab may still be opening it')
    assert.ok(existsSync(second.path))
    // A file the person made in the compare folder is never touched.
    const handMade = write(join(ws, '.session-timeline', 'compare-20261212T000000-aaaaaa.shotcompare.json'), '{}')
    await worker.deactivate()
    assert.equal(existsSync(first.path) || existsSync(second.path), false, 'deactivate cleans up')
    assert.equal(existsSync(handMade), true)
    assert.deepEqual(host.data().storage.compareFiles, [])
    assert.deepEqual(worker.refusals, [])
  } finally {
    box.dispose()
  }
})

test('worker: shots are read only in their workspace; the compare editor only with its token, and only its two shots', async () => {
  const { box, ws, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const { shots } = await worker.request('shots.list', { key: 'claude:s1' })
    const [a, b] = shots
    const opened = await worker.request('compare.open', { before: a!.id, after: b!.id })
    const token = (JSON.parse(readFileSync(opened.path, 'utf8')) as { token: string }).token
    const editor = { panel: 'shot-compare' }
    assert.equal((await worker.request('shot.readImageChunk', { shotId: a!.id, offset: 0 })).done, true)
    assert.equal(
      (await worker.request('shot.readImageChunk', { shotId: a!.id, offset: 0, compareToken: token }, editor)).done,
      true
    )
    // A token the worker never issued.
    await assert.rejects(
      worker.request('shot.readImageChunk', { shotId: a!.id, offset: 0, compareToken: 'B'.repeat(32) }, editor),
      /expired/
    )

    // Focus moves to another workspace.
    const other = join(box.root, 'other')
    write(join(other, 'README.md'), 'x')
    await new Promise((resolve) => setTimeout(resolve, 1100))
    focusOther(host, ws, other)
    await worker.emit('workspace.changed', { context: null })
    // A panel can neither read the other workspace's shots nor compare them.
    await assert.rejects(
      worker.request('shot.readImageChunk', { shotId: a!.id, offset: 0 }),
      /not part of the focused workspace/
    )
    await assert.rejects(
      worker.request('compare.open', { before: a!.id, after: b!.id }),
      /listed shots of this workspace/
    )
    assert.equal(
      (await worker.request('shot.readImageChunk', { shotId: b!.id, offset: 0, compareToken: token }, editor)).done,
      true,
      'the open comparison tab keeps working'
    )
    // An image the comparison does not show is refused to the editor.
    await assert.rejects(
      worker.request('shot.readImageChunk', { shotId: 'C'.repeat(24), offset: 0, compareToken: token }, editor),
      /not part of the focused workspace or this comparison/
    )
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: the compare editor is always checked by its comparison, even when it sends no token', () => {
  assert.equal(shotReadRoute('editor', undefined), 'compare', 'no token: refused as an expired comparison')
  assert.equal(shotReadRoute('editor', 'T'.repeat(32)), 'compare')
  assert.equal(shotReadRoute('panel', undefined), 'focused')
  assert.equal(shotReadRoute('panel', null), 'focused')
  assert.equal(shotReadRoute('panel', 'T'.repeat(32)), 'compare')
})

test('worker: an editor comparison of another shot is refused', async () => {
  const { box, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const { shots } = await worker.request('shots.list', { key: 'claude:s1' })
    const [a, b] = shots
    const one = await worker.request('compare.open', { before: a!.id, after: a!.id })
    const token = (JSON.parse(readFileSync(one.path, 'utf8')) as { token: string }).token
    await assert.rejects(
      worker.request('shot.readImageChunk', { shotId: b!.id, offset: 0, compareToken: token }),
      /not part of the focused workspace or this comparison/
    )
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: comparisons opened at the same time keep the owned-file list whole, and every new file', async () => {
  const { box, ws, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const { shots } = await worker.request('shots.list', { key: 'claude:s1' })
    const [a, b] = shots
    const onDisk = () =>
      readdirSync(join(ws, '.session-timeline'))
        .filter((name) => name.endsWith('.shotcompare.json'))
        .map((name) => join(ws, '.session-timeline', name))
    const stored = () => (host.data().storage.compareFiles as { path: string }[]).map((f) => f.path)
    const results = await Promise.all(
      Array.from({ length: 4 }, () => worker.request('compare.open', { before: a!.id, after: b!.id }))
    )
    assert.deepEqual([...stored()].sort(), [...onDisk()].sort(), 'every file on disk is recorded as owned')
    // No open removed the file of another that ran at the same time: its editor may not have read it yet.
    for (const result of results) assert.equal(existsSync(result.path), true, result.path)
    const later: string[] = []
    for (let i = 0; i < 3; i += 1)
      later.push((await worker.request('compare.open', { before: b!.id, after: a!.id })).path)
    const all = [...results.map((r) => r.path), ...later]
    assert.equal(onDisk().length, KEEP_COMPARE_FILES, 'only the newest few stay')
    assert.deepEqual(
      all.filter((p) => existsSync(p)),
      all.slice(-KEEP_COMPARE_FILES),
      'the oldest go first'
    )
    assert.deepEqual([...stored()].sort(), [...onDisk()].sort())
    await worker.deactivate()
    assert.deepEqual(
      readdirSync(join(ws, '.session-timeline')).filter((name) => name.endsWith('.shotcompare.json')),
      [],
      'nothing is left behind'
    )
  } finally {
    box.dispose()
  }
})

test('worker: a comparison still waiting when the worker stops leaves no file', async () => {
  const { box, ws, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const { shots } = await worker.request('shots.list', { key: 'claude:s1' })
    const [a, b] = shots
    // The focus answer is held back until the worker has stopped.
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    host.respond('workspace.readContext', async () => {
      await held
      return { workspaceId: 'ctx-1', branch: 'main', displayName: 'app', terminals: [] }
    })
    const opening = worker.request('compare.open', { before: a!.id, after: b!.id }).then(
      () => 'opened',
      () => 'refused'
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    const stopping = worker.deactivate()
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()
    await stopping
    assert.equal(await opening, 'refused')
    const folder = join(ws, '.session-timeline')
    const left = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.shotcompare.json')) : []
    assert.deepEqual(left, [], 'no compare file is created after the worker stopped')
  } finally {
    box.dispose()
  }
})

test('worker: one request uses one focus snapshot: transcript shots are never given to the next workspace', async () => {
  const { box, ws, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const other = join(box.root, 'other')
    write(join(other, 'README.md'), 'x')
    host.respond('workspace.list', {
      workspaces: [
        { id: 'wl-1', kind: 'folder', name: 'app', project: 'app', path: ws, branch: 'main', hostId: 'local' },
        { id: 'wl-2', kind: 'folder', name: 'other', project: 'other', path: other, branch: 'dev', hostId: 'local' }
      ],
      truncated: false
    })
    // The focus moves to `other` right after the request's first look at it.
    let reads = 0
    host.respond('workspace.readContext', () =>
      reads++ === 0
        ? { workspaceId: 'ctx-1', branch: 'main', displayName: 'app', terminals: [] }
        : { workspaceId: 'ctx-2', branch: 'dev', displayName: 'other', terminals: [] }
    )
    const timeline = await worker.request('session.timeline', { key: 'claude:s1' })
    assert.equal(reads, 1, 'the session check and the shot listing share one focus snapshot')
    const fromTranscript = timeline.shots.find((s) => s.source === 'transcript')
    assert.ok(fromTranscript, 'the session shows its transcript image')
    await worker.emit('workspace.changed', { context: null })
    // Focused now: `other`. The image was approved for `app` only.
    await assert.rejects(
      worker.request('shot.readImageChunk', { shotId: fromTranscript!.id, offset: 0 }),
      /not part of the focused workspace/
    )
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: images are read only by ids the worker gave out', async () => {
  const { box, ws, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const secret = write(join(box.root, 'private', 'secret.png'), png())
    for (const shotId of [
      Buffer.from(secret, 'utf8').toString('base64url').slice(0, 64),
      Buffer.from(join(ws, 'shots', 'after-dark.png'), 'utf8')
        .toString('base64url')
        .slice(0, 64)
    ]) {
      await assert.rejects(
        worker.request('shot.readImageChunk', { shotId, offset: 0 }),
        /not part of the focused workspace|unknown shot|bad shot id/
      )
    }
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: a session of a workspace that lost the focus is refused, and its transcript shots are not listed', async () => {
  const { box, ws, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    assert.equal((await worker.request('session.timeline', { key: 'claude:s1' })).turns.length > 0, true)
    const other = join(box.root, 'other')
    write(join(other, 'README.md'), 'x')
    focusOther(host, ws, other)
    await assert.rejects(worker.request('session.timeline', { key: 'claude:s1' }), /not in the focused workspace/)
    await assert.rejects(
      worker.request('session.summary', { key: 'claude:s1', force: true }),
      /not in the focused workspace/
    )
    const shots = await worker.request('shots.list', { key: 'claude:s1' })
    assert.deepEqual(shots.shots, [], "the other workspace's transcript images are not listed")
    assert.equal((await worker.request('sessions.list')).sessions.length, 0)
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: a long session pages its turns, and each answer stays far below the 1 MiB limit', async () => {
  const { box, ws, host, worker: w } = setup()
  const common = { cwd: ws, sessionId: 's1', isSidechain: false, userType: 'external' }
  const entries: unknown[] = []
  for (let i = 0; i < 1250; i++) {
    entries.push({
      ...common,
      type: 'user',
      timestamp: iso(i * 0.04),
      message: { role: 'user', content: `질문 ${i} ${'가'.repeat(700)}` }
    })
    entries.push({
      ...common,
      type: 'assistant',
      timestamp: iso(i * 0.04 + 0.01),
      message: { role: 'assistant', content: [{ type: 'text', text: `답변 ${i} ${'나'.repeat(700)}` }] }
    })
  }
  writeClaude(box.env, ws, 's1', entries)
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const first = await worker.request('session.timeline', { key: 'claude:s1' })
    assert.equal(first.totalTurns, 2500)
    assert.ok(jsonBytes(first) < ANSWER_BUDGET_BYTES, `first page is ${jsonBytes(first)} bytes`)
    assert.notEqual(first.olderCursor, null)
    const ids = new Set(first.turns.map((t) => t.id))
    let before = first.olderCursor
    let pages = 1
    while (before !== null) {
      const page = await worker.request('session.timeline', { key: 'claude:s1', before })
      assert.ok(jsonBytes(page) < ANSWER_BUDGET_BYTES)
      assert.deepEqual(page.shots, [], 'shots come with the first page only')
      for (const t of page.turns) ids.add(t.id)
      before = page.olderCursor
      pages++
    }
    assert.equal(ids.size, 2500, 'every turn is reachable, once')
    assert.ok(pages > 3)
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: many shots with long notes come a page at a time', async () => {
  const { box, screenshots, host, worker: w } = setup()
  for (let i = 0; i < 160; i++) {
    const name = `2026-12-12-10${String(i % 60).padStart(2, '0')}-shot-${i}`
    write(join(screenshots, 'app', `${name}.png`), png())
    write(join(screenshots, 'app', `${name}.json`), JSON.stringify({ title: `Shot ${i}`, note: '메모'.repeat(2000) }))
  }
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const seen = new Set<string>()
    let cursor: number | null = 0
    let total = 0
    while (cursor !== null) {
      const page: { shots: { id: string }[]; nextCursor: number | null; total: number } = await worker.request(
        'shots.list',
        { key: 'claude:s1', cursor }
      )
      assert.ok(jsonBytes(page) < ANSWER_BUDGET_BYTES, `page is ${jsonBytes(page)} bytes`)
      for (const shot of page.shots) seen.add(shot.id)
      total = page.total
      cursor = page.nextCursor
    }
    assert.equal(seen.size, total)
    assert.ok(total > 160)
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: deactivate kills a running Haiku summary', async () => {
  let signal: AbortSignal | undefined
  const {
    box,
    host,
    worker: w
  } = setup({
    runner: (_prompt, options) =>
      new Promise<string>((_resolve, reject) => {
        signal = options.signal
        options.signal?.addEventListener('abort', () => reject(new Error('killed')))
      })
  })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const card = await worker.request('session.summary', { key: 'claude:s1', allowSummarize: true })
    assert.equal(card.pending, true)
    await worker.deactivate()
    assert.equal(signal?.aborted, true, 'the claude process is killed')
    assert.equal(
      worker.posts.some((p) => p.event === 'summary.updated'),
      false
    )
  } finally {
    box.dispose()
  }
})

test('worker: the tool hook records new screenshots, ignores static assets, and never blocks', async () => {
  const { box, ws, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const saved = write(join(ws, 'out', 'checkout.png'), png())
    write(join(ws, 'public', 'logo.png'), png())
    const decision = await worker.hooks.fire('agent.tool.after', {
      agent: 'claude',
      workspaceId: 'wl-1',
      terminalId: 'term-1',
      tool: 'Bash',
      input: { command: 'npx playwright screenshot' },
      output: `saved ${saved} and public/logo.png`
    })
    assert.equal(decision.kind, 'continue')
    await until(() => worker.posts.some((p) => p.event === 'shots.changed'), 'shots.changed')
    const stored = host.data().storage.hookShots as { path: string }[]
    assert.deepEqual(
      stored.map((s) => s.path),
      [saved]
    )
    const { shots } = await worker.request('shots.list', { key: null })
    assert.ok(shots.some((s) => s.path === saved && s.source === 'hook'))
    const none = await worker.hooks.fire('agent.tool.after', {
      agent: 'claude',
      workspaceId: null,
      tool: 'Read',
      input: {}
    })
    assert.equal(none.kind, 'continue')

    // An image from a tool call Orca cannot place in a workspace is never recorded.
    const stray = write(join(box.root, 'elsewhere', 'stray.png'), png())
    const unplaced = await worker.hooks.fire('agent.tool.after', {
      agent: 'claude',
      workspaceId: null,
      tool: 'Bash',
      input: {},
      output: `saved ${stray}`
    })
    assert.equal(unplaced.kind, 'continue')
    const unknown = await worker.hooks.fire('agent.tool.after', {
      agent: 'claude',
      workspaceId: 'wl-unknown',
      tool: 'Bash',
      input: {},
      output: `saved ${stray}`
    })
    assert.equal(unknown.kind, 'continue')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const after = host.data().storage.hookShots as { path: string }[]
    assert.ok(!after.some((s) => s.path === stray), 'not recorded without a known workspace')
    const listed = await worker.request('shots.list', { key: null })
    assert.ok(!listed.shots.some((s) => s.path === stray))
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: hook shots stored without a workspace are never shown', async () => {
  const box0 = sandbox()
  const stray = write(join(box0.root, 'stray.png'), png())
  const {
    box,
    host,
    worker: w
  } = setup({
    storage: { hookShots: [{ path: stray, at: NOW, workspaceId: null, terminalId: null }] }
  })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const { shots } = await worker.request('shots.list', { key: null })
    assert.ok(!shots.some((s) => s.path === stray))
  } finally {
    await worker.deactivate()
    box.dispose()
    box0.dispose()
  }
})

test('worker: All active, jumps, events and commands', async () => {
  const { box, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const active = await worker.request('active.list')
    assert.deepEqual(
      active.workspaces.map((ws) => [ws.id, ws.agents.map((a) => a.terminalId)]),
      [['wl-1', ['term-1']]]
    )
    await worker.request('active.jump', { workspaceId: 'wl-1', terminalId: 'term-1' })
    assert.deepEqual(host.callsOf('terminal.focus').at(-1), { terminalId: 'term-1' })
    await worker.request('active.jump', { workspaceId: 'wl-1', terminalId: null })
    assert.deepEqual(host.callsOf('workspace.open').at(-1), { workspaceId: 'wl-1' })

    await worker.emit('agent.status.changed', {
      workspaceId: 'ctx-1',
      paneKey: 'tab:pane',
      terminalId: 'term-1',
      state: 'working',
      receivedAt: NOW
    })
    await worker.emit('workspace.changed', { context: null })
    await until(() => worker.posts.some((p) => p.event === 'sessions.changed'), 'sessions.changed')
    await until(() => worker.posts.some((p) => p.event === 'active.changed'), 'active.changed')
    assert.equal(worker.posts.filter((p) => p.event === 'sessions.changed').length, 1, 'a burst is one refresh')

    assert.match(String(await worker.command('session-timeline.refreshSummary')), /summary/)
    assert.match(String(await worker.command('session-timeline.cleanupCompare')), /removed 0/)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})
