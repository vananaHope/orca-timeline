// Bot mode end to end over Orca's mock host: a bot home's chats, their milestones, the workers'
// deliverables rolled up, the questions, and the read-only `orca` CLI (a fake, synthetic answers).
import { mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { JsonValue } from 'orca'
import { ANSWER_BUDGET_BYTES, jsonBytes } from './budget.ts'
import type { GitRunner } from './git.ts'
import {
  BOT_ID,
  botChatEntries,
  cliEnvelope,
  fakeBotCli,
  HOME_CHAT,
  iso,
  link,
  png,
  sandbox,
  T0,
  WORK_CHAT,
  WORKER_DISPATCH,
  WORKER_SESSION,
  workerPreamble,
  write,
  writeBotHome,
  writeClaude
} from './test-fixtures.ts'
import { createWorker } from './worker.ts'

const NOW = T0 + 40 * 60_000
const R = '\x1e'
const F = '\x1f'

async function until(check: () => boolean, label: string, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** The worker preamble Orca types into a dispatched worker's first prompt (synthetic ids). */
function preamble(task: string, dispatch: string | null): string {
  return dispatch ? workerPreamble(task, dispatch) : task
}

/** A worker's transcript in its own workspace: it writes a file and saves a screenshot. */
function workerEntries(cwd: string, sessionId: string, dispatch: string | null = WORKER_DISPATCH): unknown[] {
  const base = { cwd, sessionId, isSidechain: false, userType: 'external' }
  return [
    {
      ...base,
      type: 'user',
      timestamp: iso(3),
      message: { role: 'user', content: preamble('Build the export button.', dispatch) }
    },
    {
      ...base,
      type: 'assistant',
      timestamp: iso(5),
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Writing it.' },
          {
            type: 'tool_use',
            id: 'w1',
            name: 'Write',
            input: { file_path: join(cwd, 'src', 'export.ts'), content: 'x' }
          }
        ]
      }
    },
    {
      ...base,
      type: 'user',
      timestamp: iso(6),
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'w1',
            content: 'File created successfully. Saved screenshot to shots/export-after.png'
          }
        ]
      }
    },
    {
      ...base,
      type: 'assistant',
      timestamp: iso(18),
      message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }
    }
  ]
}

type Runner = (args: readonly string[]) => Promise<string>

function setup(
  options: {
    needsYou?: boolean
    fail?: boolean
    wrap?: (runner: Runner) => Runner
    botHostId?: string
    /** What the plugin's storage holds at the start, given the worker workspace's folder. */
    storage?: (wsWorker: string) => Record<string, JsonValue>
  } = {}
) {
  const box = sandbox()
  const botHome = writeBotHome(box.env)
  writeClaude(box.env, botHome, 'chat-session', botChatEntries(botHome, 'chat-session'))
  const wsWorker = join(box.root, 'export-button')
  mkdirSync(join(wsWorker, '.git'), { recursive: true })
  write(join(wsWorker, 'src', 'export.ts'), 'export const x = 1')
  write(join(wsWorker, 'shots', 'export-after.png'), png())
  writeClaude(box.env, wsWorker, 'w1', workerEntries(wsWorker, 'w1'))
  const repo = join(box.root, 'app')
  mkdirSync(join(repo, '.git'), { recursive: true })
  const code = join(box.root, 'code')
  writeClaude(box.env, code, 'c1')
  const cli = fakeBotCli({ workerWorkspace: 'export-button', needsYou: options.needsYou, fail: options.fail })
  const runner = options.wrap ? options.wrap(cli.runner) : cli.runner
  const gitCalls: { args: readonly string[]; cwd: string }[] = []
  const git: GitRunner = async (args, cwd) => {
    gitCalls.push({ args, cwd })
    if (args.includes('rev-parse')) return `${cwd}\n${join(cwd, '.git')}\n`
    if (args.some((a) => a === '--grep=(#7)')) {
      return `${R}${'d'.repeat(40)}${F}ddddddd${F}${Math.floor((T0 + 25 * 60_000) / 1000)}${F}feat: export button (#7)\n\nsrc/export.ts\n`
    }
    return `${R}${'e'.repeat(40)}${F}eeeeeee${F}${Math.floor((T0 + 10 * 60_000) / 1000)}${F}feat: export button\n\nsrc/export.ts\n`
  }
  const rows = [
    {
      id: 'wl-bot',
      kind: 'folder',
      name: 'helper',
      project: null,
      path: botHome,
      branch: null,
      hostId: options.botHostId ?? 'local'
    },
    {
      id: 'wl-worker',
      kind: 'worktree',
      name: 'export-button',
      project: 'app',
      path: wsWorker,
      branch: 'feat/export',
      hostId: 'local'
    },
    { id: 'wl-app', kind: 'worktree', name: 'app', project: 'app', path: repo, branch: 'main', hostId: 'local' },
    { id: 'wl-code', kind: 'folder', name: 'code', project: 'code', path: code, branch: 'main', hostId: 'local' }
  ]
  const worker = createWorker({ env: box.env, now: () => NOW, git, orca: runner, runner: async () => '{}' })
  const host = mockHost({
    storage: options.storage?.(wsWorker) ?? {},
    settings: { screenshotsDir: join(box.root, 'screenshots'), summaryEnabled: false },
    results: {
      'workspace.readContext': { workspaceId: 'wl-bot', branch: '', displayName: 'helper', terminals: [] },
      'workspace.list': { workspaces: rows, truncated: false },
      'agents.list': { agents: [] },
      'agent.listSessions': { sessions: [], truncated: false },
      'editor.open': { opened: true },
      'statusBar.update': { ok: true },
      'terminal.focus': { focused: true },
      'workspace.open': { opened: true }
    }
  })
  return { box, botHome, wsWorker, rows, host, worker, cli, gitCalls }
}

const ALLOWED = ['bot list', 'bot chats', 'bot item list', 'bot item show', 'bot work list']

/** Every `orca` run read: a known read command, `--json`, values joined to their flags. */
function assertReadOnly(calls: readonly string[][]) {
  assert.ok(calls.length > 0, 'the CLI was asked')
  for (const args of calls) {
    const command = args.filter((a) => !a.startsWith('--')).join(' ')
    assert.ok(ALLOWED.includes(command), `orca ${args.join(' ')} is a read command`)
    assert.ok(args.includes('--json'), args.join(' '))
    for (const a of args.filter((x) => x.startsWith('--') && x !== '--json' && x !== '--all'))
      assert.match(a, /^--\w+=/)
  }
}

test('bot mode: a bot home lists its chats, the latest chosen, its timeline clean with milestone rows', async () => {
  const { box, host, worker: w, cli } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const list = await worker.request('sessions.list')
    assert.equal(list.mode, 'bot')
    assert.deepEqual(list.bot, { id: '00000000-0000-4000-8000-0000000000b1', name: 'Helper Bot', agent: 'claude' })
    assert.deepEqual(
      list.sessions.map((s) => [s.key, s.title, s.chat?.id ?? null, s.hasTranscript]),
      [
        ['claude:chat-session', 'Export work', WORK_CHAT, true],
        [`claude:chat-${HOME_CHAT}`, 'Home', HOME_CHAT, false]
      ]
    )
    assert.equal(list.selectedKey, 'claude:chat-session')

    const timeline = await worker.request('session.timeline', { key: 'claude:chat-session' })
    const texts = timeline.turns.map((t) => t.text).join('\n')
    for (const noise of ['<system-reminder>', 'NO_REPLY', '[Orca', '[Payload', '<SYSTEM_MESSAGE>']) {
      assert.ok(!texts.includes(noise), `no ${noise}`)
    }
    assert.deepEqual(
      timeline.turns.map((t) => [t.role, t.mail?.kind ?? null, t.mail?.from ?? null]),
      [
        ['user', null, null],
        ['assistant', null, null],
        ['user', 'worker_done', '11111111'],
        ['user', 'handoff', 'bot:Reviewer Bot'],
        ['assistant', null, null]
      ]
    )
    assert.deepEqual(
      timeline.milestones?.map((m) => [m.kind, m.label, m.workspace?.id ?? null]),
      [
        ['start', '⚙ Claude 작업 시작 · #7', 'wl-worker'],
        ['done', '✓ Claude 완료 · #7 · Export button done', 'wl-worker'],
        ['pr', '⎇ PR example/app#7 · #7', null],
        ['item', '✓ #7 완료 · Export button', null]
      ]
    )
    assert.ok(jsonBytes(timeline) < ANSWER_BUDGET_BYTES)

    // A chat with no transcript yet still has its timeline answer (empty), never an error.
    const home = await worker.request('session.timeline', { key: `claude:chat-${HOME_CHAT}` })
    assert.deepEqual(home.turns, [])
    assert.deepEqual(home.milestones, [])
    assertReadOnly(cli.calls)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: Deliverables roll up the workers’ files, commits and merged pull requests', async () => {
  const { box, host, worker: w, gitCalls } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const d = await worker.request('session.deliverables', { key: 'claude:chat-session' })
    assert.deepEqual(d.workers, [
      { id: WORKER_DISPATCH, label: 'export-button', agent: 'claude', state: 'working', live: true }
    ])
    assert.deepEqual(
      d.files.map((f) => [f.path, f.worker]),
      [['src/export.ts', WORKER_DISPATCH]]
    )
    assert.deepEqual(
      d.commits.map((c) => [c.short, c.source]),
      [['eeeeeee', 'export-button']]
    )
    assert.deepEqual(
      d.prs?.map((p) => [p.url, p.label, p.item, p.merged?.short, p.merged?.source]),
      [['https://github.com/example/app/pull/7', 'example/app#7', 7, 'ddddddd', 'app']]
    )
    assert.ok(
      gitCalls.every((c) => !c.args.some((a) => /^(push|commit|reset|checkout|fetch|merge)$/.test(a))),
      'git only reads'
    )

    // A worker file opens in the worker's own workspace.
    assert.deepEqual(
      await worker.request('file.open', { key: 'claude:chat-session', path: 'src/export.ts', worker: WORKER_DISPATCH }),
      { opened: true }
    )
    assert.deepEqual(host.callsOf('editor.open').at(-1), { workspaceId: 'wl-worker', path: 'src/export.ts' })
    const before = host.callsOf('editor.open').length
    await assert.rejects(
      worker.request('file.open', { key: 'claude:chat-session', path: 'src/export.ts', worker: 'ctx_other' }),
      /not one this session wrote/
    )
    await assert.rejects(
      worker.request('file.open', { key: 'claude:chat-session', path: 'src/other.ts', worker: WORKER_DISPATCH }),
      /not one this session wrote/
    )
    assert.equal(host.callsOf('editor.open').length, before, 'nothing unlisted is opened')
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: a worker file swapped, linked, or whose workspace is gone is never opened', async () => {
  const { box, wsWorker, rows, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  const open = () =>
    worker.request('file.open', { key: 'claude:chat-session', path: 'src/export.ts', worker: WORKER_DISPATCH })
  const list = () => worker.request('session.deliverables', { key: 'claude:chat-session' })
  try {
    await worker.request('sessions.list')
    await list()
    const file = join(wsWorker, 'src', 'export.ts')
    const other = write(join(box.root, 'swap.ts'), 'other')
    rmSync(file)
    renameSync(other, file)
    const before = host.callsOf('editor.open').length
    await assert.rejects(open(), /not one this session wrote/)
    assert.equal(host.callsOf('editor.open').length, before, 'a replaced file (new inode) is refused')

    await list()
    assert.deepEqual(await open(), { opened: true })
    host.respond('workspace.list', { workspaces: rows.filter((r) => r.id !== 'wl-worker'), truncated: false })
    await assert.rejects(open(), /not one this session wrote/)
    host.respond('workspace.list', { workspaces: rows, truncated: false })

    await list()
    const elsewhere = join(box.root, 'elsewhere')
    write(join(elsewhere, 'export.ts'), 'elsewhere')
    rmSync(join(wsWorker, 'src'), { recursive: true })
    if (link(elsewhere, join(wsWorker, 'src'), 'dir')) await assert.rejects(open(), /not one this session wrote/)
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: worker shots are listed and read only while the bot home has the focus', async () => {
  const { box, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const { shots } = await worker.request('shots.list', { key: 'claude:chat-session' })
    const shot = shots.find((s) => s.fileName === 'export-after.png')
    assert.ok(shot, 'the worker’s screenshot is rolled up')
    assert.equal(shot.worker, 'export-button')
    const chunk = await worker.request('shot.readImageChunk', { shotId: shot.id, offset: 0 })
    assert.equal(chunk.done, true)
    const timeline = await worker.request('session.timeline', { key: 'claude:chat-session' })
    assert.ok(
      timeline.shots.some((s) => s.id === shot.id),
      'it shows in the chat’s timeline'
    )
    const single = await worker.request('compare.open', { before: shot.id, key: 'claude:chat-session' })
    assert.equal(single.opened, true)
    const { token } = JSON.parse(readFileSync(single.path, 'utf8')) as { token: string }
    assert.equal((await worker.request('compare.resolve', { token })).mode, 'single')

    // The focus moves to a code workspace: the worker shot is no longer readable from the panel.
    host.respond('workspace.readContext', {
      workspaceId: 'wl-code',
      branch: 'main',
      displayName: 'code',
      terminals: []
    })
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await assert.rejects(
      worker.request('shot.readImageChunk', { shotId: shot.id, offset: 0 }),
      /not part of the focused workspace/
    )
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: a code workspace keeps its own sessions, no bot chat and no milestone', async () => {
  const { box, host, worker: w } = setup()
  host.respond('workspace.readContext', { workspaceId: 'wl-code', branch: 'main', displayName: 'code', terminals: [] })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const list = await worker.request('sessions.list')
    assert.equal(list.mode, 'workspace')
    assert.equal(list.bot, null)
    assert.deepEqual(
      list.sessions.map((s) => s.key),
      ['claude:c1']
    )
    const timeline = await worker.request('session.timeline', { key: 'claude:c1' })
    assert.equal(timeline.milestones, undefined)
    assert.ok(timeline.turns.every((t) => !t.mail))
    await assert.rejects(
      worker.request('session.timeline', { key: 'claude:chat-session' }),
      /not in the focused workspace/
    )
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: questions and workers of every local bot; the status bar counts them; nothing is ever sent', async () => {
  const { box, host, worker: w, cli } = setup({ needsYou: true })
  host.respond('agents.list', {
    agents: [
      {
        terminalId: `orca_session_id:${WORK_CHAT}`,
        title: 'Helper',
        agent: 'claude',
        state: 'waiting',
        stateStartedAt: NOW
      }
    ]
  })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const overview = await worker.request('bots.overview', { force: true })
    assert.equal(overview.available, true)
    assert.deepEqual(
      overview.bots.map((b) => [b.name, b.needsYou, b.openItems, b.working, b.workspaceId]),
      [
        ['Helper Bot', 1, 1, 1, 'wl-bot'],
        ['Reviewer Bot', 0, 0, 0, null]
      ]
    )
    const [q] = overview.questions
    assert.equal(q?.bot, 'Helper Bot')
    assert.equal(q?.item, 8)
    assert.equal(q?.workspaceId, 'wl-bot')
    assert.equal(q?.terminalId, `orca_session_id:${WORK_CHAT}`, 'the chat’s terminal, to answer in it')
    assert.deepEqual(
      q?.decisions[0]?.options.map((o) => [o.label, o.recommended]),
      [
        ['Merge now', false],
        ['Wait for Monday', true]
      ]
    )
    assert.deepEqual(
      overview.workers.map((x) => [x.id, x.live, x.workspaceId]),
      [
        [WORKER_DISPATCH, true, 'wl-worker'],
        ['ctx_0000000000b3', false, null]
      ],
      'a paired server’s worker is left out'
    )
    await until(
      () =>
        (host.callsOf('statusBar.update').at(-1) as { text?: string } | undefined)?.text === '? 1 needs you · 1 worker',
      'the status bar counts the bots'
    )
    assertReadOnly(cli.calls)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: without the orca CLI a bot home falls back to its local transcripts', async () => {
  const { box, host, worker: w } = setup({ fail: true })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const list = await worker.request('sessions.list')
    assert.equal(list.mode, 'bot')
    assert.deepEqual(
      list.sessions.map((s) => [s.key, s.chat ?? null]),
      [['claude:chat-session', null]]
    )
    const timeline = await worker.request('session.timeline', { key: 'claude:chat-session' })
    assert.ok(timeline.turns.length > 0)
    const overview = await worker.request('bots.overview', { force: true })
    assert.equal(overview.available, false)
    assert.match(overview.notice ?? '', /orca CLI not found/)
    const d = await worker.request('session.deliverables', { key: 'claude:chat-session' })
    assert.equal(d.workers, undefined)
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

/** A wrapped fake CLI whose answers a test changes as it goes. */
function liveCli() {
  const state = { unlink: false, moveTo: null as string | null, fail: false, reads: [] as string[][] }
  const wrap =
    (runner: Runner): Runner =>
    async (args) => {
      state.reads.push([...args])
      if (state.fail) throw new Error('orca is gone')
      const out = await runner(args)
      const command = args.filter((a) => !a.startsWith('--')).join(' ')
      const envelope = JSON.parse(out) as { result?: { items?: Record<string, unknown>[] } }
      if (state.unlink && command === 'bot item list') {
        for (const item of envelope.result?.items ?? []) item.links = []
      }
      if (state.moveTo && command === 'bot work list') {
        for (const w of envelope.result?.items ?? []) if (w.dispatchId === WORKER_DISPATCH) w.workspace = state.moveTo
      }
      return JSON.stringify(envelope)
    }
  return { state, wrap }
}

test('bot mode: a worker file opens only while the CLI, read again uncached, still ties it to this chat', async () => {
  const live = liveCli()
  const { box, botHome, host, worker: w } = setup({ wrap: live.wrap })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  const open = () =>
    worker.request('file.open', { key: 'claude:chat-session', path: 'src/export.ts', worker: WORKER_DISPATCH })
  const chatReads = () => live.state.reads.filter((a) => a.includes('item') && a.includes(`--chat=${WORK_CHAT}`)).length
  try {
    await worker.request('sessions.list')
    await worker.request('session.deliverables', { key: 'claude:chat-session' })
    const before = chatReads()
    assert.deepEqual(await open(), { opened: true })
    assert.ok(chatReads() > before, 'the chat’s items are read again for the open, not from the cache')
    const opened = host.callsOf('editor.open').length

    // The chat no longer links the worker's dispatch.
    live.state.unlink = true
    await assert.rejects(open(), /not one this session wrote/)
    live.state.unlink = false

    // The dispatch now works in another workspace.
    live.state.moveTo = 'app'
    await assert.rejects(open(), /not one this session wrote/)
    live.state.moveTo = null

    // The CLI cannot answer: refused, never opened from what was known before.
    live.state.fail = true
    await assert.rejects(open(), /not one this session wrote|not in the focused workspace/)
    live.state.fail = false

    // The bot home now holds another bot.
    writeFileSync(join(botHome, 'bot.json'), JSON.stringify({ id: 'other-bot', name: 'Helper Bot', agent: 'claude' }))
    await assert.rejects(open(), /not one this session wrote|not in the focused workspace/)
    assert.equal(host.callsOf('editor.open').length, opened, 'nothing was opened after the first')
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: a worker’s shots are approved only when in its time; compare names only shots its listing showed', async () => {
  const { box, host, worker: w } = setup()
  // The worker's own convention folder (its workspace name): one shot while it worked, one from hours before.
  const shots = join(box.root, 'screenshots', 'export-button')
  const inside = write(join(shots, 'during.png'), png())
  const outside = write(join(shots, 'long-before.png'), png())
  utimesSync(inside, new Date(T0 + 10 * 60_000), new Date(T0 + 10 * 60_000))
  utimesSync(outside, new Date(T0 - 5 * 60 * 60_000), new Date(T0 - 5 * 60 * 60_000))
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const listed = await worker.request('shots.list', { key: 'claude:chat-session' })
    const names = listed.shots.map((s) => s.fileName)
    assert.ok(names.includes('during.png'), names.join(', '))
    assert.ok(!names.includes('long-before.png'), 'a shot outside the worker’s time is never listed')
    const during = listed.shots.find((s) => s.fileName === 'during.png')!

    // Listed for this chat: it opens with this chat's key, never with another chat's or none.
    assert.equal((await worker.request('compare.open', { before: during.id, key: 'claude:chat-session' })).opened, true)
    await worker.request('shots.list', { key: `claude:chat-${HOME_CHAT}` })
    await assert.rejects(
      worker.request('compare.open', { before: during.id, key: `claude:chat-${HOME_CHAT}` }),
      /listed shot/
    )
    await assert.rejects(worker.request('compare.open', { before: during.id }), /listed shot/)
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: roll-up reads only the worker’s dispatch: its own transcript and its own time', async () => {
  const { box, wsWorker, host, worker: w } = setup()
  // Another session in the same workspace, never handed this dispatch, writes a file.
  const stray = workerEntries(wsWorker, 'w2', null).map((e) =>
    JSON.parse(JSON.stringify(e).replace(/export\.ts/g, 'stray.ts'))
  )
  write(join(wsWorker, 'src', 'stray.ts'), 'stray')
  writeClaude(box.env, wsWorker, 'w2', stray)
  // The worker's own transcript writes one more file long after the dispatch settled.
  const late = { cwd: wsWorker, sessionId: 'w1', isSidechain: false, userType: 'external' }
  writeClaude(box.env, wsWorker, 'w1', [
    ...workerEntries(wsWorker, 'w1'),
    {
      ...late,
      type: 'assistant',
      timestamp: iso(90),
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'w9', name: 'Write', input: { file_path: join(wsWorker, 'late.ts'), content: 'x' } }
        ]
      }
    },
    {
      ...late,
      type: 'user',
      timestamp: iso(91),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'w9', content: 'File created successfully' }]
      }
    }
  ])
  write(join(wsWorker, 'late.ts'), 'late')
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const d = await worker.request('session.deliverables', { key: 'claude:chat-session' })
    assert.deepEqual(
      d.files.map((f) => f.path),
      ['src/export.ts'],
      'neither another session’s file nor a file from after the dispatch'
    )
    assert.deepEqual(
      d.workers?.map((x) => x.id),
      [WORKER_DISPATCH],
      'a worker of another chat with the same title is not this chat’s'
    )
    await assert.rejects(
      worker.request('file.open', { key: 'claude:chat-session', path: 'src/stray.ts', worker: WORKER_DISPATCH }),
      /not one this session wrote/
    )
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: a bot home on a paired host, or a bot this computer’s list leaves out, is never read', async () => {
  for (const variant of ['remote-host', 'unlisted-bot'] as const) {
    const {
      box,
      botHome,
      host,
      worker: w,
      cli
    } = setup({ botHostId: variant === 'remote-host' ? 'paired-1' : 'local' })
    if (variant === 'unlisted-bot') {
      writeFileSync(
        join(botHome, 'bot.json'),
        JSON.stringify({ id: 'not-listed', name: 'Helper Bot', agent: 'claude' })
      )
    }
    const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
    try {
      const list = await worker.request('sessions.list')
      assert.ok(
        list.sessions.every((s) => !s.chat),
        `${variant}: no chat of it`
      )
      const timeline = await worker.request('session.timeline', { key: 'claude:chat-session' })
      assert.deepEqual(timeline.milestones ?? [], [], variant)
      const d = await worker.request('session.deliverables', { key: 'claude:chat-session' })
      assert.equal(d.workers, undefined, variant)
      const read = cli.calls.filter(
        (a) => a[1] === 'chats' || (a[1] === 'item' && a.some((x) => x.startsWith('--chat=')))
      )
      assert.deepEqual(read, [], `${variant}: its chats and items are never read`)
    } finally {
      await worker.deactivate()
      box.dispose()
    }
  }
})

test('bot mode: a worker’s mail carries its dispatch; a long chat keeps its newest milestones', async () => {
  // Sixty settled workers with long reports: more milestones than the budget holds.
  const many = Array.from({ length: 60 }, (_, i) => ({
    number: 100 + i,
    title: `Item ${i}`,
    status: 'done',
    chat: { id: WORK_CHAT, kind: 'chat', title: 'Export work' },
    links: [
      {
        kind: 'dispatch',
        ref: `ctx_${String(i).padStart(12, '0')}`,
        title: `Worker ${i}`,
        state: 'completed',
        agent: 'claude',
        host: null,
        startedAt: T0 + i * 1000,
        settledAt: T0 + i * 1000 + 500,
        report: { subject: `Report ${i}`, body: 'r'.repeat(3000) }
      }
    ],
    createdAt: T0,
    updatedAt: T0 + i * 1000 + 500,
    closedAt: T0 + i * 1000 + 500
  }))
  const wrap =
    (runner: Runner): Runner =>
    async (args) =>
      args.includes(`--chat=${WORK_CHAT}`) ? cliEnvelope({ items: many }) : runner(args)
  const { box, host, worker: w } = setup({ wrap })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const timeline = await worker.request('session.timeline', { key: 'claude:chat-session' })
    const mail = timeline.turns.find((t) => t.mail?.kind === 'worker_done')
    assert.equal(mail?.dispatchId, WORKER_DISPATCH, 'the mail names the dispatch from its payload')
    const items = new Set(timeline.milestones?.map((m) => m.item))
    assert.ok(items.has(159), 'the newest worker is kept')
    assert.ok(!items.has(100), 'the oldest goes first')
    const settled = timeline.milestones?.find((m) => m.id === `settle:ctx_${'0'.repeat(10)}59`)
    assert.deepEqual(settled?.dispatchIds, [`ctx_${'0'.repeat(10)}59`])
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: file.open reads the chats past every cache, and refuses when the focus moved while the CLI answered', async () => {
  const state = { dropChat: false, onWork: null as (() => void) | null }
  const wrap =
    (runner: Runner): Runner =>
    async (args) => {
      const out = await runner(args)
      const command = args.filter((a) => !a.startsWith('--')).join(' ')
      if (command === 'bot work list' && state.onWork) state.onWork()
      if (!state.dropChat || command !== 'bot chats') return out
      const envelope = JSON.parse(out) as { result: { chats: { id: string }[] } }
      envelope.result.chats = envelope.result.chats.filter((c) => c.id !== WORK_CHAT)
      return JSON.stringify(envelope)
    }
  const { box, host, cli, worker: w } = setup({ wrap })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  const open = () =>
    worker.request('file.open', { key: 'claude:chat-session', path: 'src/export.ts', worker: WORKER_DISPATCH })
  const chatReads = () => cli.calls.filter((a) => a.includes('chats')).length
  try {
    await worker.request('sessions.list')
    await worker.request('session.deliverables', { key: 'claude:chat-session' })
    assert.deepEqual(await open(), { opened: true })
    const opened = host.callsOf('editor.open').length

    // The focus moves to another workspace while the CLI is read again: refused, nothing opened.
    state.onWork = () => {
      state.onWork = null
      host.respond('workspace.readContext', {
        workspaceId: 'wl-code',
        branch: 'main',
        displayName: 'code',
        terminals: []
      })
    }
    await assert.rejects(open(), /not in the focused workspace/)
    assert.equal(host.callsOf('editor.open').length, opened, 'nothing opened while the focus moved')
    host.respond('workspace.readContext', { workspaceId: 'wl-bot', branch: '', displayName: 'helper', terminals: [] })
    assert.deepEqual(await open(), { opened: true }, 'opens again once the bot home has the focus')

    // The chat was closed a moment ago: the CLI's 15 s answer still lists it, a fresh read does not.
    state.dropChat = true
    const before = chatReads()
    await assert.rejects(open(), /not one this session wrote|not in the focused workspace/)
    assert.ok(chatReads() > before, 'the chats were read again, past the cache')
    assert.equal(host.callsOf('editor.open').length, opened + 1, 'nothing opened for a closed chat')
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: a shared project folder’s shots are never a worker’s; its hook shots and own folder are', async () => {
  // A hook saw an image in the worker's workspace during the dispatch, and one before it began.
  const {
    box,
    wsWorker,
    host,
    worker: w
  } = setup({
    storage: (ws) => ({
      hookShots: [
        {
          path: join(ws, 'shots', 'hooked.png'),
          at: T0 + 8 * 60_000,
          workspaceId: 'wl-worker',
          terminalId: WORKER_SESSION
        },
        {
          path: join(ws, 'shots', 'early.png'),
          at: T0 - 60 * 60_000,
          workspaceId: 'wl-worker',
          terminalId: WORKER_SESSION
        },
        // The same workspace and time, another agent's terminal, or a terminal the hook could not tell.
        {
          path: join(ws, 'shots', 'other-agent.png'),
          at: T0 + 8 * 60_000,
          workspaceId: 'wl-worker',
          terminalId: 'orca_session_id:00000000-0000-4000-8000-0000000000d9'
        },
        { path: join(ws, 'shots', 'no-terminal.png'), at: T0 + 8 * 60_000, workspaceId: 'wl-worker', terminalId: null }
      ]
    })
  })
  for (const name of ['hooked', 'early', 'other-agent', 'no-terminal'])
    write(join(wsWorker, 'shots', `${name}.png`), png())
  // `~/screenshots/app` is every checkout of the project's: a shot there while the worker ran is not its own.
  const shared = write(join(box.root, 'screenshots', 'app', 'shared-during.png'), png())
  utimesSync(shared, new Date(T0 + 10 * 60_000), new Date(T0 + 10 * 60_000))
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    await worker.request('sessions.list')
    const names = (await worker.request('shots.list', { key: 'claude:chat-session' })).shots.map((s) => s.fileName)
    assert.ok(!names.includes('shared-during.png'), `the project folder is shared: ${names.join(', ')}`)
    assert.ok(names.includes('hooked.png'), names.join(', '))
    assert.ok(!names.includes('early.png'), 'a hook shot from before the dispatch is not its own')
    assert.ok(!names.includes('other-agent.png'), 'another terminal’s hook shot in the same workspace and time')
    assert.ok(!names.includes('no-terminal.png'), 'a hook shot with no terminal')
    assert.ok(names.includes('export-after.png'), 'the dispatch’s own transcript names it')
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: a hundred questions are counted all, sent compact, and the cut is said, never silent', async () => {
  const hundred = Array.from({ length: 100 }, (_, i) => ({
    number: 200 + i,
    title: `Question item ${i}`,
    status: 'needs_you',
    chat: { id: WORK_CHAT, kind: 'chat', title: 'Export work' },
    question: {
      eventId: `ev-${i}`,
      text: `Decide on ${i}. ${'context '.repeat(400)}`,
      decisions: [
        {
          question: `Which way for ${i}?`,
          replies: Array.from({ length: 12 }, (_, o) => ({ label: `Option ${o}`, detail: 'd'.repeat(300) }))
        }
      ]
    },
    links: [],
    createdAt: T0,
    updatedAt: T0 + i * 1000,
    closedAt: null
  }))
  const wrap =
    (runner: Runner): Runner =>
    async (args) => {
      const command = args.filter((a) => !a.startsWith('--')).join(' ')
      if (command === 'bot item list' && args.includes(`--bot=${BOT_ID}`)) {
        return cliEnvelope({
          items: args.includes('--status=needs_you') || !args.some((a) => a.startsWith('--chat')) ? hundred : [],
          counts: {}
        })
      }
      return runner(args)
    }
  const { box, host, worker: w } = setup({ wrap })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const overview = await worker.request('bots.overview', { force: true })
    assert.equal(overview.questionsTotal, 100, 'every question is counted')
    assert.ok(jsonBytes(overview) <= ANSWER_BUDGET_BYTES)
    assert.equal(overview.questionsTruncated, overview.questions.length < 100)
    assert.ok(overview.questions.length > 0)
    // Oldest first: the ones left out are the newest.
    assert.equal(overview.questions[0]?.item, 200)
    for (const q of overview.questions) {
      assert.ok(q.context.length <= 1500, 'the context is cut short')
      assert.ok((q.decisions[0]?.options.length ?? 0) <= 8)
    }
    assert.equal(overview.bots.find((b) => b.name === 'Helper Bot')?.needsYou, 100)
    await until(
      () =>
        (host.callsOf('statusBar.update').at(-1) as { text?: string } | undefined)?.text?.startsWith(
          '? 100 needs you'
        ) === true,
      'the status bar counting all hundred'
    )
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: a paired host’s folder that looks like a bot home is never taken for a local bot’s home', async () => {
  const { box, botHome, rows, host, worker: w } = setup({ needsYou: true })
  // The same bot home folder listed for a paired host only: its row is not this computer's.
  host.respond('workspace.list', {
    workspaces: rows.map((r) => (r.id === 'wl-bot' ? { ...r, id: 'wl-remote', hostId: 'paired-1' } : r)),
    truncated: false
  })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    assert.ok(botHome)
    const overview = await worker.request('bots.overview', { force: true })
    const helper = overview.bots.find((b) => b.name === 'Helper Bot')
    assert.equal(helper?.workspaceId, null, 'no remote row as the bot’s home')
    assert.equal(overview.questions[0]?.workspaceId, null)
    assert.ok(!host.callsOf('agents.list').some((c) => (c as { workspaceId?: string }).workspaceId === 'wl-remote'))
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

test('bot mode: a focus change announced while the last focus read waits on workspace.list refuses the open', async () => {
  const { box, rows, host, worker: w } = setup()
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  /** Set to make the next `workspace.list` announce a focus change before it answers. */
  let announce = false
  host.respond('workspace.list', async () => {
    if (announce) {
      announce = false
      // Delivered while this answer is still pending; the answer comes after the worker saw it.
      const seen = Promise.resolve().then(() =>
        worker.emit('workspace.changed', {
          context: { workspaceId: 'wl-code', branch: 'main', displayName: 'code', terminals: [] }
        })
      )
      await Promise.race([seen, new Promise((resolve) => setTimeout(resolve, 200))])
    }
    return { workspaces: rows, truncated: false }
  })
  const open = (input: { path: string; worker: string }) =>
    worker.request('file.open', { key: 'claude:chat-session', ...input })
  try {
    await worker.request('sessions.list')
    await worker.request('session.deliverables', { key: 'claude:chat-session' })
    assert.deepEqual(await open({ path: 'src/export.ts', worker: WORKER_DISPATCH }), { opened: true })
    const opened = host.callsOf('editor.open').length
    // The focus reads still give the bot home (the change landed while they waited): refused all the same.
    announce = true
    await assert.rejects(open({ path: 'src/export.ts', worker: WORKER_DISPATCH }), /not in the focused workspace/)
    assert.equal(host.callsOf('editor.open').length, opened, 'nothing opened')
    // Focus back on the bot home, then only a terminal of it renamed: no focus change, it opens.
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'wl-bot', branch: '', displayName: 'helper', terminals: [] }
    })
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'wl-bot', branch: '', displayName: 'helper', terminals: [{ id: 't1', title: 'renamed' }] }
    })
    assert.deepEqual(await open({ path: 'src/export.ts', worker: WORKER_DISPATCH }), { opened: true })
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})

/** A worker session handed one dispatch, then another, mentioning the same screenshot path under each. */
function reusedSession(cwd: string, first: { dispatch: string; at: number }, second: { dispatch: string; at: number }) {
  const base = { cwd, sessionId: 'w1', isSidechain: false, userType: 'external' }
  const prompt = (minutes: number, dispatch: string, task: string) => ({
    ...base,
    type: 'user',
    timestamp: iso(minutes),
    message: { role: 'user', content: workerPreamble('Take the screenshot.', dispatch, task) }
  })
  const saved = (minutes: number) => ({
    ...base,
    type: 'assistant',
    timestamp: iso(minutes),
    message: { role: 'assistant', content: [{ type: 'text', text: 'Saved screenshot to shots/reused.png' }] }
  })
  return [
    prompt(first.at, first.dispatch, 'task_0000000000b1'),
    saved(first.at + 2),
    prompt(second.at, second.dispatch, 'task_0000000000b2'),
    saved(second.at + 2)
  ]
}

test('bot mode: a reused worker session keeps each dispatch’s mention of a path, and a file written again is the later one’s', async () => {
  const other = 'ctx_0000000000ee'
  // Another dispatch used the session first; this chat's dispatch saved to the same path later.
  {
    const { box, wsWorker, host, worker: w } = setup()
    writeClaude(
      box.env,
      wsWorker,
      'w1',
      reusedSession(wsWorker, { dispatch: other, at: 3 }, { dispatch: WORKER_DISPATCH, at: 8 })
    )
    const file = write(join(wsWorker, 'shots', 'reused.png'), png())
    utimesSync(file, new Date(T0 + 9 * 60_000), new Date(T0 + 9 * 60_000))
    const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
    try {
      await worker.request('sessions.list')
      const shots = (await worker.request('shots.list', { key: 'claude:chat-session' })).shots
      const reused = shots.find((s) => s.fileName === 'reused.png')
      assert.ok(reused, 'the later dispatch’s own mention lists it')
      assert.equal(reused.at, T0 + 10 * 60_000, 'at the time this dispatch mentioned it, not the first mention')
    } finally {
      await worker.deactivate()
      box.dispose()
    }
  }
  // This chat's dispatch saved first; another dispatch wrote the file again after it ended.
  {
    const { box, wsWorker, host, worker: w } = setup()
    writeClaude(
      box.env,
      wsWorker,
      'w1',
      reusedSession(wsWorker, { dispatch: WORKER_DISPATCH, at: 3 }, { dispatch: other, at: 15 })
    )
    const file = write(join(wsWorker, 'shots', 'reused.png'), png())
    utimesSync(file, new Date(T0 + 16 * 60_000), new Date(T0 + 16 * 60_000))
    const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
    try {
      await worker.request('sessions.list')
      const names = (await worker.request('shots.list', { key: 'claude:chat-session' })).shots.map((s) => s.fileName)
      assert.ok(!names.includes('reused.png'), `written again after this dispatch ended: ${names.join(', ')}`)
    } finally {
      await worker.deactivate()
      box.dispose()
    }
  }
})

test('bot mode: a bot home outside ~/.orca/bots, a local folder with its own bot.json, is the bot’s home', async () => {
  const { box, rows, host, worker: w } = setup({ needsYou: true })
  const custom = join(box.root, 'my-bots', 'helper-home')
  write(join(custom, 'bot.json'), JSON.stringify({ id: BOT_ID, name: 'Helper Bot', agent: 'claude' }))
  // A worktree that holds a bot.json too is a code checkout, never taken for the home.
  const checkout = join(box.root, 'checkout-with-bot-json')
  write(join(checkout, 'bot.json'), JSON.stringify({ id: BOT_ID, name: 'Helper Bot', agent: 'claude' }))
  host.respond('workspace.list', {
    workspaces: [
      {
        id: 'wl-checkout',
        kind: 'worktree',
        name: 'checkout',
        project: 'x',
        path: checkout,
        branch: 'main',
        hostId: 'local'
      },
      ...rows.filter((r) => r.id !== 'wl-bot'),
      {
        id: 'wl-custom',
        kind: 'folder',
        name: 'helper-home',
        project: null,
        path: custom,
        branch: null,
        hostId: 'local'
      }
    ],
    truncated: false
  })
  const worker = await mountWorker({ default: w.activate, deactivate: w.deactivate }, { host })
  try {
    const overview = await worker.request('bots.overview', { force: true })
    assert.equal(overview.bots.find((b) => b.name === 'Helper Bot')?.workspaceId, 'wl-custom')
    assert.equal(overview.questions[0]?.workspaceId, 'wl-custom', 'its question can go to the bot’s home')
  } finally {
    await worker.deactivate()
    box.dispose()
  }
})
