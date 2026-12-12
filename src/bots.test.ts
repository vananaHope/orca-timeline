import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  botHomeOf,
  botQuestion,
  chatMilestones,
  chatWorkers,
  mailOf,
  markMail,
  matchChats,
  parseBotList,
  parseChats,
  parseItems,
  parseItemShow,
  parseWork,
  pullUrl,
  readBotJson,
  type CliChat
} from './bots.ts'
import { parseEnvelope } from './orca-cli.ts'
import { chatSessions } from './sessions.ts'
import type { SessionInfo, Turn } from './protocol.ts'
import {
  BOT_ID,
  fakeBotCli,
  HOME_CHAT,
  link,
  sandbox,
  T0,
  WORK_CHAT,
  WORKER_DISPATCH,
  WORKER_SESSION,
  WORKER_TASK,
  workerPreamble,
  cliEnvelope,
  fakeSecrets,
  write,
  writeBotHome
} from './test-fixtures.ts'
import { OrcaReader } from './orca-cli.ts'
import { BotCenter, botsSignature, fitOverview, overviewAnswer, QUESTIONS_BUDGET_BYTES } from './rollup.ts'
import { ANSWER_BUDGET_BYTES, jsonBytes } from './budget.ts'
import { payloadDispatchId, preambleDispatchIds, TurnBuilder, workerPreambleOf } from './parsers/builder.ts'
import { cleanMessage, soloWorkerDone } from './clean.ts'
import type { BotsOverview } from './protocol.ts'

async function cli(args: string[], needsYou = false) {
  const fake = fakeBotCli({ workerWorkspace: 'export-button', needsYou })
  return parseEnvelope(await fake.runner(args))
}

test('bots: bot list keeps only this computer’s bots', async () => {
  const bots = parseBotList(await cli(['bot', 'list', '--json']))
  assert.deepEqual(
    bots.map((b) => [b.id, b.name, b.agent, b.chats]),
    [
      [BOT_ID, 'Helper Bot', 'claude', 2],
      ['00000000-0000-4000-8000-0000000000b2', 'Reviewer Bot', 'codex', 1]
    ]
  )
  assert.deepEqual(parseBotList(null), [])
  assert.deepEqual(parseBotList({ bots: [{ name: '' }, 'x', { name: 'Ok', host: 'ssh:a' }] }), [])
})

test('bots: chats are open ones, newest first, titled', async () => {
  const chats = parseChats(await cli(['bot', 'chats', `--bot=${BOT_ID}`, '--json']))
  assert.deepEqual(
    chats.map((c) => [c.id, c.title, c.home]),
    [
      [WORK_CHAT, 'Export work', false],
      [HOME_CHAT, 'Home', true]
    ]
  )
  assert.deepEqual(
    parseChats({
      chats: [
        { id: 'bad id with spaces', title: 'x' },
        { id: 'ok', home: true }
      ]
    }),
    [{ id: 'ok', title: 'Home Chat', home: true, lastActivityAt: 0, lastAsked: '', lastSaid: '', closed: false }]
  )
})

test('bots: items read their workers, pull requests and Needs you question; a paired server’s worker is left out', async () => {
  const items = parseItems(await cli(['bot', 'item', 'list', `--bot=${BOT_ID}`, '--json'], true))
  const [done, asking] = items
  assert.equal(done?.number, 7)
  assert.deepEqual(
    done?.dispatches.map((d) => [d.ref, d.state, d.report?.subject]),
    [[WORKER_DISPATCH, 'completed', 'Export button done']]
  )
  assert.deepEqual(done?.prUrls, ['https://github.com/example/app/pull/7'])
  assert.equal(asking?.status, 'needs_you')
  assert.deepEqual(asking?.question?.decisions, [
    {
      question: 'Merge without the review?',
      options: [
        { label: 'Merge now', description: null, recommended: false },
        { label: 'Wait for Monday', description: 'The reviewer is back then', recommended: true }
      ],
      multi: false
    }
  ])
  assert.equal(asking?.question?.context, 'The reviewer is away.', 'the decision question shows once, with its options')
  assert.equal(
    parseItemShow({ item: { number: 3, title: 'T', status: 'needs_you', question: { text: 'Go?' } } })?.question?.gist,
    'Go?'
  )
  assert.deepEqual(parseItems({ items: [{ number: -1 }, { number: 'x' }, null] }), [])
})

test('bots: a question’s text is masked before it reaches the panel', () => {
  const secret = ['ghp', 'A'.repeat(36)].join('_')
  const [item] = parseItems({
    items: [
      { number: 1, title: 't', status: 'needs_you', question: { text: `token=${secret}\nOk?`, gist: 'Ok?' }, links: [] }
    ]
  })
  assert.ok(!item?.question?.context.includes(secret), item?.question?.context)
})

test('bots: work list keeps local workers and their workspace names', async () => {
  const work = parseWork(await cli(['bot', 'work', 'list', `--bot=${BOT_ID}`, '--json']))
  assert.deepEqual(
    work.map((w) => [w.dispatchId, w.workspace, w.state, w.sourceChatId]),
    [
      [WORKER_DISPATCH, 'export-button', 'working', null],
      ['ctx_0000000000b3', 'other-chat-ws', 'completed', null]
    ]
  )
})

test('bots: only GitHub pull requests become links the panel may open', () => {
  assert.equal(pullUrl('example/app#7'), 'https://github.com/example/app/pull/7')
  assert.equal(pullUrl('pr:example/app#7'), 'https://github.com/example/app/pull/7')
  assert.equal(pullUrl('https://github.com/example/app/pull/7/files'), 'https://github.com/example/app/pull/7')
  assert.equal(pullUrl({ url: 'https://github.com/example/app/pull/9' }), 'https://github.com/example/app/pull/9')
  for (const bad of [
    'javascript:alert(1)',
    'https://evil.example/example/app/pull/7',
    'http://github.com/example/app/pull/7',
    'https://github.com.evil.example/a/b/pull/1',
    'example/app#x',
    '../../etc#1',
    null
  ]) {
    assert.equal(pullUrl(bad), null)
  }
})

test('bots: a bot home is ~/.orca/bots/<bot> or a folder with its own bot.json; links are refused', () => {
  const box = sandbox()
  try {
    const home = writeBotHome(box.env)
    assert.deepEqual(botHomeOf(home, box.env.platform), { root: home, id: BOT_ID, name: 'Helper Bot', agent: 'claude' })
    assert.equal(botHomeOf(join(home, 'memory'), box.env.platform)?.name, 'Helper Bot', 'inside the home is the home')
    const plain = join(box.root, 'plain')
    write(join(plain, 'README.md'), '# x')
    assert.equal(botHomeOf(plain, box.env.platform), null)
    const own = join(box.root, 'own-bot')
    write(join(own, 'bot.json'), JSON.stringify({ id: 'own-id', name: 'Own', agent: 'codex' }))
    assert.equal(botHomeOf(own, box.env.platform)?.agent, 'codex')
    const big = join(box.root, 'big')
    write(join(big, 'bot.json'), JSON.stringify({ name: 'x'.repeat(70 * 1024) }))
    assert.equal(readBotJson(big, box.env.platform), null)
    const linked = join(box.root, 'linked')
    write(join(linked, 'keep'), '')
    if (link(join(own, 'bot.json'), join(linked, 'bot.json'), 'file')) {
      assert.equal(readBotJson(linked, box.env.platform), null, 'a bot.json reached through a link is not read')
    }
    assert.equal(botHomeOf(null), null)
  } finally {
    box.dispose()
  }
})

const session = (key: string, updatedAt: number, terminalId: string | null = null): SessionInfo => ({
  key,
  agent: 'claude',
  sessionId: key.split(':')[1]!,
  title: key,
  createdAt: null,
  updatedAt,
  running: terminalId !== null,
  state: null,
  terminalId,
  hasTranscript: true
})

const chat = (id: string, lastActivityAt: number, lastAsked = '', lastSaid = ''): CliChat => ({
  id,
  title: `chat ${id}`,
  home: false,
  lastActivityAt,
  lastAsked,
  lastSaid,
  closed: false
})

test('bots: a chat is matched by its terminal, then by its last words, then by time; each session once', () => {
  const sessions = [
    session('claude:a', T0),
    session('claude:b', T0 + 60_000, 'orca_session_id:CHAT-1'),
    session('claude:c', T0 + 10 * 60_000)
  ]
  const tails: Record<string, { lastUser: string; lastAssistant: string; updatedAt: number }> = {
    'claude:a': { lastUser: 'Fix the login page please', lastAssistant: 'Done.', updatedAt: T0 },
    'claude:b': { lastUser: 'x', lastAssistant: 'y', updatedAt: T0 + 60_000 },
    'claude:c': { lastUser: 'z', lastAssistant: 'w', updatedAt: T0 + 10 * 60_000 }
  }
  const matched = matchChats(
    [
      chat('chat-1', T0),
      chat('chat-2', T0 + 99 * 60_000, '<system-reminder>r</system-reminder>Fix the login page please'),
      chat('chat-3', T0 + 10 * 60_000 + 30_000),
      chat('chat-4', T0 + 10 * 60_000 + 40_000)
    ],
    sessions,
    (key) => tails[key] ?? null
  )
  assert.deepEqual(Object.fromEntries(matched), { 'chat-1': 'claude:b', 'chat-2': 'claude:a', 'chat-3': 'claude:c' })
})

test('bots: a bot home lists its chats first, titled as chats; a chat without a transcript still shows', () => {
  const sessions = [session('claude:a', T0), session('claude:z', T0 - 60_000)]
  const chats = [chat('chat-1', T0 + 5000), chat('chat-2', T0 - 1000)]
  const listed = chatSessions(sessions, chats, new Map([['chat-1', 'claude:a']]), 'claude')
  assert.deepEqual(
    listed.map((s) => [s.key, s.title, s.chat?.id ?? null, s.hasTranscript]),
    [
      ['claude:a', 'chat chat-1', 'chat-1', true],
      ['claude:chat-chat-2', 'chat chat-2', 'chat-2', false],
      ['claude:z', 'claude:z', null, true]
    ]
  )
})

test('bots: agent mail in a chat becomes a mail row; words the person typed stay a prompt', () => {
  assert.deepEqual(mailOf('✉ worker_done · 11111111: Export button done\nAdded it.'), {
    kind: 'worker_done',
    from: '11111111',
    subject: 'Export button done'
  })
  assert.deepEqual(mailOf('✉ handoff · bot:Reviewer Bot: PR #7 merged'), {
    kind: 'handoff',
    from: 'bot:Reviewer Bot',
    subject: 'PR #7 merged'
  })
  assert.equal(mailOf('Please ✉ me later'), null)
  const turns: Turn[] = [
    { id: 'u', role: 'user', agent: 'claude', at: 1, text: '✉ question · abc: Pick one?', tools: [] },
    { id: 'a', role: 'assistant', agent: 'claude', at: 2, text: '✉ status · x: y', tools: [] }
  ]
  const marked = markMail(turns)
  assert.equal(marked[0]?.mail?.kind, 'question')
  assert.equal(marked[1]?.mail, undefined, 'only received mail, never the bot’s own words')
})

test('bots: a chat’s milestones: each worker started and settled, its pull request, items done and asking', async () => {
  const items = parseItems(await cli(['bot', 'item', 'list', `--bot=${BOT_ID}`, `--chat=${WORK_CHAT}`], true))
  const milestones = chatMilestones(items, (d) =>
    d.ref === WORKER_DISPATCH ? { id: 'wl-worker', name: 'export-button', branch: 'feat/export', live: true } : null
  )
  assert.deepEqual(
    milestones.map((m) => [m.kind, m.label]),
    [
      ['start', '⚙ Claude 작업 시작 · #7'],
      ['done', '✓ Claude 완료 · #7 · Export button done'],
      ['pr', '⎇ PR example/app#7 · #7'],
      ['item', '✓ #7 완료 · Export button'],
      ['ask', '? #8 질문 · The reviewer is away.']
    ]
  )
  assert.equal(milestones[1]?.workspace?.live, true)
  assert.equal(milestones[1]?.detail, 'Build the export button\n\nAdded the button.\nThe test passes.')
  const failed = chatMilestones(
    parseItems({
      items: [
        {
          number: 2,
          title: 'x',
          status: 'in_progress',
          links: [{ kind: 'dispatch', ref: 'ctx_1', state: 'failed', agent: 'codex', startedAt: 1, settledAt: 2 }]
        }
      ]
    }),
    () => null
  )
  assert.deepEqual(
    failed.map((m) => [m.kind, m.label]),
    [
      ['start', '⚙ Codex 작업 시작 · #2'],
      ['failed', '✗ Codex failed · #2']
    ]
  )
})

test('bots: a Needs you question carries its decisions and where to answer it', async () => {
  const items = parseItems(await cli(['bot', 'item', 'list', `--bot=${BOT_ID}`], true))
  const q = botQuestion('Helper Bot', items[1]!, { workspaceId: 'wl-bot', terminalId: null })
  assert.equal(q?.id, 'Helper Bot#8')
  assert.equal(q?.decisions[0]?.options[1]?.recommended, true)
  assert.equal(q?.workspaceId, 'wl-bot')
  assert.equal(botQuestion('Helper Bot', items[0]!, { workspaceId: null, terminalId: null }), null)
})

test('bots: a chat’s workers are matched by chat and dispatch ids, never by a title two chats share', async () => {
  const items = parseItems(await cli(['bot', 'item', 'list', `--bot=${BOT_ID}`, `--chat=${WORK_CHAT}`]))
  const work = parseWork(await cli(['bot', 'work', 'list', `--bot=${BOT_ID}`]))
  // work-3 was asked for by a chat with the same title: it is not this chat's.
  assert.deepEqual(
    chatWorkers({ id: WORK_CHAT }, items, work).map((w) => w.id),
    ['work-1']
  )
  assert.deepEqual(chatWorkers({ id: HOME_CHAT }, [], work), [])
  // Items of another chat (same title) never lend their dispatches.
  assert.deepEqual(chatWorkers({ id: HOME_CHAT }, items, work), [])
  // Work the CLI ties to a chat by its id joins that chat.
  const tied = parseWork({
    items: [{ id: 'w9', title: 't', state: 'working', source: { source: 'chat', title: 'x', chatId: HOME_CHAT } }]
  })
  assert.deepEqual(
    chatWorkers({ id: HOME_CHAT }, [], tied).map((w) => w.id),
    ['w9']
  )
})

test('bots: every field shown of a bot, chat, item, question, worker or report is masked before it is cut', () => {
  const token = fakeSecrets.githubToken('Q')
  const key = fakeSecrets.anthropic
  const long = 'x'.repeat(400)
  const items = parseItems({
    items: [
      {
        number: 4,
        title: `Rotate ${token}`,
        status: 'needs_you',
        chat: { id: WORK_CHAT, title: `Chat ${key}` },
        question: {
          eventId: 'e4',
          text: `Use ${key}?`,
          gist: `Use the key ${key} again?`,
          decisions: [
            {
              question: `Paste ${token} into the vault?`,
              replies: [{ label: `Yes, ${token}`, detail: `${long} ${key}`, recommended: true }]
            }
          ]
        },
        links: [
          {
            kind: 'dispatch',
            ref: WORKER_DISPATCH,
            title: `Worker ${token}`,
            state: 'completed',
            startedAt: T0,
            settledAt: T0 + 1,
            report: { subject: `Done with ${key}`, body: `body ${token}` }
          }
        ]
      }
    ]
  })
  const work = parseWork({ items: [{ id: 'w', title: `Work ${token}`, state: 'working', workspace: 'ws' }] })
  const chats = parseChats({ chats: [{ id: 'c1', title: `Title ${key}` }] })
  const milestones = chatMilestones(items, () => null)
  const shown = JSON.stringify({ items, work, chats, milestones })
  for (const secret of [token, key]) assert.ok(!shown.includes(secret), `${secret.slice(0, 6)}… is masked everywhere`)
  // A secret near the cut is masked whole, never left half visible after the cut.
  const cut = parseItems({ items: [{ number: 5, title: `${'y'.repeat(290)} ${token}`, status: 'planned' }] })
  assert.ok(!cut[0]!.title.includes(token.slice(0, 8)), cut[0]!.title)
})

test('bots: a worker preamble hands a session its dispatch; agent mail names the dispatch it reports on', () => {
  assert.deepEqual(preambleDispatchIds(workerPreamble('Do it.', WORKER_DISPATCH)), [WORKER_DISPATCH])
  // Injected blocks ahead of the preamble do not hide it.
  assert.deepEqual(
    preambleDispatchIds(`<system-reminder>x</system-reminder>\n${workerPreamble('Do it.', WORKER_DISPATCH)}`),
    [WORKER_DISPATCH]
  )
  assert.deepEqual(preambleDispatchIds('no dispatch here, ctx_mentioned only'), [])
  assert.equal(
    payloadDispatchId(`Subject: done\n[Payload: {"taskId":"task_1","dispatchId":"${WORKER_DISPATCH}"}]`),
    WORKER_DISPATCH
  )
  assert.equal(payloadDispatchId(`"dispatchId":"${WORKER_DISPATCH}" without a payload`), null)
  assert.equal(payloadDispatchId('[Payload: {"dispatchId":"not-a-dispatch"}]'), null)
})

test('bots: words that only mention a dispatch never make one; only Orca’s own preamble does', () => {
  const ordinary = [
    // A person quoting the command in a plain prompt.
    `Please rerun: orca orchestration send --task-id ${WORKER_TASK} --dispatch-id ${WORKER_DISPATCH} --outcome x`,
    // The flag and id in running text.
    `the flag --dispatch-id ${WORKER_DISPATCH} looks wrong`,
    // The preamble quoted inside a prompt, not opening it.
    `Look at what the worker got:\n${workerPreamble('Do it.', WORKER_DISPATCH)}`,
    // The opening line, but no task line of its own.
    `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\norca orchestration send --task-id ${WORKER_TASK} --dispatch-id ${WORKER_DISPATCH}`,
    // A command naming another task than the preamble's.
    workerPreamble('Do it.', WORKER_DISPATCH).replace(
      `--task-id ${WORKER_TASK} --dispatch`,
      '--task-id task_0000000000ff --dispatch'
    )
  ]
  for (const text of ordinary) {
    const found = preambleDispatchIds(text)
    assert.ok(
      found.length === 0 || (text.includes('task_0000000000ff') && found.length === 1),
      `${text.slice(0, 60)} → ${found.join(',')}`
    )
  }
  assert.deepEqual(preambleDispatchIds(ordinary[0]!), [])
  assert.deepEqual(preambleDispatchIds(ordinary[1]!), [])
  assert.deepEqual(preambleDispatchIds(ordinary[2]!), [])
  assert.deepEqual(preambleDispatchIds(ordinary[3]!), [])
  // Only the worker_done line still names the preamble's own task: the escalation line was changed.
  assert.deepEqual(preambleDispatchIds(ordinary[4]!), [WORKER_DISPATCH])

  // Through the builder: an ordinary prompt adds no dispatch; the preamble does.
  const b = new TurnBuilder('claude')
  b.user(ordinary[0]!, T0)
  b.user(ordinary[2]!, T0 + 1000)
  assert.deepEqual(b.dispatches, [])
  b.user(workerPreamble('Do it.', WORKER_DISPATCH), T0 + 2000)
  assert.deepEqual(b.dispatches, [{ id: WORKER_DISPATCH, at: T0 + 2000, terminal: WORKER_SESSION }])
})

test('bots: only the preamble’s header hands a dispatch, never what its task quotes', () => {
  const other = 'ctx_0000000000ee'
  // The task quotes the same task's command with another dispatch, in a line, a code block and a quote.
  const quoting = workerPreamble(
    [
      'Run this when done:',
      `orca orchestration send --type worker_done --task-id ${WORKER_TASK} --dispatch-id ${other} --outcome succeeded`,
      '```sh',
      `  orca orchestration send --type escalation --task-id ${WORKER_TASK} --dispatch-id ${other}`,
      '```',
      `> orca orchestration send --task-id ${WORKER_TASK} --dispatch-id ${other}`
    ].join('\n'),
    WORKER_DISPATCH
  )
  assert.deepEqual(preambleDispatchIds(quoting), [WORKER_DISPATCH])
  assert.deepEqual(workerPreambleOf(quoting), {
    dispatchId: WORKER_DISPATCH,
    taskId: WORKER_TASK,
    session: WORKER_SESSION
  })
  // A whole preamble quoted inside the task hands nothing more either.
  const nested = workerPreamble(`Look:\n${workerPreamble('Inner.', other)}`, WORKER_DISPATCH)
  assert.deepEqual(preambleDispatchIds(nested), [WORKER_DISPATCH])
  // A header naming two dispatches, or no `=== TASK ===` line, is no preamble.
  const twoHeader = workerPreamble('Do it.', WORKER_DISPATCH).replace(
    /(--type escalation .*--dispatch-id )ctx_\w+/,
    `$1${other}`
  )
  assert.deepEqual(preambleDispatchIds(twoHeader), [])
  assert.deepEqual(preambleDispatchIds(workerPreamble('Do it.', WORKER_DISPATCH).replace('=== TASK ===', '')), [])

  const b = new TurnBuilder('claude')
  b.user(quoting, T0)
  assert.deepEqual(
    b.dispatches.map((d) => d.id),
    [WORKER_DISPATCH]
  )
})

test('bots: only a worker_done mail alone in its prompt carries its dispatch', () => {
  const header = (from: string, kind: string) => `──── From: ${from} (${kind}) ────`
  const payload = `[Payload: {"dispatchId":"${WORKER_DISPATCH}","taskId":"${WORKER_TASK}","outcome":"succeeded"}]`
  const one = [
    header('orca_session_id:11111111-2222-4333-8444-555555555555', 'worker_done'),
    'Subject: Done',
    'Built it.',
    payload
  ].join('\n')
  assert.deepEqual(soloWorkerDone(one), { dispatchId: WORKER_DISPATCH, taskId: WORKER_TASK })
  assert.deepEqual(soloWorkerDone(`<system-reminder>x</system-reminder>\n${one}`), {
    dispatchId: WORKER_DISPATCH,
    taskId: WORKER_TASK
  })
  // Several mails in one prompt, the person's words first, or another kind of mail: none.
  const two = `${one}\n${header('bot:Reviewer Bot', 'handoff')}\nSubject: Merged\nMerged it.`
  assert.equal(soloWorkerDone(two), null)
  assert.equal(soloWorkerDone(`Before you read this:\n${one}`), null)
  assert.equal(soloWorkerDone(one.replace('(worker_done)', '(status)')), null)

  const b = new TurnBuilder('claude')
  b.user(two, T0)
  b.user(one, T0 + 1000)
  assert.equal(b.turns[0]!.dispatchId, undefined, 'a bundle names no dispatch')
  assert.equal(b.turns[1]!.dispatchId, WORKER_DISPATCH)
  assert.equal(b.turns[1]!.taskId, WORKER_TASK)
})

test('bots: Needs you questions are read page after page, so an old one is never hidden behind newer items', async () => {
  const calls: string[][] = []
  const old = { number: 2, title: 'Old', status: 'needs_you', question: { eventId: 'e2', gist: 'Still waiting?' } }
  const runner = async (args: readonly string[]) => {
    calls.push([...args])
    const cursor = args.find((a) => a.startsWith('--cursor='))
    if (cursor === '--cursor=1797000000000:40') return cliEnvelope({ items: [old] })
    const fresh = Array.from({ length: 3 }, (_, i) => ({ number: 40 + i, title: `New ${i}`, status: 'needs_you' }))
    return cliEnvelope({ items: fresh, nextCursor: '1797000000000:40' })
  }
  const center = new BotCenter({
    cli: new OrcaReader(runner, () => T0),
    now: () => T0,
    platform: process.platform,
    rows: async () => [],
    agentsIn: async () => []
  })
  const asking = await center.needsYou({ id: BOT_ID, name: 'Helper Bot' })
  assert.deepEqual(
    asking.map((i) => i.number),
    [40, 41, 42, 2]
  )
  assert.ok(
    calls.every((a) => a.includes('--status=needs_you') && a.includes('--limit=100')),
    calls.map((a) => a.join(' ')).join('\n')
  )
  assert.equal(calls.length, 2, 'the second page has no cursor: reading stops')
})

test('bots: a question replaced by another with the same count still changes what the panel is told', () => {
  const overview = (eventId: string, since: number): BotsOverview => ({
    available: true,
    notice: null,
    bots: [],
    workers: [],
    questionsTotal: 1,
    questionsTruncated: false,
    questionsMore: false,
    at: 0,
    questions: [
      {
        id: 'Helper Bot#8',
        bot: 'Helper Bot',
        item: 8,
        title: 't',
        context: '',
        decisions: [],
        chatTitle: null,
        since,
        eventId,
        workspaceId: null,
        terminalId: null
      }
    ]
  })
  const first = botsSignature(overview('e1', T0))
  assert.notEqual(first, botsSignature(overview('e2', T0)), 'a new question event')
  assert.notEqual(first, botsSignature(overview('e1', T0 + 1)), 'the item changed')
  assert.equal(first, botsSignature(overview('e1', T0)))
  assert.equal(botsSignature(null), null)
})

test('bots: an overview of many questions is fitted compact and oldest first, its total and cut kept', () => {
  const question = (i: number) => ({
    id: `Helper Bot#${i}`,
    bot: 'Helper Bot',
    item: i,
    title: `T${i} ${'t'.repeat(800)}`,
    context: 'c'.repeat(4000),
    decisions: Array.from({ length: 9 }, (_, d) => ({
      question: `Q${d}`,
      multi: false,
      options: Array.from({ length: 12 }, (_, o) => ({
        label: `O${o}`,
        description: 'd'.repeat(1000),
        recommended: false
      }))
    })),
    chatTitle: null,
    since: T0 + i,
    eventId: `e${i}`,
    workspaceId: null,
    terminalId: null
  })
  const overview: BotsOverview = {
    available: true,
    notice: null,
    bots: [],
    questions: Array.from({ length: 100 }, (_, i) => question(i)),
    questionsTotal: 100,
    questionsTruncated: false,
    questionsMore: false,
    workers: [],
    at: T0
  }
  const fitted = fitOverview(overview)
  assert.ok(jsonBytes(fitted.questions) <= QUESTIONS_BUDGET_BYTES)
  assert.equal(fitted.questionsTotal, 100)
  assert.ok(fitted.questions.length < 100)
  assert.equal(fitted.questionsTruncated, true, 'the cut is said')
  assert.deepEqual(
    fitted.questions.map((q) => q.item),
    Array.from({ length: fitted.questions.length }, (_, i) => i),
    'the oldest come first'
  )
  const q0 = fitted.questions[0]!
  assert.ok(q0.context.length <= 1500 && q0.title.length <= 300)
  assert.ok(q0.decisions.length <= 6 && q0.decisions.every((d) => d.options.length <= 8))
  // A few questions fit whole: nothing is cut, nothing is said.
  const few = fitOverview({ ...overview, questions: overview.questions.slice(0, 3), questionsTotal: 3 })
  assert.equal(few.questions.length, 3)
  assert.equal(few.questionsTruncated, false)
})

test('bots: words written after a mail’s payload are kept, and such a prompt is never a mail alone', () => {
  const payload = `[Payload: {"dispatchId":"${WORKER_DISPATCH}","taskId":"${WORKER_TASK}","outcome":"succeeded"}]`
  const mail = [
    '──── From: orca_session_id:11111111-2222-4333-8444-555555555555 (worker_done) ────',
    'Subject: Done',
    'Built it.',
    payload
  ].join('\n')
  const added = `${mail}\nAlso, please check the dark theme before merging.`
  // The payload goes; the sentence after it stays, whole, below the mail line.
  const cleaned = cleanMessage(added)
  assert.ok(!cleaned.includes('[Payload'), cleaned)
  assert.match(
    cleaned,
    /^✉ worker_done · 11111111: Done\nBuilt it\.\nAlso, please check the dark theme before merging\.$/
  )
  assert.equal(soloWorkerDone(added), null, 'not the mail alone')
  // Orca's own trailing notice and a closing separator are not words.
  assert.deepEqual(
    soloWorkerDone(`${mail}\n[To give this worker another task, reply with orca orchestration send …]\n────────`),
    {
      dispatchId: WORKER_DISPATCH,
      taskId: WORKER_TASK
    }
  )
  const b = new TurnBuilder('claude')
  b.user(added, T0)
  b.user(mail, T0 + 1000)
  assert.equal(b.turns[0]!.dispatchId, undefined, 'a mail with words after it names no dispatch, so it is never hidden')
  assert.match(b.turns[0]!.text, /dark theme/)
  assert.equal(b.turns[1]!.dispatchId, WORKER_DISPATCH)
})

test('bots: the last budget cut of a large overview says the questions were cut', () => {
  const question = (i: number) => ({
    id: `Bot ${i % 10}#${i}`,
    bot: `Bot ${i % 10}`,
    item: i,
    title: `Question ${i}`,
    context: 'c'.repeat(600),
    decisions: [
      {
        question: `Q${i}`,
        multi: false,
        options: Array.from({ length: 4 }, (_, o) => ({
          label: `O${o}`,
          description: 'd'.repeat(120),
          recommended: false
        }))
      }
    ],
    chatTitle: 'Chat',
    since: T0 + i,
    eventId: `e${i}`,
    workspaceId: null,
    terminalId: null
  })
  const overview: BotsOverview = {
    available: true,
    notice: null,
    bots: Array.from({ length: 10 }, (_, i) => ({
      name: `Bot ${i}`,
      agent: 'claude',
      paused: false,
      openItems: 30,
      needsYou: 30,
      working: 20,
      workspaceId: null
    })),
    questions: Array.from({ length: 300 }, (_, i) => question(i)),
    questionsTotal: 300,
    questionsTruncated: false,
    questionsMore: false,
    workers: Array.from({ length: 200 }, (_, i) => ({
      id: `ctx_${String(i).padStart(12, '0')}`,
      bot: `Bot ${i % 10}`,
      title: `Worker ${i} ${'w'.repeat(600)}`,
      agent: 'claude',
      state: 'working',
      workspaceName: `ws-${i}`,
      workspaceId: null,
      branch: `feat/${'b'.repeat(200)}`,
      live: false,
      prUrl: null,
      startedAt: T0
    })),
    at: T0
  }
  const sent = overviewAnswer(overview)
  assert.ok(jsonBytes(sent) <= ANSWER_BUDGET_BYTES)
  assert.ok(sent.questions.length < 300)
  assert.equal(sent.questionsTotal, 300)
  assert.equal(sent.questionsTruncated, true)
  // A small budget that only the last cut enforces: the flag follows that cut too.
  const tight = overviewAnswer(
    { ...overview, questions: overview.questions.slice(0, 40), questionsTotal: 40 },
    64 * 1024
  )
  assert.ok(tight.questions.length < 40, String(tight.questions.length))
  assert.equal(tight.questionsTruncated, true)
  // Everything fits: nothing is said.
  const small = overviewAnswer({
    ...overview,
    questions: overview.questions.slice(0, 3),
    questionsTotal: 3,
    workers: []
  })
  assert.equal(small.questions.length, 3)
  assert.equal(small.questionsTruncated, false)
})

test('bots: a worker replaced by another, or changing what the Bots & Workers tab shows, changes the signature', () => {
  const worker = (id: string, state = 'working', workspaceId: string | null = 'wl-a') => ({
    id,
    bot: 'Helper Bot',
    title: `Worker ${id}`,
    agent: 'claude',
    state,
    workspaceName: workspaceId,
    workspaceId,
    branch: 'feat/x',
    live: true,
    prUrl: null,
    startedAt: T0
  })
  const overview = (workers: ReturnType<typeof worker>[]): BotsOverview => ({
    available: true,
    notice: null,
    bots: [],
    questions: [],
    questionsTotal: 0,
    questionsTruncated: false,
    questionsMore: false,
    workers,
    at: T0
  })
  const one = botsSignature(overview([worker('ctx_0000000000a1')]))
  assert.equal(one, botsSignature(overview([worker('ctx_0000000000a1')])), 'the same workers, the same signature')
  // One running worker replaced by another: the count stays 1.
  assert.notEqual(one, botsSignature(overview([worker('ctx_0000000000a2')])))
  // The same worker, another state (still counted as running) or another workspace.
  assert.notEqual(one, botsSignature(overview([worker('ctx_0000000000a1', 'running')])))
  assert.notEqual(one, botsSignature(overview([worker('ctx_0000000000a1', 'working', 'wl-b')])))
  // A settled worker that is not counted as running, changing state, is a change too.
  assert.notEqual(
    botsSignature(overview([worker('ctx_0000000000a1'), worker('ctx_0000000000a3', 'completed')])),
    botsSignature(overview([worker('ctx_0000000000a1'), worker('ctx_0000000000a3', 'failed')]))
  )
})
