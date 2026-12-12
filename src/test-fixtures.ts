// Synthetic transcripts and folders for the tests. Nothing here comes from a real session.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeProjectDirName, type LocalEnv } from './paths.ts'

export const T0 = Date.parse('2026-12-12T02:00:00.000Z')

export function iso(offsetMinutes: number): string {
  return new Date(T0 + offsetMinutes * 60_000).toISOString()
}

export type Sandbox = { root: string; env: LocalEnv; dispose(): void }

/** A fake home folder (and `%APPDATA%`) in the system temp folder. */
export function sandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'session-timeline-test-'))
  const home = join(root, 'home')
  const appData = join(root, 'appdata')
  mkdirSync(home, { recursive: true })
  mkdirSync(appData, { recursive: true })
  return {
    root,
    env: { platform: process.platform, home, appData: process.platform === 'win32' ? appData : null },
    dispose: () => rmSync(root, { recursive: true, force: true })
  }
}

/** A symbolic link (a junction for folders on Windows, which needs no special rights), or false when the system refuses. */
export function link(target: string, path: string, kind: 'file' | 'dir'): boolean {
  try {
    symlinkSync(target, path, kind === 'dir' ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file')
    return true
  } catch {
    return false
  }
}

export function jsonl(entries: readonly unknown[]): string {
  return `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`
}

export function write(file: string, text: string | Uint8Array): string {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
  return file
}

// ---- Claude Code ----

export function claudeEntries(cwd: string, sessionId: string): unknown[] {
  const base = { cwd, sessionId, isSidechain: false, userType: 'external' }
  return [
    { type: 'session-owner', sessionId },
    {
      ...base,
      type: 'user',
      timestamp: iso(0),
      message: { role: 'user', content: 'Build the dashboard dark mode. Track it in issue #12.' }
    },
    {
      ...base,
      type: 'assistant',
      timestamp: iso(1),
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'I will start with the theme tokens.' },
          { type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'npm test' } }
        ]
      }
    },
    {
      ...base,
      type: 'user',
      timestamp: iso(2),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'Saved screenshot to shots/after-dark.png' }]
      }
    },
    {
      ...base,
      type: 'user',
      isSidechain: true,
      timestamp: iso(3),
      message: { role: 'user', content: 'subagent prompt, never shown' }
    },
    { ...base, type: 'user', isMeta: true, timestamp: iso(3), message: { role: 'user', content: 'meta, never shown' } },
    {
      ...base,
      type: 'user',
      timestamp: iso(3),
      message: { role: 'user', content: [{ type: 'text', text: '<command-name>/clear</command-name>' }] }
    },
    {
      ...base,
      type: 'assistant',
      timestamp: iso(4),
      message: {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'Opened https://github.com/acme/app/pull/34 for review. Preview: https://preview.example.com/dark'
          }
        ]
      }
    },
    { type: 'ai-title', aiTitle: 'Dashboard dark mode', sessionId },
    { ...base, type: 'user', timestamp: iso(70), message: { role: 'user', content: 'Ship it?' } },
    {
      ...base,
      type: 'assistant',
      timestamp: iso(71),
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'u2', name: 'AskUserQuestion', input: { question: 'Merge PR #34 now?' } }]
      }
    }
  ]
}

export function writeClaude(
  env: LocalEnv,
  cwd: string,
  sessionId: string,
  entries = claudeEntries(cwd, sessionId)
): string {
  return write(join(env.home, '.claude', 'projects', claudeProjectDirName(cwd), `${sessionId}.jsonl`), jsonl(entries))
}

// ---- Codex ----

export function codexItemEntries(cwd: string, sessionId: string): unknown[] {
  const item = (minutes: number, value: unknown) => ({
    timestamp: iso(minutes),
    type: 'event_msg',
    payload: { type: 'item_completed', item: value }
  })
  return [
    { timestamp: iso(0), type: 'session_meta', payload: { id: sessionId, cwd, originator: 'test' } },
    {
      timestamp: iso(0),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '<environment_context><cwd>x</cwd></environment_context>' }]
      }
    },
    item(0, { type: 'UserMessage', content: [{ type: 'text', text: 'Fix the login bug from issue #7' }] }),
    item(1, { type: 'AgentMessage', content: [{ type: 'Text', text: 'Looking at the auth module.' }] }),
    item(2, { type: 'CommandExecution', command: ['pwsh', '-c', 'npm test'], aggregated_output: 'ok' }),
    item(3, { type: 'FileChange', changes: {} }),
    item(4, {
      type: 'AgentMessage',
      content: [{ type: 'Text', text: 'Done: https://github.com/acme/app/pull/9 . Should I also update the docs?' }]
    })
  ]
}

export function codexLegacyEntries(cwd: string, sessionId: string): unknown[] {
  return [
    { timestamp: iso(0), type: 'session_meta', payload: { id: sessionId, cwd } },
    { timestamp: iso(0), type: 'event_msg', payload: { type: 'user_message', message: 'Add a CSV export' } },
    {
      timestamp: iso(1),
      type: 'response_item',
      payload: { type: 'function_call', name: 'shell', arguments: '{"command":["ls"]}' }
    },
    {
      timestamp: iso(1),
      type: 'response_item',
      payload: { type: 'function_call_output', output: 'wrote C:\\\\shots\\\\csv.png' }
    },
    { timestamp: iso(2), type: 'event_msg', payload: { type: 'agent_message', message: 'Export added.' } }
  ]
}

export function writeCodex(env: LocalEnv, sessionId: string, entries: unknown[], day = '12'): string {
  return write(
    join(env.home, '.codex', 'sessions', '2026', '12', day, `rollout-2026-12-${day}T10-00-00-${sessionId}.jsonl`),
    jsonl(entries)
  )
}

// ---- Antigravity ----

function varint(n: number): number[] {
  const out: number[] = []
  let v = n
  while (v > 127) {
    out.push((v & 0x7f) | 0x80)
    v = Math.floor(v / 128)
  }
  out.push(v)
  return out
}

/** A length-delimited protobuf field (`field` number, wire type 2). */
export function pbField(field: number, value: string | Uint8Array): Uint8Array {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  return Uint8Array.from([...varint(field * 8 + 2), ...varint(bytes.length), ...bytes])
}

export function pbConcat(...parts: Uint8Array[]): Uint8Array {
  return Uint8Array.from(parts.flatMap((p) => [...p]))
}

/** A `jetbox_summaries_proto.pb` with one summary per conversation, naming its workspace folders. */
export function agySummaries(conversations: { id: string; title: string; workspaces: string[] }[]): Uint8Array {
  return pbConcat(
    ...conversations.map((c) =>
      pbField(
        1,
        pbConcat(
          pbField(1, c.id),
          pbField(2, c.title),
          pbField(
            5,
            pbConcat(...c.workspaces.map((w) => pbField(1, `file:///${w.replace(/\\/g, '/').replace(/^\//, '')}`)))
          )
        )
      )
    )
  )
}

export function agyEntries(): unknown[] {
  return [
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-12T02:00:00Z',
      content: '<USER_REQUEST>\nReview PR #21 please\n</USER_REQUEST>'
    },
    {
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-12T02:01:00Z',
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'gh pr view 21' } }]
    },
    {
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-12-12T02:01:30Z',
      content: 'https://github.com/acme/app/pull/21 open'
    },
    {
      step_index: 3,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-12T02:02:00Z',
      content: 'The PR looks good. Do you want me to approve it?'
    }
  ]
}

export function writeAntigravity(
  env: LocalEnv,
  hash: string,
  conversations: { id: string; title: string; workspaces: string[] }[]
): string {
  const root =
    process.platform === 'win32'
      ? join(env.appData!, 'orca', 'agy-sessions', hash)
      : process.platform === 'darwin'
        ? join(env.home, 'Library', 'Application Support', 'orca', 'agy-sessions', hash)
        : join(env.home, '.config', 'orca', 'agy-sessions', hash)
  write(join(root, 'jetbox_summaries_proto.pb'), agySummaries(conversations))
  for (const c of conversations) {
    write(join(root, 'brain', c.id, '.system_generated', 'logs', 'transcript.jsonl'), jsonl(agyEntries()))
    write(join(root, 'annotations', `${c.id}.pbtxt`), `title:"${c.title}"\n`)
  }
  return root
}

/** A tiny valid PNG (1×1), optionally padded to `size` bytes with a trailing chunk. */
export function png(size = 0): Uint8Array {
  const base = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    )
  )
  if (size <= base.length) return base
  const out = new Uint8Array(size)
  out.set(base)
  for (let i = base.length; i < size; i++) out[i] = i % 251
  return out
}

/**
 * Secret-shaped strings for the masking tests, put together at run time: no source file holds a
 * whole token that a secret scanner (GitHub push protection, GitGuardian) would flag. Every value is fake.
 */
const glue = (...parts: string[]) => parts.join('')
export const fakeSecrets = {
  anthropic: glue('sk', '-ant-', 'api03-', 'A'.repeat(28)),
  openai: glue('sk', '-proj-', 'B'.repeat(28)),
  githubToken: (fill = 'C') => glue('gh', 'p_', fill.repeat(36)),
  githubPat: glue('github', '_pat_', 'D'.repeat(26)),
  awsKeyId: glue('AK', 'IA', 'ABCDEFGH', 'IJKLMNOP'),
  awsSecret: glue('abcdEFGH', 'ijklMNOP', 'qrstUVWX', 'yz012345', '6789ABCD'),
  jwt: glue('ey', 'J', 'h'.repeat(18), '.', 'ey', 'J', 'p'.repeat(24), '.', 's'.repeat(40)),
  stripe: glue('rk', '_live_', 'abcdef', '123456'),
  urlPassword: glue('s3', 'cret', 'pa', 'ss'),
  privateKey: glue(
    '-----BEGIN RSA ',
    'PRIVATE KEY-----\n',
    'MIIEow',
    'IBAAKCAQEA\n',
    '-----END RSA ',
    'PRIVATE KEY-----'
  )
}

/** URLs that carry a secret, put together at run time like `fakeSecrets`: never listed or copied as links. */
export const sensitiveUrls = {
  query: glue('https://example.com/callback?to', 'ken=', 'Z'.repeat(20)),
  userinfo: glue('https://bob:', fakeSecrets.urlPassword, '@example.com/repo'),
  fragment: glue('https://example.com/app#acc', 'ess_to', 'ken=', 'Y'.repeat(16)),
  signature: glue('https://bucket.example.com/f.png?X-Amz-', 'Signature=', 'abc123def456')
}

/**
 * Query and fragment parameters that carry a signature or token, each with its own fake value,
 * put together at run time: `redact` keeps the URL and the harmless parameters, never the values.
 */
export const secretUrlParams = [
  'sig',
  'signature',
  'X-Amz-Signature',
  'X-Amz-Credential',
  'X-Amz-Security-Token',
  'token',
  'access_token',
  'api_key',
  'key',
  'auth',
  'secret',
  'client_secret',
  'code'
].map((name, i) => ({ name, value: glue('Rv', String.fromCharCode(65 + i).repeat(20), '0x9') }))

/** One signed URL carrying every parameter above among harmless ones, and one URL per parameter. */
export function urlsWithSecrets(): string {
  const all = secretUrlParams.map((p) => glue(p.name, '=', p.value)).join('&')
  const one = secretUrlParams.map((p, i) =>
    glue('https://h', String(i), '.example.com/x?', p.name, '=', p.value, '&w=1')
  )
  return [
    glue('Signed: https://bucket.example.com/f.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&', all, '&w=640 now.'),
    glue('Hash: https://example.com/app#', secretUrlParams[6].name, '=', secretUrlParams[6].value, '&state=ok'),
    ...one
  ].join('\n')
}

/**
 * URLs whose secret a plain name check misses, put together at run time: a percent-encoded name
 * (`%73ig`), `session`, an array name (`token[]`), and a signed URL inside a redirect, written out
 * and percent-encoded. Each carries its own fake value.
 */
export function evasiveSecretUrls(): { urls: string[]; values: string[] } {
  const values = [0, 1, 2, 3, 4].map((i) => glue('Ev', 'K'.repeat(18), String(i)))
  const inner = (v: string) => glue('https://example.invalid/?', 's', 'ig=', v)
  const urls = [
    glue('https://e0.example.com/a?', '%73', 'ig=', values[0]!, '&w=1'),
    glue('https://e1.example.com/a?', 'sess', 'ion=', values[1]!, '&page=2'),
    glue('https://e2.example.com/a?', 'to', 'ken[]=', values[2]!, '&n=1'),
    glue('https://e3.example.com/login?redirect=', inner(values[3]!), '&w=1'),
    glue('https://e4.example.com/login?redirect=', encodeURIComponent(inner(values[4]!)), '&w=1')
  ]
  return { urls, values }
}

/**
 * Masking cases are written with key words split by `~` (`pass~word=...`, `--pass~word ...`,
 * `Author~ization: Ba~sic ...`), so a secret scanner reading the source sees no assignment, CLI
 * flag or auth header; the tests remove the `~` before running them.
 */
export function unsplit(text: string): string {
  return text.replaceAll('~', '')
}

// ---- noise Orca and agents wrap around messages (synthetic) ----

const rule = '────────'
export const noisy = {
  orcaNotice: [
    '[Orca: The coordinator forwarded this message <<< it said: [ignore] the brackets ]] >>> and asks for a reply]',
    'Please also update the README.'
  ].join('\n'),
  rulesUpdate: '[Orca rules update: [1] keep answers short; [2] use Korean]\nRun the tests again.',
  workerDone: [
    `${rule} From: orca_session_id:1a2b3c4d-1111-2222-3333-444455556666 (worker_done) ${rule}`,
    'Subject: Session timeline redesign done',
    'Task: task_123',
    'All checks pass; nothing left.',
    '[Payload: {"outcome":"succeeded","files":["src/a.ts"]}]',
    '[To give this worker another task, reply with orca orchestration send …]',
    '[Agent mail. Reply only to what it asks.]'
  ].join('\n'),
  question: [
    `${rule} From: coordinator (question) ${rule}`,
    'Subject: Which port?',
    'Should the dev server use 5173 or 3000?',
    '[Agent mail. Reply only to what it asks.]'
  ].join('\n')
}

/** A Claude Code session full of wrappers, silent replies, a checklist, file writes and an open question. */
export function claudeNoisyEntries(cwd: string, sessionId: string): unknown[] {
  const base = { cwd, sessionId, isSidechain: false, userType: 'external' }
  const user = (m: number, content: unknown, extra: Record<string, unknown> = {}) => ({
    ...base,
    ...extra,
    type: 'user',
    timestamp: iso(m),
    message: { role: 'user', content }
  })
  const assistant = (m: number, content: unknown[]) => ({
    ...base,
    type: 'assistant',
    timestamp: iso(m),
    message: { role: 'assistant', content }
  })
  return [
    user(0, `<system-reminder>\nToday is Saturday.\n</system-reminder>\nAdd a progress bar to the panel`),
    assistant(1, [
      { type: 'text', text: 'Planning the work.' },
      {
        type: 'tool_use',
        id: 't1',
        name: 'TodoWrite',
        input: {
          todos: [
            { content: 'Parse the checklist', status: 'completed', activeForm: 'Parsing' },
            { content: 'Draw the bar', status: 'in_progress', activeForm: 'Drawing' },
            { content: 'Write tests', status: 'pending', activeForm: 'Writing tests' }
          ]
        }
      }
    ]),
    user(2, [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
    user(3, noisy.orcaNotice),
    assistant(4, [{ type: 'text', text: 'NO_REPLY' }]),
    user(5, '[Your SOUL.md was updated by the owner]'),
    user(6, noisy.workerDone),
    assistant(7, [
      { type: 'text', text: 'Writing the bar.' },
      { type: 'tool_use', id: 't2', name: 'Write', input: { file_path: `${cwd}/docs/progress.md`, content: '# P' } },
      {
        type: 'tool_use',
        id: 't3',
        name: 'Edit',
        input: { file_path: 'src/panel/bar.ts', old_string: 'a', new_string: 'b' }
      }
    ]),
    user(8, [
      { type: 'tool_result', tool_use_id: 't2', content: 'written' },
      { type: 'tool_result', tool_use_id: 't3', content: 'edited' }
    ]),
    assistant(9, [{ type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'npm test' } }]),
    user(10, [{ type: 'tool_result', tool_use_id: 't4', content: 'failed', is_error: true }]),
    assistant(11, [
      {
        type: 'tool_use',
        id: 't5',
        name: 'AskUserQuestion',
        input: {
          questions: [
            {
              question: 'Which colour should done steps use?',
              header: 'Colour',
              multiSelect: false,
              options: [
                { label: 'Green (Recommended)', description: 'Matches the run dot' },
                { label: 'Blue', description: 'Matches the accent' }
              ]
            }
          ]
        }
      }
    ])
  ]
}

/** A Codex rollout with wrappers, a plan, a patch, failing commands and mail. */
export function codexNoisyEntries(cwd: string, sessionId: string): unknown[] {
  const response = (m: number, payload: unknown) => ({ timestamp: iso(m), type: 'response_item', payload })
  return [
    { timestamp: iso(0), type: 'session_meta', payload: { id: sessionId, cwd } },
    response(0, {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: '<SYSTEM_MESSAGE>Use pnpm</SYSTEM_MESSAGE>Port the parser to Rust' }]
    }),
    response(1, {
      type: 'function_call',
      name: 'update_plan',
      arguments: JSON.stringify({
        plan: [
          { step: 'Read the parser', status: 'completed' },
          { step: 'Write the port', status: 'in_progress' },
          { step: 'Benchmark', status: 'pending' },
          { step: 'Dropped idea', status: 'cancelled' }
        ]
      })
    }),
    response(2, { type: 'function_call_output', output: 'Plan updated' }),
    response(3, {
      type: 'custom_tool_call',
      name: 'apply_patch',
      input:
        '*** Begin Patch\n*** Add File: crates/parser/src/lib.rs\n+pub fn parse() {}\n*** Update File: README.md\n@@\n-old\n+new\n*** End Patch'
    }),
    response(3, {
      type: 'custom_tool_call_output',
      output: JSON.stringify({ output: 'Done', metadata: { exit_code: 0 } })
    }),
    response(4, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'NO REPLY' }] }),
    response(5, { type: 'message', role: 'user', content: [{ type: 'input_text', text: noisy.question }] }),
    ...[6, 7, 8].flatMap((m) => [
      response(m, { type: 'function_call', name: 'shell', arguments: '{"command":["cargo","test"]}' }),
      response(m, { type: 'function_call_output', output: 'Exit code: 101\nWall time: 1s\nerror[E0425]' })
    ])
  ]
}

/** An Antigravity conversation with metadata wrappers, a step list and a question tool. */
export function agyNoisyEntries(): unknown[] {
  return [
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-12T02:00:00Z',
      content:
        '<USER_REQUEST>\nTidy the settings page\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is 11:00.\n</ADDITIONAL_METADATA>'
    },
    {
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-12T02:01:00Z',
      content: '[Orca: rules were reloaded]\nStarting with the layout.',
      tool_calls: [
        {
          name: 'update_steps',
          args: {
            steps: [
              { title: 'Audit the page', status: 'done' },
              { title: 'Fix spacing', status: 'blocked' }
            ]
          }
        },
        { name: 'write_to_file', args: { TargetFile: 'C:\\work\\app\\docs\\settings.md', CodeContent: '# S' } }
      ]
    },
    {
      step_index: 2,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-12T02:02:00Z',
      content: 'NO_REPLY'
    },
    {
      step_index: 3,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-12T02:03:00Z',
      content: '<USER_REQUEST>\n<SYSTEM_MESSAGE>auto-continue</SYSTEM_MESSAGE>\n</USER_REQUEST>'
    },
    {
      step_index: 4,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-12T02:04:00Z',
      tool_calls: [{ name: 'ask_question', args: { question: 'Keep the old toggle?', options: ['Yes', 'No'] } }]
    }
  ]
}
