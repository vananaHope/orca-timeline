import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { gitLogArgs, isGitCheckout, parseGitLog, resolveGit, runGit, sessionCommits, type GitRunner } from './git.ts'
import { link, sandbox, T0, write } from './test-fixtures.ts'

const R = '\x1e'
const F = '\x1f'

test('git: log output parsed into commits with their file counts', () => {
  const out = [
    `${R}${'a'.repeat(40)}${F}aaaaaaa${F}1765504800${F}feat: add the bar\n\nsrc/a.ts\nsrc/b.ts\n`,
    `${R}${'b'.repeat(40)}${F}bbbbbbb${F}1765501200${F}fix: subject with ${F} inside\n\n`,
    `${R}not-a-hash${F}x${F}1${F}junk\n`
  ].join('')
  assert.deepEqual(parseGitLog(out), [
    { hash: 'a'.repeat(40), short: 'aaaaaaa', subject: 'feat: add the bar', at: 1765504800_000, files: 2 },
    { hash: 'b'.repeat(40), short: 'bbbbbbb', subject: `fix: subject with ${F} inside`, at: 1765501200_000, files: 0 }
  ])
  assert.deepEqual(parseGitLog(''), [])
})

test('git: arguments read only the session window and run nothing the repository configures', () => {
  const args = gitLogArgs(1_000_500, 2_000_100)
  assert.ok(args.includes('--since=@1000'))
  assert.ok(args.includes('--until=@2001'))
  assert.ok(args.includes('core.fsmonitor=false'))
  assert.ok(args.includes('--no-ext-diff') && args.includes('--no-textconv'))
  assert.ok(args.some((a) => a.startsWith('--max-count=')))
})

test('git: only an absolute git.exe on Windows, never a .cmd shim or a relative folder', () => {
  const files = new Set(['C:\\Git\\cmd\\git.exe', 'C:\\shim\\git.cmd'])
  const found = resolveGit({
    platform: 'win32',
    env: { Path: 'relative\\bin;C:\\shim;C:\\Git\\cmd' },
    isFile: (p) => files.has(p)
  })
  assert.equal(found, 'C:\\Git\\cmd\\git.exe')
  assert.throws(
    () => resolveGit({ platform: 'win32', env: { Path: 'C:\\shim' }, isFile: (p) => files.has(p) }),
    /not found/
  )
  assert.equal(
    resolveGit({ platform: 'linux', env: { PATH: '/opt/git/bin' }, isFile: (p) => p === '/opt/git/bin/git' }),
    '/opt/git/bin/git'
  )
})

test('git: a checkout needs its own .git, and no link or junction on the way', () => {
  const box = sandbox()
  try {
    const plain = join(box.root, 'plain')
    mkdirSync(plain, { recursive: true })
    assert.equal(isGitCheckout(plain), false)
    const repo = join(box.root, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    assert.equal(isGitCheckout(repo), true)
    const worktree = join(box.root, 'wt')
    write(join(worktree, '.git'), 'gitdir: ../repo/.git/worktrees/wt\n')
    assert.equal(isGitCheckout(worktree), true, 'a worktree has a .git file')
    const linkedRepo = join(box.root, 'linked')
    if (link(repo, linkedRepo, 'dir'))
      assert.equal(isGitCheckout(linkedRepo), false, 'a workspace reached through a link')
    const fakeGit = join(box.root, 'fake')
    mkdirSync(fakeGit, { recursive: true })
    if (link(join(repo, '.git'), join(fakeGit, '.git'), 'dir'))
      assert.equal(isGitCheckout(fakeGit), false, '.git itself a link')
  } finally {
    box.dispose()
  }
})

test('git: no checkout runs nothing; a failing git gives no commits', async () => {
  const box = sandbox()
  try {
    let calls = 0
    const runner: GitRunner = async () => {
      calls++
      throw new Error('boom')
    }
    assert.deepEqual(await sessionCommits(box.root, T0, T0 + 1000, runner), { git: false, commits: [] })
    assert.equal(calls, 0)
    mkdirSync(join(box.root, '.git'))
    assert.deepEqual(await sessionCommits(box.root, T0, T0 + 1000, runner), { git: true, commits: [] })
    assert.equal(calls, 1)
    assert.deepEqual(await sessionCommits(box.root, T0, T0, runner), { git: false, commits: [] }, 'an empty window')
  } finally {
    box.dispose()
  }
})

function hasGit(): boolean {
  try {
    resolveGit()
    return true
  } catch {
    return false
  }
}

test('git: real commits inside the session window only', async () => {
  if (!hasGit()) return
  const box = sandbox()
  try {
    const repo = join(box.root, 'repo')
    mkdirSync(repo, { recursive: true })
    const git = (args: string[], at?: number) =>
      execFileSync(resolveGit(), args, {
        cwd: repo,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.invalid',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.invalid',
          ...(at ? { GIT_AUTHOR_DATE: `@${at / 1000} +0000`, GIT_COMMITTER_DATE: `@${at / 1000} +0000` } : {})
        }
      })
    git(['init', '-q'])
    git(['config', 'commit.gpgsign', 'false'])
    const commit = (file: string, subject: string, at: number) => {
      write(join(repo, file), subject)
      git(['add', '-A'])
      git(['commit', '-q', '-m', subject], at)
    }
    commit('old.txt', 'before the session', T0 - 3600_000)
    commit('a.txt', 'feat: first', T0 + 60_000)
    write(join(repo, 'b.txt'), 'b')
    commit('c.txt', 'feat: second', T0 + 120_000)
    commit('late.txt', 'after the session', T0 + 7200_000)
    const { git: isRepo, commits } = await sessionCommits(repo, T0, T0 + 600_000, runGit)
    assert.equal(isRepo, true)
    assert.deepEqual(
      commits.map((c) => [c.subject, c.files, c.at]),
      [
        ['feat: second', 2, T0 + 120_000],
        ['feat: first', 1, T0 + 60_000]
      ]
    )
    assert.match(commits[0]!.short, /^[0-9a-f]{7,}$/)
  } finally {
    box.dispose()
  }
})
