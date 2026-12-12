// Synthetic transcripts and folders for the tests. Nothing here comes from a real session.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

/**
 * Masking cases are written with key words split by `~` (`pass~word=...`, `--pass~word ...`,
 * `Author~ization: Ba~sic ...`), so a secret scanner reading the source sees no assignment, CLI
 * flag or auth header; the tests remove the `~` before running them.
 */
export function unsplit(text: string): string {
  return text.replaceAll('~', '')
}
