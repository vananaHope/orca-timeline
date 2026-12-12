import { assert, test } from 'orca/testing'
import type { ParsedTranscript } from './parsers/builder.ts'
import type { Turn } from './protocol.ts'
import { buildExcerpt, isSecretParamName, isSensitiveUrl, redact } from './redact.ts'
import { jsonBytes } from './budget.ts'
import {
  evasiveSecretUrls,
  fakeSecrets as fake,
  secretUrlParams,
  sensitiveUrls,
  unsplit,
  urlsWithSecrets
} from './test-fixtures.ts'
import {
  buildCard,
  buildPrompt,
  CARD_BUDGET_BYTES,
  MAX_CARD_LINKS,
  MAX_CARD_URL_CHARS,
  newPromptsSince,
  parseSummaryOutput,
  readSummarySettings,
  shouldSummarize,
  SummaryEngine,
  type CachedSummary,
  type PromptCursor
} from './summary.ts'

const SETTINGS = { enabled: true, language: 'ko' as const, everyPrompts: 3 }

test('redact: API keys, tokens, cloud keys, .env secrets, private keys and URL credentials', () => {
  const text = unsplit(
    [
      `anthropic ${fake.anthropic}`,
      `openai ${fake.openai}`,
      `gh ${fake.githubToken()} and ${fake.githubPat}`,
      `aws ${fake.awsKeyId}`,
      `aws_sec~ret_acces~s_key = ${fake.awsSecret}`,
      `Author~ization: Bea~rer ${fake.jwt}`,
      'DATABASE_PASS~WORD=hunter2hunter2',
      `export STRIPE_SEC~RET_KEY="${fake.stripe}"`,
      `git clone https://alice~:${fake.urlPassword}~@example.com/repo.git`,
      fake.privateKey,
      'harmless text stays'
    ].join('\n')
  )
  const out = redact(text)
  for (const secret of [
    fake.anthropic.slice(0, 12),
    fake.openai.slice(0, 12),
    fake.githubToken().slice(0, 8),
    fake.githubPat.slice(0, 15),
    fake.awsKeyId,
    fake.awsSecret.slice(0, 16),
    fake.jwt.slice(0, 20),
    'hunter2',
    fake.stripe.slice(0, 14),
    fake.urlPassword,
    fake.privateKey.split('\n')[1]!
  ]) {
    assert.ok(!out.includes(secret), `${secret} must be masked:\n${out}`)
  }
  assert.ok(out.includes(unsplit('DATABASE_PASS~WORD=[REDACTED]')))
  assert.ok(out.includes('harmless text stays'))
})

test('redact: every secret key, alone or in a longer name, quoted or not, whatever the value length', () => {
  const cases: [string, string][] = [
    ['pass~word=pw1', 'pass~word=[REDACTED]'],
    ['pass~word: x', 'pass~word: [REDACTED]'],
    ['pas~swd=hunter', 'pas~swd=[REDACTED]'],
    ['p~wd=abc;next=1', 'p~wd=[REDACTED]'],
    ['PASS~WORD=abc,def', 'PASS~WORD=[REDACTED]'],
    ['export DB_PASS~WORD=a,b;c&d"e', 'export DB_PASS~WORD=[REDACTED]'],
    ['pass~word: hunter2,more rest', 'pass~word: [REDACTED] rest'],
    ['"pass~word": "correct horse battery staple"', '"pass~word": "[REDACTED]"'],
    ["{'sec~ret': 'abc def'}", "{'sec~ret': '[REDACTED]'}"],
    ["DB_PASS~WORD='p@ss w0rd'", "DB_PASS~WORD='[REDACTED]'"],
    ['dbPass~word = abc', 'dbPass~word = [REDACTED]'],
    ['to~ken: t0k', 'to~ken: [REDACTED]'],
    ['export API~_KEY=xyz', 'export API~_KEY=[REDACTED]'],
    ['"acces~s_key": "AKIDEXAMPLE"', '"acces~s_key": "[REDACTED]"'],
    ['crede~ntial=c', 'crede~ntial=[REDACTED]'],
    ['sessi~on_id=s', 'sessi~on_id=[REDACTED]'],
    ['Coo~kie: sid=1; theme=dark', 'Coo~kie: [REDACTED]'],
    ['curl -H "Author~ization: Ba~sic YWJj" https://x.dev', 'curl -H "Author~ization: [REDACTED]" https://x.dev'],
    ['my~sql --pass~word s3c~r3t', 'my~sql --pass~word [REDACTED]'],
    ['https://x.dev/cb?to~ken=abc,def&ok=1 next', 'https://x.dev/cb?to~ken=[REDACTED]&ok=1 next'],
    ['client_sec~ret: "a quoted value cut before its end', 'client_sec~ret: "[REDACTED]'],
    ['PASS~WORD=[sec~ret]', 'PASS~WORD=[REDACTED]'],
    ['TO~KEN={raw} next', 'TO~KEN=[REDACTED] next'],
    ['api~_key=[a,b]{c}', 'api~_key=[REDACTED]'],
    ['pin_to~ken=[1234abc]', 'pin_to~ken=[REDACTED]'],
    ['"to~kens": ["abc", "def"] ok', '"to~kens": [REDACTED] ok'],
    ["sec~ret: [ 'a' ,'b' ]", 'sec~ret: [REDACTED]'],
    // An object keeps its key names; the secret keys inside are masked one by one.
    ['{"crede~ntials": {"user": "u", "pass~word": "p"}}', '{"crede~ntials": {"user": "u", "pass~word": "[REDACTED]"}}'],
    ['"auth_to~ken": [{"value": "v", "to~ken": "t"}]', '"auth_to~ken": [{"value": "v", "to~ken": "[REDACTED]"}]'],
    ['pass~word=[REDACTED]', 'pass~word=[REDACTED]']
  ]
  for (const [input, expected] of cases) assert.equal(redact(unsplit(input)), unsplit(expected), input)
  for (const plain of ['the to~ken count is 5', 'author: Kim', 'pass~word reset flow', 'to~kens: [1, 2]']) {
    assert.equal(redact(unsplit(plain)), unsplit(plain), 'ordinary text stays')
  }
})

function turn(i: number, role: Turn['role'], text: string, tools: string[] = []): Turn {
  return { id: `t${i}`, role, agent: 'claude', at: i * 1000, text, tools }
}

test('excerpt: first prompt plus the newest turns, long text cut, tools by name, secrets masked', () => {
  const turns = Array.from({ length: 30 }, (_, i) =>
    turn(
      i,
      i % 2 ? 'assistant' : 'user',
      i === 29 ? `token ${fake.githubToken('x')} ${'y'.repeat(2000)}` : `turn ${i}`,
      i % 2 ? ['Bash'] : []
    )
  )
  const excerpt = buildExcerpt({ title: 'T', firstPrompt: 'the very first prompt', turns }, { recentTurns: 5 })
  assert.ok(excerpt.includes('the very first prompt'))
  assert.ok(!excerpt.includes('turn 3 '), 'old turns are left out')
  assert.ok(excerpt.includes('turn 28'))
  assert.ok(excerpt.includes('[tools: Bash]'))
  assert.ok(!excerpt.includes(fake.githubToken('x').slice(0, 8)))
  assert.ok(excerpt.length < 4000)
})

test('excerpt: secrets are masked before long text is cut, so a cut never leaves part of one', () => {
  // The token starts just before the 800-character cut of a user turn: cut first, its first
  // characters would be too short for the token pattern and would leak.
  const text = `${'x'.repeat(785)} ${fake.githubToken('Q')}`
  const first = unsplit(`${'y'.repeat(1480)} pass~word: "${'Z'.repeat(60)}"`)
  const excerpt = buildExcerpt({ title: 'T', firstPrompt: first, turns: [turn(1, 'user', text)] })
  assert.ok(!excerpt.includes(fake.githubToken('Q').slice(0, 5)), excerpt.slice(-200))
  assert.ok(!excerpt.includes('ZZZ'), 'a quoted value cut by the first-prompt limit is masked')
})

test('redact: signature and token values in URL queries and fragments are masked, the rest of the URL kept', () => {
  const masked = redact(urlsWithSecrets())
  for (const p of secretUrlParams) {
    assert.ok(!masked.includes(p.value), `${p.name}'s value is masked`)
    assert.ok(masked.includes(`${p.name}=[REDACTED]`), `${p.name} keeps its name`)
  }
  assert.ok(masked.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256&'), 'a harmless parameter stays')
  assert.ok(masked.includes('&w=640 now.') && masked.includes('&state=ok'), 'what follows a masked value stays')
  for (const plain of [
    'https://x.dev/search?q=token+rotation&page=2&author=kim',
    'https://x.dev/a?keyword=k&sort=asc'
  ]) {
    assert.equal(redact(plain), plain, 'parameters that carry no secret stay')
  }
})

test('excerpt: the Haiku excerpt never carries a URL signature or token value', () => {
  const turns = urlsWithSecrets()
    .split('\n')
    .map((line, i) => turn(i, i % 2 ? 'assistant' : 'user', line))
  const excerpt = buildExcerpt(
    { title: 'T', firstPrompt: urlsWithSecrets().split('\n')[0], turns },
    { recentTurns: 30 }
  )
  for (const p of secretUrlParams) assert.ok(!excerpt.includes(p.value), `${p.name}'s value stays out of the excerpt`)
  assert.ok(excerpt.includes('[REDACTED]'))
})

test('redact: an encoded name, session, an array name and a signed URL in a redirect are masked and never listed', () => {
  const { urls, values } = evasiveSecretUrls()
  const masked = redact(urls.map((u) => `see ${u} now`).join('\n'))
  values.forEach((value, i) => assert.ok(!masked.includes(value), `case ${i}: the value is masked`))
  assert.ok(masked.includes('&w=1 now') && masked.includes('&page=2') && masked.includes('&n=1'), 'the rest stays')
  for (const url of urls) assert.equal(isSensitiveUrl(url), true, url)
  const excerpt = buildExcerpt({
    title: 'T',
    firstPrompt: urls.join(' '),
    turns: urls.map((u, i) => turn(i, 'assistant', u))
  })
  for (const value of values) assert.ok(!excerpt.includes(value), 'the Haiku excerpt never carries it')
  // One rule for names, as a server reads them.
  for (const name of ['%73ig', '%2573ig', 'session', 'token[]', 'auth[token]', 'X-Amz-Credential', 'access_token']) {
    assert.equal(isSecretParamName(name), true, name)
  }
  for (const name of ['q', 'page', 'author', 'keyword', 'redirect', 'w[]'])
    assert.equal(isSecretParamName(name), false, name)
  // A redirect to a plain page is a plain link.
  const plain = 'https://example.com/login?next=https://example.com/page&w=1'
  assert.equal(redact(plain), plain)
  assert.equal(isSensitiveUrl(plain), false)
})

const count = (promptCount: number): PromptCursor => ({ promptCount, promptTimes: [] })

test('trigger: first view, then every N new prompts; never when disabled; force always', () => {
  const cached: CachedSummary = { goal: 'g', status: 's', nextStep: 'n', generatedAt: 1, promptCount: 4 }
  assert.equal(shouldSummarize(null, count(0), SETTINGS), false, 'nothing to summarize yet')
  assert.equal(shouldSummarize(null, count(1), SETTINGS), true, 'first view')
  assert.equal(shouldSummarize(cached, count(5), SETTINGS), false)
  assert.equal(shouldSummarize(cached, count(6), SETTINGS), false)
  assert.equal(shouldSummarize(cached, count(7), SETTINGS), true, '3 new prompts')
  assert.equal(shouldSummarize(cached, count(5), { ...SETTINGS, everyPrompts: 1 }), true)
  assert.equal(shouldSummarize(cached, count(5), SETTINGS, true), true, 'manual refresh')
  assert.equal(shouldSummarize(null, count(9), { ...SETTINGS, enabled: false }, true), false)
})

test('trigger: a huge transcript read from its tail keeps a flat count, but its new prompts still count', () => {
  const cached: CachedSummary = {
    goal: 'g',
    status: 's',
    nextStep: 'n',
    generatedAt: 1,
    promptCount: 5,
    lastPromptAt: 5000,
    language: 'ko'
  }
  // The tail window slid: still 5 prompts in it, but 2 and then 3 of them are newer than the summary.
  const two: PromptCursor = { promptCount: 5, promptTimes: [3000, 4000, 5000, 6000, 7000] }
  const three: PromptCursor = { promptCount: 5, promptTimes: [4000, 5000, 6000, 7000, 8000] }
  assert.equal(newPromptsSince(cached, two), 2)
  assert.equal(shouldSummarize(cached, two, SETTINGS), false)
  assert.equal(shouldSummarize(cached, three, SETTINGS), true)
  assert.equal(newPromptsSince({ ...cached, lastPromptAt: null }, three), 0, 'older summaries fall back to the count')
})

test('trigger: changing the summary language summarizes again right away', () => {
  const cached: CachedSummary = {
    goal: 'g',
    status: 's',
    nextStep: 'n',
    generatedAt: 1,
    promptCount: 4,
    language: 'ko'
  }
  assert.equal(shouldSummarize(cached, count(4), SETTINGS), false)
  assert.equal(shouldSummarize(cached, count(4), { ...SETTINGS, language: 'follow' }), true)
  const legacy: CachedSummary = { goal: 'g', status: 's', nextStep: 'n', generatedAt: 1, promptCount: 4 }
  assert.equal(shouldSummarize(legacy, count(4), SETTINGS), false, 'a summary without a language was Korean')
  assert.equal(shouldSummarize(legacy, count(4), { ...SETTINGS, language: 'follow' }), true)
})

test('settings: defaults and bounds', () => {
  assert.deepEqual(readSummarySettings({}), { enabled: true, language: 'ko', everyPrompts: 3 })
  assert.deepEqual(readSummarySettings({ summaryEnabled: false, summaryLanguage: 'follow', summaryEveryPrompts: 50 }), {
    enabled: false,
    language: 'follow',
    everyPrompts: 3
  })
})

test('prompt and output: Korean or conversation language, JSON parsed out of stray text', () => {
  assert.match(buildPrompt('x', 'ko'), /Korean/)
  assert.match(buildPrompt('x', 'follow'), /language the user writes in/)
  assert.deepEqual(parseSummaryOutput('Sure!\n```json\n{"goal":"목표","status":"진행 중","nextStep":"리뷰"}\n```'), {
    goal: '목표',
    status: '진행 중',
    nextStep: '리뷰'
  })
  assert.equal(parseSummaryOutput('no json here'), null)
  assert.equal(parseSummaryOutput('{"other": 1}'), null)
})

function parsed(promptCount: number): ParsedTranscript {
  const turns = Array.from({ length: promptCount }, (_, i) =>
    turn(i + 1, 'user', `prompt ${i} see https://example.com/${i}`)
  )
  return {
    agent: 'claude',
    sessionId: 's',
    cwd: '/w',
    workspaces: [],
    title: 'Session',
    firstPrompt: 'prompt 0',
    turns,
    links: [{ label: 'example.com/0', url: 'https://example.com/0', timestamp: 0 }],
    references: [{ kind: 'pr', number: 3, url: 'https://github.com/a/b/pull/3' }],
    imagePaths: [],
    userPromptCount: promptCount,
    promptTimes: turns.map((t) => t.at),
    startedAt: 0,
    updatedAt: 1,
    truncated: false,
    bytes: 0,
    tailStart: 0,
    progress: null,
    files: [],
    openQuestion: null,
    failureStreak: 0,
    activeMs: 0
  }
}

function memoryStore() {
  const data = new Map<string, CachedSummary>()
  return {
    data,
    get: async (k: string) => data.get(k) ?? null,
    set: async (k: string, v: CachedSummary) => void data.set(k, v)
  }
}

test('engine: lazy run, cache, 3-prompt cycle, in-flight dedupe and update posts', async () => {
  const store = memoryStore()
  const prompts: string[] = []
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  const updates: string[] = []
  const engine = new SummaryEngine({
    store,
    now: () => 42,
    runner: async (prompt, { model }) => {
      assert.equal(model, 'haiku')
      prompts.push(prompt)
      await gate
      return '{"goal":"G","status":"S","nextStep":"N"}'
    },
    onUpdate: (card) => updates.push(`${card.key}:${card.goal}`)
  })
  const source = { key: 'claude:s', title: 'Session', parsed: parsed(1) }
  const first = await engine.card(source, SETTINGS)
  const again = await engine.card(source, SETTINGS)
  assert.equal(first.pending, true)
  assert.equal(again.pending, true)
  assert.equal(first.engine, 'rules')
  assert.equal(first.links.length, 1, 'rule-based facts show while Haiku runs')
  assert.equal(prompts.length, 1, 'one run per session at a time')
  release()
  const done = await engine.wait('claude:s')
  assert.equal(done?.goal, 'G')
  assert.deepEqual(updates, ['claude:s:G'])
  assert.equal(store.data.get('claude:s')?.promptCount, 1)

  const cached = await engine.card({ ...source, parsed: parsed(3) }, SETTINGS)
  assert.equal(cached.pending, false)
  assert.equal(cached.engine, 'haiku')
  assert.equal(prompts.length, 1, '2 new prompts: still cached')
  await engine.card({ ...source, parsed: parsed(4) }, SETTINGS)
  await engine.wait('claude:s')
  assert.equal(prompts.length, 2, '3 new prompts: runs again')
  await engine.card({ ...source, parsed: parsed(4) }, SETTINGS, { force: true })
  await engine.wait('claude:s')
  assert.equal(prompts.length, 3, 'manual refresh runs now')
  assert.equal(store.data.get('claude:s')?.lastPromptAt, 4000)
  assert.equal(store.data.get('claude:s')?.language, 'ko')
})

test('engine: no run unless the panel allows it (hidden, Shots, All active); a refresh still runs', async () => {
  const store = memoryStore()
  let calls = 0
  const engine = new SummaryEngine({
    store,
    runner: async () => {
      calls++
      return '{"goal":"G","status":"S","nextStep":"N"}'
    }
  })
  const source = { key: 'claude:h', title: 'H', parsed: parsed(2) }
  const hidden = await engine.card(source, SETTINGS, { allowStart: false })
  assert.equal(hidden.pending, false)
  assert.equal(calls, 0, 'a due summary waits while the Timeline is not shown')
  await engine.card(source, SETTINGS, { allowStart: false, force: true })
  await engine.wait('claude:h')
  assert.equal(calls, 1, 'the person pressed refresh')
})

test('engine: dispose kills the running claude process and posts nothing', async () => {
  const store = memoryStore()
  let seen: AbortSignal | undefined
  const updates: unknown[] = []
  const engine = new SummaryEngine({
    store,
    runner: (_prompt, { signal }) =>
      new Promise<string>((_resolve, reject) => {
        seen = signal
        signal?.addEventListener('abort', () => reject(new Error('killed')))
      }),
    onUpdate: (card) => updates.push(card)
  })
  const source = { key: 'claude:d', title: 'D', parsed: parsed(1) }
  assert.equal((await engine.card(source, SETTINGS)).pending, true)
  engine.dispose()
  assert.equal(seen?.aborted, true, 'the AbortSignal given to the runner fired')
  await engine.wait('claude:d')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(updates, [])
  assert.equal(store.data.size, 0)
  assert.equal((await engine.card(source, SETTINGS, { force: true })).pending, false, 'nothing starts after dispose')
})

test('engine: disabled or failing Haiku still shows the rule-based card with a notice, and does not retry until a new prompt', async () => {
  const store = memoryStore()
  let calls = 0
  const engine = new SummaryEngine({
    store,
    runner: async () => {
      calls++
      throw new Error('claude CLI not found')
    }
  })
  const source = { key: 'codex:x', title: 'X', parsed: parsed(2) }
  const off = await engine.card(source, { ...SETTINGS, enabled: false })
  assert.equal(calls, 0)
  assert.equal(off.engine, 'rules')
  assert.match(off.notice ?? '', /off/)
  assert.equal('references' in off, false, 'no PR or issue badges on the card')
  assert.equal(off.links.length, 1)
  assert.equal(off.stats.turnCount, 2, 'counts show with the summary off')

  await engine.card(source, SETTINGS)
  const failed = await engine.wait('codex:x')
  assert.equal(calls, 1)
  assert.match(failed?.notice ?? '', /claude CLI not found/)
  assert.equal(failed?.links.length, 1)
  const later = await engine.card(source, SETTINGS)
  assert.equal(later.pending, false)
  assert.equal(calls, 1, 'no retry storm while nothing changed')
  await engine.card({ ...source, parsed: parsed(3) }, SETTINGS)
  await engine.wait('codex:x')
  assert.equal(calls, 2, 'a new prompt allows another try')
  // A huge transcript's tail: the same count, but a newer prompt is a change too.
  const tail = parsed(3)
  tail.promptTimes = [5000, 6000, 7000]
  await engine.card({ ...source, parsed: tail }, SETTINGS)
  await engine.wait('codex:x')
  assert.equal(calls, 3, 'a newer prompt in a flat-count tail allows another try')
})

test('card: every part is capped and the whole card stays under its byte budget', () => {
  const huge = 'x'.repeat(100_000)
  const escaped = '\u0001'.repeat(5000)
  const source = {
    key: 'claude:s1',
    title: huge,
    parsed: {
      ...parsed(4),
      links: [
        { label: 'too long', url: `https://x.dev/${huge}`, timestamp: 1 },
        ...Array.from({ length: 500 }, (_, i) => ({
          label: escaped,
          url: `https://x.dev/${i}/${'y'.repeat(2000)}`,
          timestamp: i
        }))
      ],
      progress: {
        steps: Array.from({ length: 60 }, (_, i) => ({ text: `${escaped}${i}`, status: 'pending' as const })),
        done: 0,
        total: 60,
        percent: 0,
        updatedAt: 1
      }
    }
  }
  const cached: CachedSummary = {
    goal: huge,
    status: huge,
    nextStep: huge,
    generatedAt: 1,
    promptCount: 4,
    lastPromptAt: null,
    language: 'ko'
  }
  const card = buildCard(source, cached, { pending: false, notice: huge })
  assert.ok(jsonBytes(card) <= CARD_BUDGET_BYTES, `card is ${jsonBytes(card)} bytes`)
  assert.ok(card.title.length <= 300 && (card.goal ?? '').length <= 400 && (card.notice ?? '').length <= 600)
  assert.ok(card.links.length <= MAX_CARD_LINKS)
  assert.ok(
    (card.progress?.steps ?? []).every((s) => s.text.length <= 200),
    'each step is capped'
  )
  assert.ok(
    card.links.every((l) => l.url.length <= MAX_CARD_URL_CHARS && l.label.length <= 200),
    'a URL too long is dropped, not cut'
  )
  assert.ok(!card.links.some((l) => l.url.includes(huge)))
  assert.ok(card.links.length > 0, 'what fits stays')
})

test('links: a URL holding a secret is sensitive; a plain one, or one with harmless parameters, is not', () => {
  for (const url of Object.values(sensitiveUrls)) assert.equal(isSensitiveUrl(url), true, url)
  assert.equal(isSensitiveUrl(`https://example.com/x?q=${fake.githubToken()}`), true, 'a token-shaped value')
  for (const url of [
    'https://example.com/docs',
    'https://github.com/a/b/pull/3?w=1',
    'https://example.com/search?q=token+rotation&page=2',
    'https://example.com/post?author=kim#comments'
  ])
    assert.equal(isSensitiveUrl(url), false, url)
})

test('card: secret links are left out and the title, summary and steps are masked', () => {
  const source = parsed(2)
  source.links = [
    { label: 'plain', url: 'https://example.com/ok', timestamp: 2 },
    { label: 'callback', url: sensitiveUrls.query, timestamp: 1 },
    { label: 'repo', url: sensitiveUrls.userinfo, timestamp: 0 }
  ]
  source.progress = {
    steps: [{ text: `Rotate ${fake.githubToken()}`, status: 'pending' }],
    done: 0,
    total: 1,
    percent: 0,
    updatedAt: 1
  }
  const card = buildCard(
    { key: 'claude:s', title: `Deploy with ${fake.anthropic}`, parsed: source },
    {
      goal: `Use ${fake.githubPat}`,
      status: 'ok',
      nextStep: null,
      generatedAt: 1,
      promptCount: 2,
      lastPromptAt: null,
      language: 'ko'
    },
    { pending: false, notice: null }
  )
  assert.deepEqual(
    card.links.map((l) => l.url),
    ['https://example.com/ok']
  )
  const text = JSON.stringify(card)
  for (const secret of [fake.anthropic, fake.githubPat, fake.githubToken(), fake.urlPassword])
    assert.ok(!text.includes(secret), 'no secret in the card')
})

test('card: a huge key and title still give a card within its budget, key kept short', () => {
  const card = buildCard(
    { key: `claude:${'k'.repeat(400_000)}`, title: '漢'.repeat(400_000), parsed: parsed(3) },
    null,
    { pending: false, notice: 'n'.repeat(400_000) }
  )
  assert.ok(jsonBytes(card) <= CARD_BUDGET_BYTES)
  assert.ok(card.key.length <= 256)
})
