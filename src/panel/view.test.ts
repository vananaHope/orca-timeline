import { assert, test } from 'orca/testing'
import type { ActiveWorkspace, InfoCard, Progress } from '../protocol'
import { evasiveSecretUrls, fakeSecrets, secretUrlParams, sensitiveUrls, urlsWithSecrets } from '../test-fixtures'
import {
  agentStrip,
  cardMarkdown,
  settledDraft,
  optionLabel,
  progressLabel,
  progressSegments,
  screenshotRule,
  SheetStack,
  statsLine
} from './view'

const progress: Progress = {
  steps: [
    { text: 'Parse', status: 'done' },
    { text: 'Draw', status: 'done' },
    { text: 'Test', status: 'in_progress' },
    { text: 'Fix CI', status: 'blocked' },
    { text: 'Ship', status: 'pending' }
  ],
  done: 2,
  total: 5,
  percent: 40,
  updatedAt: 1
}

test('stats: one line of counts; active time only past a minute', () => {
  assert.equal(
    statsLine({ turnCount: 14, fileCount: 6, commitCount: 2, shotCount: 0, activeMs: 42 * 60_000 }),
    '14 turns · 6 files · 2 commits · 42m active'
  )
  assert.equal(
    statsLine({ turnCount: 1, fileCount: 1, commitCount: 1, shotCount: 3, activeMs: 10_000 }),
    '1 turn · 1 file · 1 commit · 3 shots'
  )
  assert.equal(statsLine(null), '')
})

test('progress bar: done, in progress, blocked and waiting parts in that order', () => {
  assert.deepEqual(
    progressSegments(progress).map((s) => [s.status, s.count, s.percent]),
    [
      ['done', 2, 40],
      ['in_progress', 1, 20],
      ['blocked', 1, 20],
      ['pending', 1, 20]
    ]
  )
  assert.equal(progressLabel(progress), '2 of 5 steps done')
  assert.deepEqual(progressSegments(null), [], 'no checklist: no bar')
  assert.deepEqual(progressSegments({ ...progress, steps: [], total: 0, done: 0 }), [])
})

test('card Markdown: summary, counts, checklist and links; no PR or issue badges', () => {
  const card: InfoCard = {
    key: 'claude:s',
    title: 'Dark mode',
    goal: 'Finish dark mode',
    status: 'Waiting on review',
    nextStep: 'Merge it',
    links: [{ label: 'acme/app PR #34', url: 'https://github.com/acme/app/pull/34', timestamp: 1 }],
    stats: { turnCount: 3, fileCount: 1, commitCount: 0, shotCount: 0, activeMs: 0 },
    progress,
    recent: [],
    engine: 'haiku',
    generatedAt: 1,
    userPromptCount: 2,
    pending: false,
    notice: null
  }
  const md = cardMarkdown(card, card.stats, progress)
  assert.equal(
    md,
    [
      '## Dark mode',
      '',
      '**Goal:** Finish dark mode',
      '**Status:** Waiting on review',
      '**Next:** Merge it',
      '',
      '3 turns · 1 file · 0 commits',
      '',
      '**Progress:** 2 of 5 steps done (40%)',
      '- [x] Parse',
      '- [x] Draw',
      '- [~] Test',
      '- [!] Fix CI',
      '- [ ] Ship',
      '',
      '**Links:**',
      '- [acme/app PR #34](https://github.com/acme/app/pull/34)',
      ''
    ].join('\n')
  )
  const bare = cardMarkdown(
    { ...card, goal: null, status: null, nextStep: null, links: [], recent: [{ role: 'user', text: 'hi', at: 1 }] },
    null,
    null
  )
  assert.equal(bare, '## Dark mode\n\n- **You:** hi\n')
})

function ws(name: string, branch: string, states: ('working' | 'waiting' | 'blocked' | 'done')[]): ActiveWorkspace {
  return {
    id: name,
    name,
    project: 'repo',
    branch,
    state: 'working',
    lastActivityAt: 1,
    agents: states.map((state, i) => ({ terminalId: `t${i}`, agent: 'claude', title: null, state, stateStartedAt: 1 }))
  }
}

test('agent strip: one line with how many work and wait, and where', () => {
  assert.deepEqual(agentStrip([]), { text: 'No agents running', where: null, working: 0, waiting: 0 })
  assert.deepEqual(agentStrip([ws('a', 'main', ['working', 'working'])]), {
    text: '2 agents working',
    where: 'repo/main',
    working: 2,
    waiting: 0
  })
  const many = agentStrip([ws('a', 'main', ['working', 'waiting']), ws('b', 'dev', ['blocked'])])
  assert.deepEqual([many.text, many.where], ['1 agent working · 2 waiting', '2 workspaces'])
  assert.equal(agentStrip([ws('a', 'main', ['done'])]).text, 'No agents running')
})

test('sheets: Back closes one, × all; the panel position comes back only when the last closes', () => {
  const stack = new SheetStack<string, { scrollTop: number }>()
  assert.equal(stack.current, null)
  stack.open('questions', { scrollTop: 480 }, 'open:question')
  stack.open('turn', { scrollTop: 0 }, null)
  assert.equal(stack.current, 'turn')
  assert.equal(stack.back(), null, 'back to the first sheet: the panel stays covered')
  assert.equal(stack.current, 'questions')
  assert.deepEqual(stack.back(), { sheet: 'questions', position: { scrollTop: 480 }, opener: 'open:question' })
  assert.equal(stack.depth, 0)
  stack.open('settings', { scrollTop: 120 }, 'open:settings')
  stack.open('turn', { scrollTop: 0 })
  assert.deepEqual(stack.close()?.position, { scrollTop: 120 }, '× gives the position from before the first sheet')
  assert.equal(stack.current, null)
  assert.equal(stack.close(), null)
})

test('screenshot rule: the folder from the settings, the convention every agent can follow', () => {
  const rule = screenshotRule('~/shots/')
  assert.match(rule, /^## Screenshots/)
  assert.match(rule, /`~\/shots\/<project name>\/`/)
  assert.match(rule, /YYYY-MM-DD-HHMM-<short-kebab-title>\.png/)
  assert.match(screenshotRule(''), /~\/screenshots\/<project name>/)
})

test('view: a recommended option drops its "(Recommended)" marker; others keep their label', () => {
  assert.equal(optionLabel({ label: 'Green (Recommended)', description: null, recommended: true }), 'Green')
  assert.equal(optionLabel({ label: '초록 (추천)', description: null, recommended: true }), '초록')
  assert.equal(optionLabel({ label: '(Recommended)', description: null, recommended: true }), '(Recommended)')
  assert.equal(
    optionLabel({ label: 'Blue (Recommended)', description: null, recommended: false }),
    'Blue (Recommended)'
  )
})

test('progress bar: a checklist longer than its carried steps is drawn from its full counts', () => {
  const long: Progress = {
    steps: Array.from({ length: 60 }, (_, i) => ({ text: `s${i}`, status: 'done' as const })),
    done: 70,
    total: 100,
    percent: 70,
    updatedAt: 1,
    counts: { done: 70, in_progress: 10, blocked: 0, pending: 20 }
  }
  assert.deepEqual(
    progressSegments(long).map((s) => [s.status, s.count, s.percent]),
    [
      ['done', 70, 70],
      ['in_progress', 10, 10],
      ['pending', 20, 20]
    ]
  )
})

test('card Markdown: secrets in the title, summary and steps are masked; secret links left out', () => {
  const token = fakeSecrets.githubToken()
  const card: InfoCard = {
    key: 'claude:s',
    title: `Deploy ${token}`,
    goal: `Use ${fakeSecrets.anthropic}`,
    status: null,
    nextStep: null,
    links: [
      { label: 'ok', url: 'https://example.com/ok', timestamp: 1 },
      { label: 'cb', url: sensitiveUrls.query, timestamp: 1 },
      { label: 'repo', url: sensitiveUrls.userinfo, timestamp: 1 }
    ],
    stats: { turnCount: 1, fileCount: 0, commitCount: 0, shotCount: 0, activeMs: 0 },
    progress: null,
    recent: [],
    engine: 'haiku',
    generatedAt: 1,
    userPromptCount: 1,
    pending: false,
    notice: null
  }
  const steps: Progress = {
    steps: [{ text: `Rotate ${fakeSecrets.githubPat}`, status: 'pending' }],
    done: 0,
    total: 1,
    percent: 0,
    updatedAt: 1
  }
  const md = cardMarkdown(card, card.stats, steps)
  for (const secret of [
    token,
    fakeSecrets.anthropic,
    fakeSecrets.githubPat,
    sensitiveUrls.query,
    sensitiveUrls.userinfo
  ])
    assert.ok(!md.includes(secret), 'nothing secret is copied')
  assert.ok(md.includes('https://example.com/ok'))
})

test('card Markdown: the recent turns copied without a summary carry no URL signature or token value', () => {
  const card: InfoCard = {
    key: 'claude:s',
    title: 'Upload',
    goal: null,
    status: null,
    nextStep: null,
    links: [],
    stats: { turnCount: 2, fileCount: 0, commitCount: 0, shotCount: 0, activeMs: 0 },
    progress: null,
    recent: urlsWithSecrets()
      .split('\n')
      .map((text, i) => ({ role: i % 2 ? ('assistant' as const) : ('user' as const), text, at: i })),
    engine: 'rules',
    generatedAt: 1,
    userPromptCount: 1,
    pending: false,
    notice: null
  }
  const md = cardMarkdown(card, card.stats, null)
  for (const p of secretUrlParams) assert.ok(!md.includes(p.value), `${p.name}'s value is not copied`)
  assert.ok(md.includes('X-Amz-Signature=[REDACTED]'))
})

test('sheets: those of a session close when another takes its place; the settings drawer stays', () => {
  const stack = new SheetStack<{ kind: string }, number>()
  stack.open({ kind: 'settings' }, 10, 'open:settings')
  stack.open({ kind: 'turn' }, 20, 'turn:1')
  stack.open({ kind: 'attention' }, 30, 'open:question')
  assert.equal(
    stack.some((s) => s.kind !== 'settings'),
    true
  )
  stack.drop((s) => s.kind !== 'settings')
  assert.deepEqual(stack.current, { kind: 'settings' })
  assert.equal(
    stack.some((s) => s.kind !== 'settings'),
    false
  )
  assert.deepEqual(stack.back()?.position, 10, 'closing the drawer still gives the panel its place back')
})

test('settings: a save that answers clears only the draft it sent; typing done meanwhile stays', () => {
  assert.equal(settledDraft('~/shots', '~/shots'), null, 'unchanged since sent: the saved value shows')
  assert.equal(settledDraft('~/shots', '~/shots/app'), '~/shots/app', 'typed on while saving: kept')
  assert.equal(settledDraft('5', ''), '', 'cleared while saving: kept empty, not refilled')
  assert.equal(settledDraft(null, null), null)
  assert.equal(settledDraft(null, '7'), '7', 'typed after a save that sent no draft: kept')
})

test('card Markdown: encoded, session, array and redirect URL secrets are masked in recent turns and left out of links', () => {
  const { urls, values } = evasiveSecretUrls()
  const card: InfoCard = {
    key: 'codex:s',
    title: 'Login',
    goal: null,
    status: null,
    nextStep: null,
    links: urls.map((url, i) => ({ label: `l${i}`, url, timestamp: i })),
    stats: { turnCount: 1, fileCount: 0, commitCount: 0, shotCount: 0, activeMs: 0 },
    progress: null,
    recent: urls.map((text, i) => ({ role: 'assistant' as const, text, at: i })),
    engine: 'rules',
    generatedAt: 1,
    userPromptCount: 1,
    pending: false,
    notice: null
  }
  const md = cardMarkdown(card, card.stats, null)
  for (const value of values) assert.ok(!md.includes(value), 'not copied')
  for (const url of urls) assert.ok(!md.includes(`](${url})`), 'no such link is copied')
})
