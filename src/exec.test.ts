import { assert, test } from 'orca/testing'
import { buildEnv, resolveClaude } from './exec.ts'

test('claude on Windows: only a verified absolute claude.exe, never a .cmd shim', () => {
  const files = new Set(['C:\\npm\\claude.cmd', 'C:\\Users\\me\\.local\\bin\\claude.exe'])
  const found = resolveClaude({
    platform: 'win32',
    env: { Path: 'C:\\npm;relative\\bin', USERPROFILE: 'C:\\Users\\me' },
    home: 'C:\\Users\\me',
    isFile: (p) => files.has(p)
  })
  assert.equal(found, 'C:\\Users\\me\\.local\\bin\\claude.exe')
  assert.throws(
    () =>
      resolveClaude({ platform: 'win32', env: { Path: 'C:\\npm' }, home: 'C:\\nobody', isFile: (p) => files.has(p) }),
    /not found/
  )
  assert.equal(
    resolveClaude({
      platform: 'win32',
      env: { SESSION_TIMELINE_CLAUDE: 'C:\\npm\\claude.cmd', USERPROFILE: 'C:\\Users\\me' },
      home: 'C:\\Users\\me',
      isFile: (p) => files.has(p)
    }),
    'C:\\Users\\me\\.local\\bin\\claude.exe',
    'a .cmd override is ignored'
  )
})

test('claude on macOS/Linux: PATH first, then ~/.local/bin', () => {
  const found = resolveClaude({
    platform: 'darwin',
    env: { PATH: '/usr/bin:/opt/tools' },
    home: '/Users/me',
    isFile: (p) => p === '/Users/me/.local/bin/claude'
  })
  assert.equal(found, '/Users/me/.local/bin/claude')
})

test('child env: Windows Path and PATH merged into one key, install folders appended', () => {
  const env = buildEnv({ Path: 'C:\\a', PATH: 'C:\\b;C:\\a', OTHER: '1' }, 'win32', 'C:\\Users\\me')
  const keys = Object.keys(env).filter((k) => k.toLowerCase() === 'path')
  assert.deepEqual(keys, ['Path'])
  assert.equal(env.Path?.split(';').slice(0, 3).join(';'), 'C:\\a;C:\\b;C:\\Users\\me\\.local\\bin')
  assert.equal(env.OTHER, '1')
})
