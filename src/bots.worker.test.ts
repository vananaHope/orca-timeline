// Bot mode end to end over Orca's mock host: a bot home's chats, their milestones, the workers'
// deliverables rolled up, the questions, and the read-only `orca` CLI (a fake, synthetic answers).
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { ANSWER_BUDGET_BYTES, jsonBytes } from './budget.ts'
import type { GitRunner } from './git.ts'
import {
  botChatEntries,
  fakeBotCli,
  HOME_CHAT,
  iso,
  link,
  png,
  sandbox,
  T0,
  WORK_CHAT,
  WORKER_DISPATCH,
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

/** A worker's transcript in its own workspace: it writes a file and saves a screenshot. */
function workerEntries(cwd: string, sessionId: string): unknown[] {
  const base = { cwd, sessionId, isSidechain: false, userType: 'external' }
  return [
    { ...base, type: 'user', timestamp: iso(3), message: { role: 'user', content: 'Build the export button.' } },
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

function setup(options: { needsYou?: boolean; fail?: boolean } = {}) {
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
  const cli = fakeBotCli({ workerWorkspace: 'export-button', ...options })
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
    { id: 'wl-bot', kind: 'folder', name: 'helper', project: null, path: botHome, branch: null, hostId: 'local' },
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
  const worker = createWorker({ env: box.env, now: () => NOW, git, orca: cli.runner, runner: async () => '{}' })
  const host = mockHost({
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
    const single = await worker.request('compare.open', { before: shot.id })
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
      [[WORKER_DISPATCH, true, 'wl-worker']],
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
