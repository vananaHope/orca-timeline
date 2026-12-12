// Claude Code transcripts: ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
import { existsSync, readdirSync, statSync } from 'node:fs'
import { stripInjected } from '../extract.ts'
import { belongsToWorkspace, claudeProjectDirName, pathApi, type LocalEnv } from '../paths.ts'
import {
  asRecord,
  asString,
  contentText,
  jsonText,
  parseJsonlText,
  parseTranscriptFile,
  readRange,
  toMs,
  TurnBuilder,
  type ParsedTranscript
} from './builder.ts'

/** Tools whose call means Claude asked the person, or waits on them to approve. */
const ASK_TOOLS = new Set(['AskUserQuestion'])
const WAIT_TOOLS = new Set(['ExitPlanMode'])

/** User text that Claude Code writes itself rather than the person typing it. */
function isSyntheticPrompt(text: string): boolean {
  return /^\s*(<command-(name|message|args)>|<local-command-|Caveat: The messages below|\[Request interrupted)/.test(
    text
  )
}

export function parseClaudeEntries(entries: readonly Record<string, unknown>[], sessionId: string): ParsedTranscript {
  const builder = new TurnBuilder('claude')
  let title: string | null = null
  let cwd: string | null = null
  for (const entry of entries) {
    const type = asString(entry.type)
    if (type === 'ai-title' || type === 'summary') {
      title = asString(entry.aiTitle) ?? asString(entry.summary) ?? title
      continue
    }
    if (type !== 'user' && type !== 'assistant') continue
    if (entry.isSidechain === true || entry.isMeta === true) continue
    cwd ??= asString(entry.cwd)
    const at = toMs(entry.timestamp) ?? 0
    const message = asRecord(entry.message)
    if (!message) continue
    const content = message.content
    if (type === 'user') {
      if (typeof content === 'string') {
        const text = stripInjected(content)
        if (!isSyntheticPrompt(text)) builder.user(text, at, content)
        continue
      }
      if (!Array.isArray(content)) continue
      const texts: string[] = []
      const results = content.filter((block) => asRecord(block)?.type === 'tool_result').length
      for (const block of content) {
        const record = asRecord(block)
        if (!record) continue
        if (record.type === 'tool_result') {
          // `toolUseResult` describes the entry's one result; with several it names none of them for sure.
          const output =
            results === 1 && entry.toolUseResult !== undefined ? [entry.toolUseResult, record.content] : record.content
          // A result that names no call settles the oldest call that named none either, so a failed
          // Write without an id never counts as written.
          const callId = asString(record.tool_use_id)
          const failed = record.is_error === true || /^\s*<tool_use_error>/.test(contentText(record.content))
          builder.toolResult(at, !failed, { callId, output, inOrder: !callId })
          builder.toolText(jsonText(record.content), at)
        } else if (record.type === 'text') texts.push(asString(record.text) ?? '')
      }
      const text = stripInjected(texts.join('\n'))
      if (text && !isSyntheticPrompt(text)) builder.user(text, at, texts.join('\n'))
      if (entry.toolUseResult !== undefined) builder.toolText(jsonText(entry.toolUseResult), at)
      continue
    }
    if (!Array.isArray(content)) {
      builder.assistantText(contentText(content), at)
      continue
    }
    for (const block of content) {
      const record = asRecord(block)
      if (!record) continue
      if (record.type === 'text') builder.assistantText(asString(record.text) ?? '', at)
      else if (record.type === 'tool_use') {
        const name = asString(record.name) ?? 'tool'
        builder.tool(name, at, {
          asks: ASK_TOOLS.has(name),
          waits: WAIT_TOOLS.has(name),
          input: record.input,
          callId: asString(record.id)
        })
        builder.toolText(jsonText(record.input), at)
      }
    }
  }
  return builder.finish({ sessionId, cwd, title })
}

export function parseClaudeFile(file: string): ParsedTranscript {
  const sessionId = pathApi(process.platform)
    .basename(file)
    .replace(/\.jsonl$/i, '')
  return parseTranscriptFile(file, (entries) => parseClaudeEntries(entries, sessionId))
}

export type TranscriptFile = {
  agent: 'claude' | 'codex' | 'antigravity'
  sessionId: string
  file: string
  mtime: number
}

function claudeProjectsDir(env: LocalEnv): string {
  return pathApi(env.platform).join(env.home, '.claude', 'projects')
}

/** The recorded cwd of a transcript, read from its first lines. */
export function claudeTranscriptCwd(file: string): string | null {
  const head = readRange(file, 0, 256 * 1024)
  for (const entry of parseJsonlText(head)) {
    const cwd = asString(entry.cwd)
    if (cwd) return cwd
  }
  return null
}

/** Claude transcripts recorded in `workspacePath`, newest first. A session must record that exact cwd. */
export function findClaudeTranscripts(env: LocalEnv, workspacePath: string, limit = 40): TranscriptFile[] {
  const path = pathApi(env.platform)
  const root = claudeProjectsDir(env)
  if (!existsSync(root)) return []
  const wanted = claudeProjectDirName(workspacePath).toLowerCase()
  const dirs = readdirSync(root).filter((name) => name.toLowerCase() === wanted)
  const files: TranscriptFile[] = []
  for (const dir of dirs) {
    const full = path.join(root, dir)
    for (const name of readdirSync(full)) {
      if (!name.endsWith('.jsonl')) continue
      const file = path.join(full, name)
      try {
        files.push({ agent: 'claude', sessionId: name.slice(0, -6), file, mtime: statSync(file).mtimeMs })
      } catch {
        // removed while listing
      }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime)
  return files
    .slice(0, limit * 2)
    .filter((entry) => {
      const cwd = claudeTranscriptCwd(entry.file)
      return cwd !== null && belongsToWorkspace(cwd, workspacePath, env.platform)
    })
    .slice(0, limit)
}
