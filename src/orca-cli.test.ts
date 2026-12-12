import { assert, test } from 'orca/testing'
import {
  ORCA_MAX_OUTPUT_BYTES,
  ORCA_TIMEOUT_MS,
  orcaExecOptions,
  cliNotice,
  fullyAbsolute,
  runOutput,
  OrcaReader,
  orcaEnv,
  parseEnvelope,
  readOnlyArgs,
  resolveOrca,
  safeValue
} from './orca-cli.ts'
import { cliEnvelope } from './test-fixtures.ts'

test('orca cli: only the read commands run, with each value joined to its flag', () => {
  assert.deepEqual(readOnlyArgs(['bot', 'chats'], { '--bot': 'Helper Bot' }), [
    'bot',
    'chats',
    '--bot=Helper Bot',
    '--json'
  ])
  assert.deepEqual(
    readOnlyArgs(['bot', 'item', 'list'], { '--bot': 'b', '--all': true, '--limit': '50', '--json': true }),
    ['bot', 'item', 'list', '--bot=b', '--all', '--limit=50', '--json']
  )
  for (const command of [
    ['orchestration', 'send'],
    ['bot', 'item', 'set'],
    ['bot', 'item', 'comment'],
    ['bot', 'item', 'done'],
    ['bot', 'chats', 'open'],
    ['bot', 'reply'],
    ['bot', 'work', 'forget'],
    ['bot']
  ]) {
    assert.throws(() => readOnlyArgs(command, {}), /not a read-only command/)
  }
})

test('orca cli: a value never becomes an option of its own', () => {
  assert.throws(() => readOnlyArgs(['bot', 'chats'], { '--bot': '--all' }), /bad value/)
  assert.throws(() => readOnlyArgs(['bot', 'chats'], { '--bot': '-x' }), /bad value/)
  assert.throws(() => readOnlyArgs(['bot', 'chats'], { '--bot': 'a\nb' }), /bad value/)
  assert.throws(() => readOnlyArgs(['bot', 'chats'], { '--bot': '' }), /bad value/)
  assert.throws(() => readOnlyArgs(['bot', 'chats'], { '--bot': 'x'.repeat(201) }), /bad value/)
  assert.throws(() => readOnlyArgs(['bot', 'chats'], { '--to': 'bot:x' }), /bad value/)
  assert.throws(() => readOnlyArgs(['bot', 'chats'], { '--everyone': true }), /unknown switch/)
  assert.throws(() => readOnlyArgs(['bot', 'chats'], { '--environment': 'remote' }), /bad value/)
  assert.equal(safeValue('Reviewer Bot'), true)
  assert.equal(safeValue('a=b --json'), true, 'joined to its flag, spaces and = stay inside the value')
})

test('orca cli: only a verified absolute orca executable runs; never a .cmd shim', () => {
  const files = new Set([
    'C:\\Users\\me\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe',
    'C:\\tools\\orca.cmd',
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '/usr/local/bin/orca'
  ])
  const isFile = (p: string) => files.has(p)
  assert.equal(
    resolveOrca({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', Path: 'C:\\tools' },
      home: 'C:\\Users\\me',
      isFile
    }),
    'C:\\Users\\me\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
  )
  assert.throws(() => resolveOrca({ platform: 'win32', env: { Path: 'C:\\tools' }, home: '', isFile }), /not found/)
  assert.throws(
    () => resolveOrca({ platform: 'win32', env: { SESSION_TIMELINE_ORCA: 'C:\\tools\\orca.cmd' }, home: '', isFile }),
    /not found/
  )
  assert.equal(
    resolveOrca({ platform: 'darwin', env: { PATH: '/usr/local/bin' }, home: '/Users/me', isFile }),
    '/Applications/Orca.app/Contents/Resources/bin/orca'
  )
  assert.equal(
    resolveOrca({
      platform: 'linux',
      env: { PATH: 'relative/bin:/usr/local/bin', SESSION_TIMELINE_ORCA: 'orca' },
      home: '',
      isFile
    }),
    '/usr/local/bin/orca',
    'a relative override or PATH entry is ignored'
  )
})

test('orca cli: the child reads this computer, not a paired server or the calling chat', () => {
  const env = orcaEnv(
    {
      Path: 'C:\\a',
      PATH: 'C:\\b',
      ORCA_ENVIRONMENT: 'paired',
      ORCA_PAIRING_CODE: 'orca://pair?x',
      ORCA_TERMINAL_HANDLE: 'term',
      ORCA_AGENT_SESSION_ID: 's',
      ORCA_USER_DATA_PATH: 'C:\\data',
      LOCALAPPDATA: 'C:\\L'
    },
    'win32',
    'C:\\Users\\me'
  )
  assert.equal(env.ORCA_ENVIRONMENT, undefined)
  assert.equal(env.ORCA_PAIRING_CODE, undefined)
  assert.equal(env.ORCA_TERMINAL_HANDLE, undefined)
  assert.equal(env.ORCA_AGENT_SESSION_ID, undefined)
  assert.equal(env.ORCA_USER_DATA_PATH, 'C:\\data', 'where Orca keeps its data still reaches the CLI')
  const pathKeys = Object.keys(env).filter((k) => k.toLowerCase() === 'path')
  assert.equal(pathKeys.length, 1, 'Path and PATH merge into one')
  assert.ok(env[pathKeys[0]!]!.startsWith('C:\\a;C:\\b;'), env[pathKeys[0]!])
  assert.ok(env[pathKeys[0]!]!.includes('C:\\L\\Programs\\orca\\resources\\bin'))
})

test('orca cli: the JSON envelope gives its result or the CLI error; anything else fails', () => {
  assert.deepEqual(parseEnvelope(cliEnvelope({ bots: [] })), { bots: [] })
  assert.throws(
    () => parseEnvelope(JSON.stringify({ ok: false, error: { code: 'invalid_argument', message: 'No bot named x' } })),
    /orca failed \(invalid_argument\)$/
  )
  assert.throws(() => parseEnvelope('Usage: orca bot'), /no JSON/)
  assert.throws(() => parseEnvelope('[]'), /no JSON object/)
  assert.throws(() => parseEnvelope(' '.repeat(ORCA_MAX_OUTPUT_BYTES + 1)), /too much/)
})

test('orca cli: answers are kept a while, one run at a time; failures and fresh reads run again', async () => {
  let now = 1000
  const runs: string[][] = []
  let fail = false
  const gate: { release: (() => void) | null } = { release: null }
  const reader = new OrcaReader(
    async (args) => {
      runs.push([...args])
      if (gate.release === null) await new Promise<void>((resolve) => (gate.release = resolve))
      if (fail) throw new Error('boom')
      return cliEnvelope({ n: runs.length })
    },
    () => now,
    5000
  )
  const a = reader.read(['bot', 'list'])
  const b = reader.read(['bot', 'list'])
  await new Promise((resolve) => setTimeout(resolve, 0))
  gate.release?.()
  assert.deepEqual(await a, { n: 1 })
  assert.deepEqual(await b, { n: 1 }, 'a second ask while the first runs shares it')
  assert.equal(runs.length, 1)
  now += 4000
  assert.deepEqual(await reader.read(['bot', 'list']), { n: 1 }, 'kept within the TTL')
  assert.deepEqual(await reader.read(['bot', 'list'], {}, true), { n: 2 }, 'fresh runs again')
  now += 6000
  fail = true
  await assert.rejects(reader.read(['bot', 'list']), /boom/)
  fail = false
  assert.deepEqual(await reader.read(['bot', 'list']), { n: 4 }, 'a failure is not kept')
  assert.throws(() => reader.read(['bot', 'item', 'set']), /not a read-only command/)
})

test('orca cli: runs without a shell or window, killed within 10 seconds, its output capped', () => {
  const options = orcaExecOptions({ PATH: '/usr/bin', ORCA_PAIRING_CODE: 'x' })
  assert.equal(options.shell, false)
  assert.equal(options.windowsHide, true)
  assert.equal(options.timeout, ORCA_TIMEOUT_MS)
  assert.ok(ORCA_TIMEOUT_MS >= 5000 && ORCA_TIMEOUT_MS <= 10_000)
  assert.equal(options.maxBuffer, ORCA_MAX_OUTPUT_BYTES)
  assert.ok(ORCA_MAX_OUTPUT_BYTES <= 4 * 1024 * 1024)
  assert.equal(options.env.ORCA_PAIRING_CODE, undefined)
})

test('orca cli: on Windows only a drive or UNC path is absolute; a rooted path is not', () => {
  for (const ok of ['C:\\Programs\\orca\\orca.exe', 'd:/tools/orca.exe', '\\\\server\\share\\orca.exe']) {
    assert.equal(fullyAbsolute(ok, 'win32'), true, ok)
  }
  for (const bad of [
    '\\tools\\orca.exe',
    '/tools/orca.exe',
    'C:orca.exe',
    'orca.exe',
    '\\\\?\\C:\\x.exe',
    '\\\\.\\pipe\\x'
  ]) {
    assert.equal(fullyAbsolute(bad, 'win32'), false, bad)
  }
  assert.equal(fullyAbsolute('/usr/bin/orca', 'linux'), true)
  const isFile = (p: string) => p.toLowerCase().endsWith('orca.exe')
  assert.throws(
    () =>
      resolveOrca({
        platform: 'win32',
        env: { SESSION_TIMELINE_ORCA: '\\tools\\orca.exe', Path: '\\tools' },
        home: 'C:\\Users\\me',
        isFile: () => false
      }),
    /not found/
  )
  assert.equal(
    resolveOrca({
      platform: 'win32',
      env: { Path: '\\rooted;C:\\tools' },
      home: 'C:\\Users\\me',
      isFile: (p) => isFile(p) && p.startsWith('C:\\tools')
    }),
    'C:\\tools\\orca.exe',
    'a rooted PATH entry is skipped'
  )
  assert.throws(
    () => resolveOrca({ platform: 'win32', env: { SESSION_TIMELINE_ORCA: '\\tools\\orca.exe' }, home: '', isFile }),
    /not found/
  )
})

test('orca cli: only a run that exited with 0 is read, even when a failed one printed an ok envelope', () => {
  assert.equal(runOutput(null, '{"ok":true,"result":{}}', ''), '{"ok":true,"result":{}}')
  const failed = Object.assign(new Error('Command failed'), { code: 1 })
  assert.throws(() => runOutput(failed, cliEnvelope({ bots: [] }), ''), /orca failed/)
  assert.throws(
    () => runOutput(failed, JSON.stringify({ ok: false, error: { code: 'x', message: 'No bot named Q' } }), ''),
    /orca failed \(x\)$/
  )
  assert.throws(() => runOutput(failed, '', 'boom\nmore'), /: orca failed$/)
  assert.throws(() => runOutput(Object.assign(new Error('t'), { killed: true }), '{"ok":true}', ''), /timed out/)
})

test('orca cli: a failure shows a short fixed sentence, never the CLI’s output, a path or an argument', () => {
  const failed = Object.assign(new Error('Command failed: C:\\Users\\someone\\orca.exe bot item list --bot=Secret'), {
    code: 1
  })
  /** What the panel would show for a run that throws. */
  const shown = (fn: () => unknown): string => {
    try {
      fn()
    } catch (error) {
      return cliNotice(error)
    }
    return assert.fail('it threw')
  }
  const envelope = (error: unknown) => JSON.stringify({ ok: false, error })
  const notices = [
    // Raw standard error naming a path.
    shown(() => runOutput(failed, '', 'Error: open /home/someone/.orca/bots/Secret/state.json\n  at stack')),
    // The CLI's own message naming the bot and a path; only its code is kept.
    shown(() =>
      runOutput(failed, envelope({ code: 'not_found', message: 'No bot named Secret in C:\\Users\\someone' }), '')
    ),
    // A code that is itself a path, a message with no code.
    shown(() => runOutput(failed, envelope({ code: '/home/someone/x', message: 'x' }), '')),
    shown(() => runOutput(failed, envelope('No bot named Secret'), '')),
    // Arguments the reader refuses.
    shown(() => readOnlyArgs(['bot', 'item', 'set'], { '--bot': 'Secret' })),
    shown(() => readOnlyArgs(['bot', 'chats'], { '--bot': '--Secret' }))
  ]
  assert.deepEqual(notices, [
    'orca failed',
    'orca failed (not_found)',
    'orca failed',
    'orca failed',
    'orca failed',
    'orca failed'
  ])
  for (const notice of notices) {
    for (const leak of ['someone', 'Secret', '--bot', 'orca.exe', '/home/', 'stack']) assert.ok(!notice.includes(leak))
  }
  assert.equal(cliNotice(new Error('orca timed out')), 'orca timed out')
  assert.equal(cliNotice(new Error('orca failed (a; rm -rf)')), 'orca failed')
  assert.equal(cliNotice('not even an error'), 'orca failed')
})

test('orca cli: the output cap counts UTF-8 bytes, not characters', () => {
  const korean = '가'.repeat(Math.floor(ORCA_MAX_OUTPUT_BYTES / 3) + 10)
  const text = JSON.stringify({ ok: true, result: { s: korean } })
  assert.ok(text.length < ORCA_MAX_OUTPUT_BYTES, 'fewer characters than the cap')
  assert.throws(() => parseEnvelope(text), /too much/)
})
