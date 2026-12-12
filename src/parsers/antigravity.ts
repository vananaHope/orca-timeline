// Antigravity transcripts that Orca's Antigravity integration keeps:
// <orca data>/agy-sessions/<hash>/brain/<conversationId>/.system_generated/logs/transcript.jsonl
// The workspace folders of each conversation are in <hash>/jetbox_summaries_proto.pb (protobuf).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { stripInjected } from '../extract.ts'
import { belongsToWorkspace, isBotPath, pathApi, type LocalEnv } from '../paths.ts'
import {
  asRecord,
  asString,
  jsonText,
  parseTranscriptFile,
  toMs,
  TurnBuilder,
  type ParsedTranscript
} from './builder.ts'
import type { TranscriptFile } from './claude.ts'

const ASK_TOOLS = /(^|_)(ask|question|notify_user|request_user)/i

/** The folders Orca's data may live in, Windows first, then macOS and Linux. */
export function agySessionRoots(env: LocalEnv): string[] {
  const path = pathApi(env.platform)
  if (env.platform === 'win32')
    return [path.join(env.appData ?? path.join(env.home, 'AppData', 'Roaming'), 'orca', 'agy-sessions')]
  if (env.platform === 'darwin') return [path.join(env.home, 'Library', 'Application Support', 'orca', 'agy-sessions')]
  return [path.join(env.home, '.config', 'orca', 'agy-sessions'), path.join(env.home, '.orca', 'agy-sessions')]
}

function userRequest(text: string): string {
  const m = /<USER_REQUEST>([\s\S]*?)(<\/USER_REQUEST>|$)/.exec(text)
  return stripInjected(m ? m[1]! : text)
}

export function parseAntigravityEntries(
  entries: readonly Record<string, unknown>[],
  sessionId: string,
  meta: { title?: string | null; workspaces?: string[] } = {}
): ParsedTranscript {
  const builder = new TurnBuilder('antigravity')
  for (const entry of entries) {
    const type = asString(entry.type)
    const at = toMs(entry.created_at) ?? 0
    if (type === 'USER_INPUT') {
      const source = asString(entry.source)
      if (source && source !== 'USER_EXPLICIT' && source !== 'USER') continue
      const raw = asString(entry.content) ?? ''
      builder.user(userRequest(raw), at, raw)
    } else if (type === 'PLANNER_RESPONSE') {
      const content = asString(entry.content)
      if (content) builder.assistantText(content, at)
      const calls = Array.isArray(entry.tool_calls) ? entry.tool_calls : []
      for (const call of calls) {
        const record = asRecord(call)
        const name = asString(record?.name) ?? 'tool'
        // Steps that follow name no call, so calls are settled in order rather than by id.
        builder.tool(name, at, { asks: ASK_TOOLS.test(name), input: record?.args })
        builder.toolText(jsonText(record?.args), at)
      }
    } else {
      // A step's own status: a failed one counts toward a run of failures. An answer comes as USER_INPUT.
      const status = asString(entry.status)
      // Steps name no call: each settles the oldest call still waiting (a failed write lists no file).
      if (status) builder.toolResult(at, !/ERROR|FAIL/i.test(status), { closesQuestion: false, inOrder: true })
      builder.toolText(asString(entry.content) ?? '', at)
      if (Array.isArray(entry.media)) builder.toolText(jsonText(entry.media), at)
    }
  }
  const workspaces = meta.workspaces ?? []
  return builder.finish({ sessionId, cwd: workspaces[0] ?? null, title: meta.title ?? null, workspaces })
}

// ---- protobuf: just enough of the wire format to pull out strings ----

type PbNode = { strings: string[]; children: PbNode[] }

function readVarint(buf: Uint8Array, pos: number): [number, number] | null {
  let result = 0
  let shift = 0
  while (pos < buf.length && shift < 64) {
    const byte = buf[pos++]!
    result += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) return [result, pos]
    shift += 7
  }
  return null
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

function decodeString(bytes: Uint8Array): string | null {
  try {
    const text = utf8.decode(bytes)
    return /^[^\u0000-\u0008\u000e-\u001f]*$/.test(text) ? text : null
  } catch {
    return null
  }
}

/** Decodes a protobuf message into its strings and nested messages; null when the bytes are not one. */
export function decodeProtobuf(buf: Uint8Array, depth = 0): PbNode | null {
  const node: PbNode = { strings: [], children: [] }
  let pos = 0
  while (pos < buf.length) {
    const key = readVarint(buf, pos)
    if (!key) return null
    pos = key[1]
    const wire = key[0] % 8
    const field = Math.floor(key[0] / 8)
    if (field === 0) return null
    if (wire === 0) {
      const v = readVarint(buf, pos)
      if (!v) return null
      pos = v[1]
    } else if (wire === 1) pos += 8
    else if (wire === 5) pos += 4
    else if (wire === 2) {
      const len = readVarint(buf, pos)
      if (!len) return null
      pos = len[1]
      const end = pos + len[0]
      if (end > buf.length) return null
      const bytes = buf.subarray(pos, end)
      pos = end
      const child = depth < 12 && bytes.length > 1 ? decodeProtobuf(bytes, depth + 1) : null
      const text = decodeString(bytes)
      // A short printable run is a string even when it also happens to parse as a message.
      if (text !== null && (child === null || /^[\x20-\x7e -￿]+$/.test(text))) node.strings.push(text)
      else if (child) node.children.push(child)
    } else return null
    if (pos > buf.length) return null
  }
  return node
}

function allStrings(node: PbNode): string[] {
  return [...node.strings, ...node.children.flatMap(allStrings)]
}

/** For each conversation id, the workspace folders (`file:///` URIs) its summary entry names, in order. */
export function conversationWorkspaces(pb: Uint8Array, conversationIds: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const root = decodeProtobuf(pb)
  if (!root) return out
  const entries = root.children.length ? root.children : [root]
  for (const entry of entries) {
    const strings = allStrings(entry)
    for (const id of conversationIds) {
      if (!strings.includes(id) || out.has(id)) continue
      const uris = strings.filter((s) => /^file:\/\/\//i.test(s))
      out.set(id, [...new Set(uris)])
    }
  }
  return out
}

/** `title:"…"` from an annotations `.pbtxt`, with protobuf text escapes (octal UTF-8 bytes) decoded. */
export function readPbtxtTitle(text: string): string | null {
  const m = /title:\s*"((?:[^"\\]|\\.)*)"/.exec(text)
  if (!m) return null
  const bytes: number[] = []
  const raw = m[1]!
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const next = raw[i + 1] ?? ''
    const octal = /^[0-7]{1,3}/.exec(raw.slice(i + 1))
    if (octal) {
      bytes.push(parseInt(octal[0], 8))
      i += octal[0].length
    } else {
      const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', "'": "'", '\\': '\\' }
      bytes.push(...Buffer.from(map[next] ?? next, 'utf8'))
      i += 1
    }
  }
  return Buffer.from(bytes).toString('utf8').trim() || null
}

export type AntigravityConversation = TranscriptFile & { workspaces: string[]; title: string | null }

/** Every Antigravity conversation with a transcript, with the workspace folders it names. */
export function listAntigravityConversations(env: LocalEnv): AntigravityConversation[] {
  const path = pathApi(env.platform)
  const out: AntigravityConversation[] = []
  for (const root of agySessionRoots(env)) {
    if (!existsSync(root)) continue
    for (const hash of readdirSync(root)) {
      const base = path.join(root, hash)
      const brain = path.join(base, 'brain')
      if (!existsSync(brain)) continue
      let ids: string[]
      try {
        ids = readdirSync(brain)
      } catch {
        continue
      }
      let workspaces = new Map<string, string[]>()
      const pbFile = path.join(base, 'jetbox_summaries_proto.pb')
      if (existsSync(pbFile)) {
        try {
          workspaces = conversationWorkspaces(readFileSync(pbFile), ids)
        } catch {
          // unreadable summary: the conversation stays unmatched
        }
      }
      for (const id of ids) {
        const file = path.join(brain, id, '.system_generated', 'logs', 'transcript.jsonl')
        let mtime: number
        try {
          mtime = statSync(file).mtimeMs
        } catch {
          continue
        }
        let title: string | null = null
        const annotation = path.join(base, 'annotations', `${id}.pbtxt`)
        if (existsSync(annotation)) {
          try {
            title = readPbtxtTitle(readFileSync(annotation, 'utf8'))
          } catch {
            title = null
          }
        }
        out.push({ agent: 'antigravity', sessionId: id, file, mtime, workspaces: workspaces.get(id) ?? [], title })
      }
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime)
}

/**
 * Conversations of one workspace. The first folder a conversation names is its home: a bot-home
 * conversation (`~/.orca/bots/*`) only matches that bot home, even when it also names other folders.
 */
export function matchesAntigravityWorkspace(
  workspaces: readonly string[],
  workspacePath: string,
  platform: NodeJS.Platform
) {
  if (!workspaces.length) return false
  const home = workspaces[0]!
  if (isBotPath(home)) return belongsToWorkspace(home, workspacePath, platform)
  return workspaces.some((w) => !isBotPath(w) && belongsToWorkspace(w, workspacePath, platform))
}

export function findAntigravityTranscripts(
  env: LocalEnv,
  workspacePath: string,
  limit = 40
): AntigravityConversation[] {
  return listAntigravityConversations(env)
    .filter((c) => matchesAntigravityWorkspace(c.workspaces, workspacePath, env.platform))
    .slice(0, limit)
}

export function parseAntigravityFile(
  conversation: Pick<AntigravityConversation, 'file' | 'sessionId' | 'title' | 'workspaces'>
) {
  return parseTranscriptFile(conversation.file, (entries) =>
    parseAntigravityEntries(entries, conversation.sessionId, {
      title: conversation.title,
      workspaces: conversation.workspaces
    })
  )
}
