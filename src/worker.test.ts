// Runs the worker's activate(orca) over Orca's mock host, with fixture transcripts and a fake Haiku.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { JsonValue } from 'orca'
import { ANSWER_BUDGET_BYTES, jsonBytes } from './budget.ts'
import type { ClaudeRunner } from './exec.ts'
import type { GitRunner } from './git.ts'
import type { InfoCard } from './protocol.ts'
import { claudeEntries, claudeNoisyEntries, iso, link, png, sandbox, T0, write, writeClaude } from './test-fixtures.ts'
import { commitWindow, createWorker, KEEP_COMPARE_FILES, shotReadRoute } from './worker.ts'

const NOW = T0 + 80 * 60_000

async function until(check: () => boolean, label: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const HAIKU_ANSWER = '{"goal":"다크 모드 완성","status":"PR 리뷰 대기","nextStep":"PR #34 병합 여부 결정"}'

function setup(
  options: {
    runner?: ClaudeRunner
    storage?: Record<string, JsonValue>
    git?: GitRunner
    entries?: (ws: string) => unknown[]
    results?: Record<string, unknown>
  } = {}
) {
  const box = sandbox()
  const ws = join(box.root, 'ws')
  const screenshots = join(box.root, 'screenshots')
  writeClaude(box.env, ws, 's1', options.entries?.(ws))
  write(join(ws, 'shots', 'after-dark.png'), png())
  const folderShot = write(join(screenshots, 'app', 'header.png'), png())
  write(join(screenshots, 'app', 'header.txt'), 'Header before\nOld colours')
  const at = new Date(T0 + 30 * 60_000)
  utimesSync(folderShot, at, at)
  const prompts: string[] = []
  const worker = createWorker({
    env: box.env,
    now: () => NOW,
    ...(options.git ? { git: options.git } : {}),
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
      'statusBar.update': { ok: true },
      'terminal.focus': { focused: true },
      'workspace.open': { opened: true },
      ...options.results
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
    assert.equal('references' in card, false, 'the card has no PR or issue badges')
    assert.ok(
      card.links.some((l) => l.url.endsWith('/pull/34')),
      'a PR link stays among the links'
    )
    assert.equal(card.stats.turnCount, timeline.turns.length)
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
    const first = await worker.request('compare.open', { key: 'claude:s1', before: a!.id, after: b!.id })
    assert.equal(first.opened, true)
    assert.ok(existsSync(first.path))
    assert.deepEqual(host.callsOf('editor.open').at(-1), { workspaceId: 'wl-1', path: first.relativePath })
    const text = readFileSync(first.path, 'utf8')
    assert.ok(!text.includes(a!.id) && !text.includes(a!.path), 'no shot id or path in the file')
    const token = (JSON.parse(text) as { token: string }).token
    const resolved = await worker.request('compare.resolve', { token })
    assert.deepEqual([resolved.mode, resolved.before.shotId, resolved.after?.shotId], ['compare', a!.id, b!.id])
    await assert.rejects(worker.request('compare.resolve', { token: 'A'.repeat(32) }), /expired/)
    await assert.rejects(
      worker.request('compare.open', {
        key: 'claude:s1',
        before: Buffer.from(join(ws, 'x.png')).toString('base64url'),
        after: b!.id
      }),
      /Pick two listed shots/
    )

    const second = await worker.request('compare.open', { key: 'claude:s1', before: b!.id, after: a!.id })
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
    const opened = await worker.request('compare.open', { key: 'claude:s1', before: a!.id, after: b!.id })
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
      worker.request('compare.open', { key: 'claude:s1', before: a!.id, after: b!.id }),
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

test('worker: one shot opens large in a tab by token; only that shot is read, only in its workspace', async () => {
  const { box, ws, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const { shots } = await worker.request('shots.list', { key: 'claude:s1' })
    const [a, b] = shots
    const opened = await worker.request('compare.open', { key: 'claude:s1', before: a!.id })
    assert.equal(opened.opened, true)
    assert.deepEqual(host.callsOf('editor.open').at(-1), { workspaceId: 'wl-1', path: opened.relativePath })
    assert.ok(opened.relativePath.startsWith('.session-timeline/') && opened.relativePath.endsWith('.shotcompare.json'))
    const text = readFileSync(opened.path, 'utf8')
    assert.ok(!text.includes(a!.id) && !text.includes(a!.path), 'no shot id or path in the file')
    const token = (JSON.parse(text) as { token: string }).token
    const resolved = await worker.request('compare.resolve', { token })
    assert.equal(resolved.mode, 'single')
    assert.equal(resolved.before.shotId, a!.id)
    assert.equal(resolved.after, null)
    assert.equal(
      (await worker.request('compare.open', { key: 'claude:s1', before: a!.id, after: null })).opened,
      true,
      'null after: single'
    )

    const editor = { panel: 'shot-compare' }
    assert.equal(
      (await worker.request('shot.readImageChunk', { shotId: a!.id, offset: 0, compareToken: token }, editor)).done,
      true
    )
    await assert.rejects(
      worker.request('shot.readImageChunk', { shotId: b!.id, offset: 0, compareToken: token }, editor),
      /not part of the focused workspace or this comparison/
    )
    await assert.rejects(
      worker.request('compare.open', {
        key: 'claude:s1',
        before: Buffer.from(join(ws, 'x.png')).toString('base64url')
      }),
      /Pick a listed shot/
    )
    await assert.rejects(
      worker.request('compare.open', { key: 'claude:s1', before: 42 as never }),
      /Pick a listed shot/
    )

    // Focus moves to another workspace: its panel cannot open this one's shot, the open tab keeps working.
    const other = join(box.root, 'other')
    write(join(other, 'README.md'), 'x')
    await new Promise((resolve) => setTimeout(resolve, 1100))
    focusOther(host, ws, other)
    await worker.emit('workspace.changed', { context: null })
    await assert.rejects(
      worker.request('compare.open', { key: 'claude:s1', before: a!.id }),
      /listed shot of this workspace/
    )
    assert.equal(
      (await worker.request('shot.readImageChunk', { shotId: a!.id, offset: 0, compareToken: token }, editor)).done,
      true
    )
    assert.match(String(await worker.command('session-timeline.cleanupCompare')), /removed 2/)
    await assert.rejects(worker.request('compare.resolve', { token }), /expired/)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: a compare file whose record in storage fails is removed at once', async () => {
  const {
    box,
    ws,
    host,
    worker: w
  } = setup({
    results: {
      'storage.set': () => {
        throw hostError('unavailable', 'storage is full')
      }
    }
  })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const { shots } = await worker.request('shots.list', { key: 'claude:s1' })
    await assert.rejects(worker.request('compare.open', { key: 'claude:s1', before: shots[0]!.id }), /storage is full/)
    const folder = join(ws, '.session-timeline')
    const left = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.shotcompare.json')) : []
    assert.deepEqual(left, [], 'no compare file is left behind')
    assert.equal(host.callsOf('editor.open').length, 0, 'nothing is opened')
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
    const one = await worker.request('compare.open', { key: 'claude:s1', before: a!.id, after: a!.id })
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
      Array.from({ length: 4 }, () => worker.request('compare.open', { key: 'claude:s1', before: a!.id, after: b!.id }))
    )
    assert.deepEqual([...stored()].sort(), [...onDisk()].sort(), 'every file on disk is recorded as owned')
    // No open removed the file of another that ran at the same time: its editor may not have read it yet.
    for (const result of results) assert.equal(existsSync(result.path), true, result.path)
    const later: string[] = []
    for (let i = 0; i < 3; i += 1)
      later.push((await worker.request('compare.open', { key: 'claude:s1', before: b!.id, after: a!.id })).path)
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
    const opening = worker.request('compare.open', { key: 'claude:s1', before: a!.id, after: b!.id }).then(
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

test('worker: commits are looked for from just before the first event to just after the last', () => {
  assert.equal(commitWindow(null, null, NOW), null)
  assert.deepEqual(commitWindow({ startedAt: T0, updatedAt: T0 + 60_000 }, null, NOW), {
    from: T0 - 2 * 60_000,
    to: T0 + 11 * 60_000
  })
  assert.deepEqual(
    commitWindow({ startedAt: T0, updatedAt: T0 + 60_000 }, { createdAt: T0, updatedAt: T0, running: true }, NOW),
    { from: T0 - 2 * 60_000, to: NOW },
    'a running session reaches now'
  )
})

test('worker: the timeline carries counts, progress, attention and commits; Deliverables lists files, commits and links', async () => {
  const gitCalls: { args: readonly string[]; cwd: string }[] = []
  const R = '\x1e'
  const F = '\x1f'
  const git: GitRunner = async (args, cwd) => {
    gitCalls.push({ args, cwd })
    if (args.includes('rev-parse')) return `${cwd}\n${join(cwd, '.git')}\n`
    return `${R}${'c'.repeat(40)}${F}ccccccc${F}${Math.floor((T0 + 8 * 60_000) / 1000)}${F}feat: progress bar\n\ndocs/progress.md\n`
  }
  const {
    box,
    ws,
    host,
    worker: w
  } = setup({ git, entries: (dir) => claudeNoisyEntries(dir.replace(/\\/g, '/'), 's1') })
  mkdirSync(join(ws, '.git'), { recursive: true })
  write(join(ws, 'docs', 'progress.md'), '# progress')
  write(join(ws, 'src', 'panel', 'bar.ts'), 'export {}')
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const timeline = await worker.request('session.timeline', { key: 'claude:s1' })
    assert.ok(
      timeline.turns.every((t) => !/NO_REPLY|\[Orca|SOUL\.md|<system-reminder/.test(t.text)),
      'no noise in the turns'
    )
    assert.equal(timeline.progress?.percent, 33)
    assert.deepEqual(
      timeline.attention.map((a) => [a.kind, a.reason, a.title, a.terminalId]),
      [['question', 'asked', 'Which colour should done steps use?', 'term-1']]
    )
    assert.deepEqual(
      timeline.commits.map((c) => c.subject),
      ['feat: progress bar']
    )
    assert.deepEqual(timeline.stats, {
      turnCount: timeline.turns.length,
      fileCount: 2,
      commitCount: 1,
      shotCount: timeline.shots.length,
      activeMs: timeline.stats!.activeMs
    })
    assert.equal(gitCalls.length, 2, 'rev-parse, then log')
    assert.equal(gitCalls[0]!.cwd, ws)

    const card = await worker.request('session.summary', { key: 'claude:s1' })
    assert.equal(card.stats.fileCount, 2)
    assert.equal(card.stats.commitCount, 1)
    assert.equal(card.progress?.total, 3)

    const deliverables = await worker.request('session.deliverables', { key: 'claude:s1' })
    assert.deepEqual(
      deliverables.files.map((f) => [f.path, f.kind, f.markdown]),
      [
        ['src/panel/bar.ts', 'edit', false],
        ['docs/progress.md', 'write', true]
      ]
    )
    assert.equal(deliverables.git, true)
    assert.equal(deliverables.commits.length, 1)
    assert.equal(gitCalls.length, 2, 'commits are cached while the transcript stays the same')

    assert.deepEqual(await worker.request('file.open', { key: 'claude:s1', path: 'docs/progress.md' }), {
      opened: true
    })
    assert.deepEqual(host.callsOf('editor.open').at(-1), { workspaceId: 'wl-1', path: 'docs/progress.md' })
    await assert.rejects(
      worker.request('file.open', { key: 'claude:s1', path: '../secret.md' }),
      /not one this session wrote/
    )
    await assert.rejects(
      worker.request('file.open', { key: 'claude:s1', path: 'package.json' }),
      /not one this session wrote/
    )
    await assert.rejects(
      worker.request('session.deliverables', { key: 'claude:other' }),
      /not in the focused workspace/
    )
    assert.ok(jsonBytes(timeline) < ANSWER_BUDGET_BYTES)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: the status bar shows who waits, live, even with no panel open', async () => {
  const { box, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await until(() => host.callsOf('statusBar.update').length > 0, 'statusBar.update', 4000)
    assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
      id: 'summary',
      icon: 'activity',
      visible: true,
      text: '? 1 waiting',
      tone: 'accent',
      tooltip: 'Session Timeline: 1 agent needs you, 1 running. Click to open the Timeline.'
    })
    host.respond('agents.list', {
      agents: [
        {
          terminalId: 'term-1',
          title: 'Claude',
          agent: 'claude',
          state: 'working',
          stateStartedAt: NOW,
          sessionId: 's1'
        },
        { terminalId: 'term-2', title: 'Codex', agent: 'codex', state: 'working', stateStartedAt: NOW }
      ]
    })
    await worker.emit('agent.status.changed', { workspaceId: 'ctx-1', paneKey: 'p', state: 'working', receivedAt: NOW })
    await until(
      () => (host.callsOf('statusBar.update').at(-1) as { text?: string } | undefined)?.text === '2 active',
      'the badge follows the agents'
    )
    const calls = host.callsOf('statusBar.update').length
    await worker.emit('agent.status.changed', { workspaceId: 'ctx-1', paneKey: 'p', state: 'working', receivedAt: NOW })
    await new Promise((resolve) => setTimeout(resolve, 700))
    assert.equal(host.callsOf('statusBar.update').length, calls, 'an unchanged badge is not sent again')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: file.open checks again right before opening: a swapped file, a link or a moved focus is refused', async () => {
  const git: GitRunner = async (args, cwd) => (args.includes('rev-parse') ? `${cwd}\n${join(cwd, '.git')}\n` : '')
  const {
    box,
    ws,
    host,
    worker: w
  } = setup({ git, entries: (dir) => claudeNoisyEntries(dir.replace(/\\/g, '/'), 's1') })
  const file = write(join(ws, 'docs', 'progress.md'), '# progress')
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    await worker.request('session.deliverables', { key: 'claude:s1' })
    const open = () => worker.request('file.open', { key: 'claude:s1', path: 'docs/progress.md' })

    const list = () => worker.request('session.deliverables', { key: 'claude:s1' })
    assert.deepEqual(await open(), { opened: true })

    // Turned into a folder after it was listed: refused at once.
    rmSync(file)
    mkdirSync(file)
    await assert.rejects(open(), /not one this session wrote/)
    // Put back as a new file at the same path: not the file that was listed, so refused without
    // any editor.open, until the Deliverables list shows it again.
    rmSync(file, { recursive: true })
    write(file, '# progress')
    const before = host.callsOf('editor.open').length
    await assert.rejects(open(), /not one this session wrote/)
    assert.equal(host.callsOf('editor.open').length, before, 'a replaced file is never handed to editor.open')
    await list()
    assert.deepEqual(await open(), { opened: true })

    // The first editor.open fails and the file is swapped meanwhile: the retry is refused.
    const opens = host.callsOf('editor.open').length
    host.respond('editor.open', () => {
      const other = write(join(box.root, 'swap.md'), '# swapped')
      rmSync(file)
      renameSync(other, file)
      throw new Error('no such workspace')
    })
    await assert.rejects(open(), /not one this session wrote/)
    assert.equal(host.callsOf('editor.open').length, opens + 1, 'no second editor.open for a swapped file')

    // The first editor.open fails and the focus moves meanwhile: the retry is refused.
    host.respond('editor.open', () => {
      host.respond('workspace.readContext', {
        workspaceId: 'ctx-2',
        branch: 'dev',
        displayName: 'other',
        terminals: []
      })
      throw new Error('no such workspace')
    })
    await list()
    await assert.rejects(open(), /not in the focused workspace/)
    host.respond('workspace.readContext', { workspaceId: 'ctx-1', branch: 'main', displayName: 'app', terminals: [] })
    host.respond('editor.open', { opened: true })

    await list()
    // A folder on the way swapped for a link (a junction on Windows) to the same files elsewhere.
    const elsewhere = join(box.root, 'elsewhere')
    write(join(elsewhere, 'progress.md'), '# elsewhere')
    rmSync(join(ws, 'docs'), { recursive: true })
    if (link(elsewhere, join(ws, 'docs'), 'dir')) await assert.rejects(open(), /not one this session wrote/)
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: file.open lists the sessions again: a session gone since the panel listed it opens nothing', async () => {
  const git: GitRunner = async (args, cwd) => (args.includes('rev-parse') ? `${cwd}\n${join(cwd, '.git')}\n` : '')
  const {
    box,
    ws,
    host,
    worker: w
  } = setup({ git, entries: (dir) => claudeNoisyEntries(dir.replace(/\\/g, '/'), 's1') })
  write(join(ws, 'docs', 'progress.md'), '# progress')
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    await worker.request('session.deliverables', { key: 'claude:s1' })
    // The session goes away: Orca no longer lists it and its transcript is moved off. The worker's
    // last listing still has it, but file.open lists again and refuses before any editor.open.
    host.respond('agent.listSessions', { sessions: [], truncated: false })
    host.respond('agents.list', { agents: [] })
    const projects = join(box.env.home, '.claude', 'projects')
    renameSync(projects, join(box.root, 'moved-projects'))
    const before = host.callsOf('editor.open').length
    await assert.rejects(
      worker.request('file.open', { key: 'claude:s1', path: 'docs/progress.md' }),
      /not in the focused workspace/
    )
    assert.equal(host.callsOf('editor.open').length, before, 'no editor.open for a session that is gone')
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: an over-long session key is refused, and titles are cut to 300 characters', async () => {
  const { box, host, worker: w } = setup()
  host.respond('agent.listSessions', {
    sessions: [
      {
        sessionId: 's1',
        agent: 'claude',
        title: 'T'.repeat(5000),
        workspaceId: 'wl-1',
        hostId: 'local',
        branch: 'main',
        createdAt: T0,
        updatedAt: T0 + 71 * 60_000,
        messageCount: 6,
        totalTokens: 100,
        running: true
      },
      {
        sessionId: 'x'.repeat(400),
        agent: 'claude',
        title: 'long id',
        workspaceId: 'wl-1',
        hostId: 'local',
        branch: 'main',
        createdAt: T0,
        updatedAt: T0,
        messageCount: 1,
        totalTokens: 1,
        running: false
      }
    ],
    truncated: false
  })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const { sessions } = await worker.request('sessions.list')
    assert.ok(sessions.every((s) => s.title.length <= 300 && s.key.length <= 256))
    assert.ok(!sessions.some((s) => s.title === 'long id'), 'a session whose key would be too long is not listed')
    for (const method of ['session.timeline', 'session.summary', 'session.deliverables'] as const) {
      await assert.rejects(worker.request(method, { key: `claude:${'x'.repeat(400)}` }), /not in the focused workspace/)
    }
    await assert.rejects(
      worker.request('file.open', { key: `claude:${'k'.repeat(10_000)}`, path: 'a.md' }),
      /not in the focused workspace/
    )
    const card = await worker.request('session.summary', { key: 'claude:s1' })
    assert.ok(card.title.length <= 300)
    assert.ok(jsonBytes(card) <= 192 * 1024)
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('worker: a workspace with no agent session yet still lists its screenshots folder', async () => {
  const { box, screenshots, host, worker: w } = setup()
  const fresh = join(box.root, 'fresh')
  mkdirSync(fresh, { recursive: true })
  write(join(screenshots, 'fresh', 'landing.png'), png())
  host.respond('workspace.readContext', { workspaceId: 'ctx-9', branch: 'main', displayName: 'fresh', terminals: [] })
  host.respond('workspace.list', {
    workspaces: [
      { id: 'wl-9', kind: 'folder', name: 'fresh', project: 'fresh', path: fresh, branch: 'main', hostId: 'local' }
    ],
    truncated: false
  })
  host.respond('agents.list', { agents: [] })
  host.respond('agent.listSessions', { sessions: [], truncated: false })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const listed = await worker.request('sessions.list')
    assert.equal(listed.selectedKey, null)
    const { shots, total } = await worker.request('shots.list', { key: null })
    assert.equal(total, 1)
    assert.equal(shots[0]!.fileName, 'landing.png')
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})
