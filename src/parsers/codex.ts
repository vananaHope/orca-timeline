// Codex transcripts: ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<sessionId>.jsonl, titled by ~/.codex/session_index.jsonl
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { stripInjected } from '../extract.ts'
import { belongsToWorkspace, pathApi, type LocalEnv } from '../paths.ts'
import {
  asRecord,
  asString,
  contentText,
  jsonText,
  MAX_PENDING_CALLS,
  parseJsonlText,
  readFirstLine,
  parseTranscriptFile,
  toMs,
  TurnBuilder,
  type ParsedTranscript
} from './builder.ts'
import type { TranscriptFile } from './claude.ts'

const ASK_TOOLS = /^(request_user_input|ask_user|ask_question)$/i

/** User messages Codex adds itself: AGENTS.md, environment context, user instructions. */
function isSyntheticUser(text: string): boolean {
  return /^\s*(# AGENTS\.md instructions|<environment_context>|<user_instructions>|<INSTRUCTIONS>|<turn_aborted>)/.test(
    text
  )
}

function itemText(content: unknown): string {
  return contentText(content, ['text', 'Text', 'input_text', 'output_text'])
}

type MessageSource = 'item' | 'event' | 'response'

/** Codex copies of one message from different sources arrive within this window of each other. */
const DUPLICATE_WINDOW_MS = 5 * 60 * 1000

/**
 * Codex writes each message up to three times: `item_completed` events (newer Codex),
 * `user_message`/`agent_message` events (older Codex) and `response_item` messages (both), and a
 * log can mix versions mid-session. Each message is kept once: a copy of the last kept message of
 * the same role, from another source, close in time and with no message of the other role in
 * between, is dropped; nothing is dropped file-wide.
 */
class MessageDeduper {
  private readonly last = new Map<'user' | 'assistant', { text: string; source: MessageSource; at: number }>()

  keep(role: 'user' | 'assistant', text: string, source: MessageSource, at: number): boolean {
    const flat = text.replace(/\s+/g, ' ').trim()
    const previous = this.last.get(role)
    if (
      previous &&
      previous.text === flat &&
      previous.source !== source &&
      Math.abs(at - previous.at) <= DUPLICATE_WINDOW_MS
    ) {
      return false
    }
    this.last.set(role, { text: flat, source, at })
    // Copies of a message come before the other side speaks: once it has, the same words are a new message.
    this.last.delete(role === 'user' ? 'assistant' : 'user')
    return true
  }
}

/**
 * What Codex writes back when a patch was not applied: verification failed, or the user turned
 * it down. Such an output wrote nothing, whatever exit code may come with it.
 */
const PATCH_FAILED_RE =
  /\bapply_patch verification failed\b|\bfailed to apply patch\b|\bpatch (?:was )?rejected\b|\b(?:rejected|declined|denied|aborted|cancell?ed) by (?:the )?user\b/i

/**
 * Whether a Codex tool output reports success: no failed patch, a JSON `metadata.exit_code`, an
 * `Exit code: N` line, or a status that is not a failure; anything else counts as success.
 */
export function codexOutputOk(output: unknown): boolean {
  if (typeof output === 'string' && PATCH_FAILED_RE.test(output)) return false
  let value: unknown = output
  if (typeof value === 'string' && value.trim().startsWith('{')) {
    try {
      value = JSON.parse(value)
    } catch {
      // plain text
    }
  }
  const record = asRecord(value)
  if (record) {
    if (typeof record.output === 'string' && PATCH_FAILED_RE.test(record.output)) return false
    const meta = asRecord(record.metadata)
    const code = meta?.exit_code ?? record.exit_code ?? record.exitCode
    if (typeof code === 'number') return code === 0
    if (typeof record.success === 'boolean') return record.success
    const status = asString(record.status)
    if (status) return !/fail|error|declin|reject|cancel|abort|denied/i.test(status)
    if (typeof record.output === 'string') return codexOutputOk(record.output)
    return true
  }
  const m = typeof value === 'string' ? /^(?:Exit code|Process exited with code):?\s*(-?\d+)/im.exec(value) : null
  return m ? Number(m[1]) === 0 : true
}

/** A failure said anywhere in a patch's output (outside the list of files it names). */
const PATCH_ERROR_RE =
  /\bfailed\b|\bfailure\b|\brejected\b|\berror\b|\bdenied\b|\bdeclined\b|\baborted\b|\bcancell?ed\b/i

/** What a patch that was applied says: `Success. Updated the following files:` (or `Done`). */
const PATCH_SUCCESS_RE = /^\s*(?:Success\. Updated the following files:?|Done\.?!?)\s*$/im

/** A status that reports an applied change. */
const PATCH_DONE_STATUS_RE = /^(?:completed|complete|success|succeeded|ok|applied|done)$/i

/**
 * Whether an `apply_patch` output (or a Codex `FileChange` status) shows the patch was applied: only
 * with evidence of success (exit code 0, `success: true`, a done status, or Codex's success line)
 * and no failure said in it. The list of files a success names (`M src/a.ts`) is not read for
 * failure words. Without evidence, the patch counts as not applied: its files are not the session's.
 */
export function codexPatchOk(output: unknown): boolean {
  let value: unknown = output
  if (typeof value === 'string' && value.trim().startsWith('{')) {
    try {
      value = JSON.parse(value)
    } catch {
      // plain text
    }
  }
  const record = asRecord(value)
  const text = typeof value === 'string' ? value : typeof record?.output === 'string' ? record.output : ''
  const said = text
    .split('\n')
    .filter((line) => !/^\s*[AMDR] \S/.test(line))
    .join('\n')
  if (PATCH_FAILED_RE.test(text) || PATCH_ERROR_RE.test(said)) return false
  const meta = asRecord(record?.metadata)
  const code = meta?.exit_code ?? record?.exit_code ?? record?.exitCode
  if (typeof code === 'number' && code !== 0) return false
  if (record?.success === false) return false
  const status = asString(record?.status)
  if (status && !PATCH_DONE_STATUS_RE.test(status)) return false
  const exit = /^(?:Exit code|Process exited with code):?\s*(-?\d+)/im.exec(text)
  if (exit && Number(exit[1]) !== 0) return false
  return (
    code === 0 ||
    record?.success === true ||
    !!status ||
    (exit !== null && Number(exit[1]) === 0) ||
    PATCH_SUCCESS_RE.test(text)
  )
}

let itemCalls = 0

/** A completed item's own id, or one made up for it: its call and result come together. */
function itemCallId(item: Record<string, unknown>, at: number): string {
  return asString(item.id) ?? `item:${at}:${++itemCalls}`
}

/** Codex's shell tool names, folded into one so a turn lists `shell` once whichever source named it. */
function toolName(name: string): string {
  return /^(shell|exec_command|shell_command|local_shell|container\.exec)$/i.test(name) ? 'shell' : name
}

export function parseCodexEntries(
  entries: readonly Record<string, unknown>[],
  fallbackId: string,
  title: string | null = null
): ParsedTranscript {
  const builder = new TurnBuilder('codex')
  /** `apply_patch` calls waiting for their output, by call id; and, in order, whether each call with no id was one. */
  const patchCalls = new Set<string>()
  const unnamedPatches: boolean[] = []
  const messages = new MessageDeduper()
  let sessionId = fallbackId
  let cwd: string | null = null
  const user = (text: string, source: MessageSource, at: number) => {
    if (isSyntheticUser(text)) return
    const clean = stripInjected(text)
    if (!clean || isSyntheticUser(clean)) return
    if (messages.keep('user', clean, source, at)) builder.user(clean, at, text)
  }
  const assistant = (text: string, source: MessageSource, at: number) => {
    if (!text.trim()) return
    if (messages.keep('assistant', text, source, at)) builder.assistantText(text, at)
  }
  for (const entry of entries) {
    const type = asString(entry.type)
    const payload = asRecord(entry.payload)
    if (!payload) continue
    const at = toMs(entry.timestamp) ?? toMs(payload.timestamp) ?? 0
    if (type === 'session_meta') {
      sessionId = asString(payload.id) ?? asString(payload.session_id) ?? sessionId
      cwd ??= asString(payload.cwd)
      continue
    }
    if (type === 'turn_context') {
      cwd ??= asString(payload.cwd)
      continue
    }
    const payloadType = asString(payload.type)
    if (type === 'event_msg' && payloadType === 'item_completed') {
      const item = asRecord(payload.item)
      if (!item) continue
      const itemType = asString(item.type)
      if (itemType === 'UserMessage') user(itemText(item.content), 'item', at)
      else if (itemType === 'AgentMessage') assistant(itemText(item.content), 'item', at)
      else if (itemType === 'CommandExecution') {
        const callId = itemCallId(item, at)
        builder.tool('shell', at, { callId })
        builder.toolResult(at, codexOutputOk(item), { callId })
        builder.toolText(jsonText(item), at)
      } else if (itemType === 'FileChange') {
        // A completed item carries its own outcome: a failed or declined patch wrote nothing.
        const callId = itemCallId(item, at)
        builder.tool('apply_patch', at, { input: item, callId })
        builder.toolResult(at, codexPatchOk({ status: item.status }), { callId })
        builder.toolText(jsonText(item), at)
      } else if (itemType === 'TodoList' || itemType === 'Plan') {
        builder.tool('update_plan', at, { input: { items: item.items ?? item.plan ?? item.steps } })
      } else if (itemType === 'Extension' || itemType === 'McpToolCall' || itemType === 'WebSearch') {
        builder.tool(asString(item.kind) ?? itemType, at)
        builder.toolText(jsonText(item), at)
      }
      continue
    }
    if (type === 'event_msg') {
      if (payloadType === 'user_message') user(asString(payload.message) ?? '', 'event', at)
      else if (payloadType === 'agent_message') assistant(asString(payload.message) ?? '', 'event', at)
      continue
    }
    if (type !== 'response_item') continue
    if (payloadType === 'message') {
      const role = asString(payload.role)
      const text = itemText(payload.content)
      if (role === 'user') user(text, 'response', at)
      else if (role === 'assistant') assistant(text, 'response', at)
    } else if (payloadType === 'function_call' || payloadType === 'custom_tool_call') {
      const name = asString(payload.name) ?? 'tool'
      const input = payload.arguments ?? payload.input
      const callId = asString(payload.call_id)
      const patch = /^apply_patch$/i.test(name)
      // Kept as long as the builder keeps the calls they stand for.
      if (callId) {
        if (patch) patchCalls.add(callId)
        if (patchCalls.size > MAX_PENDING_CALLS) patchCalls.delete(patchCalls.values().next().value!)
      } else {
        unnamedPatches.push(patch)
        if (unnamedPatches.length > MAX_PENDING_CALLS) unnamedPatches.shift()
      }
      builder.tool(toolName(name), at, { asks: ASK_TOOLS.test(name), input, callId })
      builder.toolText(jsonText(input), at)
    } else if (payloadType === 'function_call_output' || payloadType === 'custom_tool_call_output') {
      // An output that names no call settles the oldest call that named none either.
      const callId = asString(payload.call_id)
      const patch = callId ? patchCalls.delete(callId) : (unnamedPatches.shift() ?? false)
      // A patch's files count only with evidence it was applied; other tools fail only when they say so.
      const ok = patch ? codexPatchOk(payload.output) : codexOutputOk(payload.output)
      builder.toolResult(at, ok, { callId, output: payload.output, inOrder: !callId })
      builder.toolText(jsonText(payload.output), at)
    }
  }
  return builder.finish({ sessionId, cwd, title })
}

export function codexSessionIdFromName(fileName: string): string {
  const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(fileName)
  return m ? m[1]! : fileName.replace(/\.jsonl$/i, '')
}

export function parseCodexFile(file: string, title: string | null = null): ParsedTranscript {
  const name = pathApi(process.platform).basename(file)
  return parseTranscriptFile(file, (entries) => parseCodexEntries(entries, codexSessionIdFromName(name), title))
}

/** Thread names from `session_index.jsonl` (the last entry per id wins). */
export function readCodexTitles(env: LocalEnv): Map<string, string> {
  const file = pathApi(env.platform).join(env.home, '.codex', 'session_index.jsonl')
  const titles = new Map<string, string>()
  if (!existsSync(file)) return titles
  for (const entry of parseJsonlText(readFileSync(file, 'utf8'))) {
    const id = asString(entry.id)
    const name = asString(entry.thread_name)
    if (id && name) titles.set(id, name)
  }
  return titles
}

/** Every rollout file under ~/.codex/sessions, newest first by name (names start with their time). */
export function listCodexFiles(env: LocalEnv, limit = 400): string[] {
  const path = pathApi(env.platform)
  const root = path.join(env.home, '.codex', 'sessions')
  if (!existsSync(root)) return []
  const out: string[] = []
  const walk = (dir: string, depth: number) => {
    let names: string[]
    try {
      names = readdirSync(dir).sort().reverse()
    } catch {
      return
    }
    for (const name of names) {
      if (out.length >= limit) return
      const full = path.join(dir, name)
      if (name.endsWith('.jsonl')) out.push(full)
      else if (depth < 4 && !name.includes('.')) walk(full, depth + 1)
    }
  }
  walk(root, 0)
  return out
}

const cwdCache = new Map<string, string | null>()

/** The cwd a rollout recorded in its `session_meta` line; cached, a rollout's cwd never changes. */
export function codexFileCwd(file: string): string | null {
  if (cwdCache.has(file)) return cwdCache.get(file)!
  let cwd: string | null = null
  try {
    const first = parseJsonlText(readFirstLine(file))[0]
    const payload = asRecord(first?.payload)
    cwd = asString(payload?.cwd)
  } catch {
    cwd = null
  }
  cwdCache.set(file, cwd)
  return cwd
}

/** Codex rollouts whose `session_meta` cwd is the workspace, newest first. */
export function findCodexTranscripts(env: LocalEnv, workspacePath: string, limit = 40): TranscriptFile[] {
  const out: TranscriptFile[] = []
  for (const file of listCodexFiles(env)) {
    const cwd = codexFileCwd(file)
    if (!cwd || !belongsToWorkspace(cwd, workspacePath, env.platform)) continue
    let mtime = 0
    try {
      mtime = statSync(file).mtimeMs
    } catch {
      continue
    }
    out.push({ agent: 'codex', sessionId: codexSessionIdFromName(pathApi(env.platform).basename(file)), file, mtime })
    if (out.length >= limit) break
  }
  return out.sort((a, b) => b.mtime - a.mtime)
}
