// Shared by the three parsers: reads JSONL, folds messages into turns, collects links and image paths.
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import {
  askedQuestion,
  fileTouches,
  progressEvent,
  ProgressTracker,
  type AskedQuestion,
  type FileTouch
} from '../activity.ts'
import { cleanMessage, isSilentReply } from '../clean.ts'
import {
  endsWithQuestion,
  findImagePaths,
  findReferences,
  LinkCollector,
  mergeReferences,
  preview
} from '../extract.ts'
import type { AgentKind, IssueRef, LinkRef, Progress, Turn } from '../protocol.ts'
import { redact } from '../redact.ts'

export type ParsedTranscript = {
  agent: AgentKind
  sessionId: string
  cwd: string | null
  /** Workspace folders the agent recorded besides `cwd` (Antigravity). */
  workspaces: string[]
  title: string | null
  firstPrompt: string | null
  turns: Turn[]
  links: LinkRef[]
  references: IssueRef[]
  imagePaths: { path: string; at: number }[]
  /** User prompts in the parsed range; a huge file's tail holds only its newest ones. */
  userPromptCount: number
  /** Epoch ms of each user prompt in the parsed range, oldest first (0 when unknown). */
  promptTimes: number[]
  startedAt: number | null
  updatedAt: number | null
  /** Only the file's tail was parsed (with its head for the first prompt). */
  truncated: boolean
  /** The file's size when parsed: it only grows while the session runs. */
  bytes: number
  /**
   * The byte offset the parsed turns start at: 0 for a whole file, else the start of the tail read.
   * The tail of a growing huge file slides, so turns parsed from different offsets are different lists.
   */
  tailStart: number
  /** The agent's newest to-do checklist, or null when it never kept one. */
  progress: Progress | null
  /** Files the agent's tools wrote or edited, newest touch per path, newest first, as the tools named them. */
  files: (FileTouch & { at: number })[]
  /** A question tool call nothing came after yet: the agent waits on the answer. */
  openQuestion: (AskedQuestion & { at: number }) | null
  /** Tool calls that failed in a row at the end of the parsed range. */
  failureStreak: number
  /** Time with activity: gaps between events count up to `ACTIVE_GAP_MS` each. */
  activeMs: number
}

/** A pause longer than this between two events counts as this much active time. */
export const ACTIVE_GAP_MS = 5 * 60 * 1000
/** Files a transcript keeps, newest first. */
export const MAX_FILES = 500
/** Files one turn lists. */
export const MAX_TURN_FILES = 12

/** Largest transcript the worker parses whole; bigger files are read from their tail. */
export const MAX_TRANSCRIPT_BYTES = 24 * 1024 * 1024
/** Bytes read from the start of a huge transcript, for its first prompt and start time. */
export const HEAD_BYTES = 2 * 1024 * 1024

/** A transcript's JSONL objects. A huge file gives its tail, plus its head (`head`) for the first prompt. */
export type TranscriptRead = {
  entries: Record<string, unknown>[]
  head: Record<string, unknown>[] | null
  size: number
  /** The byte offset of the first line in `entries`. */
  tailStart: number
}

export function readTranscript(file: string, maxBytes = MAX_TRANSCRIPT_BYTES, headBytes = HEAD_BYTES): TranscriptRead {
  const size = statSync(file).size
  if (size <= maxBytes) return { entries: parseJsonlText(readFileSync(file, 'utf8')), head: null, size, tailStart: 0 }
  const start = size - maxBytes
  const raw = readRange(file, start, maxBytes)
  // The first line of the range is cut: the tail starts after it.
  const cut = raw.indexOf('\n') + 1
  const tail = raw.slice(cut)
  const tailStart = start + Buffer.byteLength(raw.slice(0, cut), 'utf8')
  // The head is read in full even when the file is only a byte over the limit.
  const headText = readRange(file, 0, Math.min(headBytes, size))
  // The last line of the head may be cut; parseJsonlText skips it.
  return { entries: parseJsonlText(tail), head: parseJsonlText(headText), size, tailStart }
}

/**
 * Parses a transcript; for a huge file the tail gives the turns and the head keeps the first prompt,
 * the start time and the recorded cwd, which the tail alone would lose.
 */
export function parseTranscriptFile(
  file: string,
  parse: (entries: readonly Record<string, unknown>[]) => ParsedTranscript,
  maxBytes = MAX_TRANSCRIPT_BYTES,
  headBytes = HEAD_BYTES
): ParsedTranscript {
  const read = readTranscript(file, maxBytes, headBytes)
  const value = { ...parse(read.entries), bytes: read.size, tailStart: read.tailStart }
  if (!read.head) return value
  const head = parse(read.head)
  return {
    ...value,
    cwd: head.cwd ?? value.cwd,
    title: value.title ?? head.title,
    firstPrompt: head.firstPrompt ?? value.firstPrompt,
    startedAt: head.startedAt ?? value.startedAt,
    truncated: true
  }
}

export function parseJsonlText(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed[0] !== '{') continue
    try {
      const value = JSON.parse(trimmed) as unknown
      if (value && typeof value === 'object' && !Array.isArray(value)) out.push(value as Record<string, unknown>)
    } catch {
      // a line still being written
    }
  }
  return out
}

/** Reads `length` bytes from `start` as UTF-8. */
export function readRange(file: string, start: number, length: number): string {
  const fd = openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const read = readSync(fd, buffer, 0, length, Math.max(0, start))
    return buffer.subarray(0, read).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

/** The first line of a file, reading at most `limit` bytes. */
export function readFirstLine(file: string, limit = 512 * 1024): string {
  const head = readRange(file, 0, Math.min(limit, statSync(file).size))
  const end = head.indexOf('\n')
  return end === -1 ? head : head.slice(0, end)
}

export function toMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value
  if (typeof value === 'string' && value) {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? null : ms
  }
  return null
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Folds messages into turns: each user prompt is a turn; assistant messages until the next prompt are one turn. */
/** Tool names one turn lists; more are counted in a last `+N more` entry. */
export const MAX_TOOLS_PER_TURN = 32
/** Longest tool name kept. */
export const MAX_TOOL_NAME_CHARS = 64

export class TurnBuilder {
  readonly turns: Turn[] = []
  /** Turns begun per role and time, for ids that do not depend on how many turns came before. */
  private readonly idCounts = new Map<string, number>()
  private readonly links = new LinkCollector()
  private readonly refs: IssueRef[] = []
  private readonly images = new Map<string, number>()
  private current: (Turn & { texts: string[]; moreTools: number }) | null = null
  private readonly progress = new ProgressTracker()
  private readonly files = new Map<string, FileTouch & { at: number }>()
  private openQuestion: (AskedQuestion & { at: number }) | null = null
  private failureStreak = 0
  private lastActive: number | null = null
  private activeMs = 0
  userPromptCount = 0
  readonly promptTimes: number[] = []
  firstPrompt: string | null = null
  startedAt: number | null = null
  updatedAt: number | null = null

  private readonly agent: AgentKind

  constructor(agent: AgentKind) {
    this.agent = agent
  }

  /**
   * A turn's id from its role and start time (and a count when several share both): the same
   * turn has the same id whichever part of a huge transcript was parsed, so pages merge safely.
   */
  private nextId(role: Turn['role'], at: number): string {
    const key = `${role === 'user' ? 'u' : 'a'}${Math.round(at)}`
    const n = this.idCounts.get(key) ?? 0
    this.idCounts.set(key, n + 1)
    return n ? `${key}-${n}` : key
  }

  private touch(at: number) {
    if (this.startedAt === null || at < this.startedAt) this.startedAt = at
    if (this.updatedAt === null || at > this.updatedAt) this.updatedAt = at
    if (at > 0) {
      if (this.lastActive !== null && at > this.lastActive)
        this.activeMs += Math.min(at - this.lastActive, ACTIVE_GAP_MS)
      if (this.lastActive === null || at > this.lastActive) this.lastActive = at
    }
  }

  private flush() {
    if (!this.current) return
    const { texts, moreTools, ...turn } = this.current
    if (moreTools > 0) turn.tools.push(`+${moreTools} more`)
    // Secrets are masked before the text is cut short, so a cut never leaves part of one behind.
    const text = texts.length ? redact(texts[texts.length - 1]!) : ''
    turn.text = preview(text)
    if (turn.role === 'assistant' && !turn.state && text && endsWithQuestion(text)) turn.state = 'asked'
    if (turn.text || turn.tools.length) this.turns.push(turn)
    this.current = null
  }

  user(text: string, at: number) {
    // Injected blocks, Orca notices and mail boilerplate go: a turn of nothing else is no turn.
    const clean = cleanMessage(text)
    if (!clean) return
    this.openQuestion = null
    this.flush()
    this.touch(at)
    this.userPromptCount += 1
    this.promptTimes.push(at)
    if (this.firstPrompt === null) this.firstPrompt = preview(redact(clean), 2000)
    this.scan(clean, at)
    this.current = {
      id: this.nextId('user', at),
      role: 'user',
      agent: this.agent,
      at,
      text: '',
      tools: [],
      texts: [clean],
      moreTools: 0
    }
    this.flush()
  }

  private assistantTurn(at: number) {
    if (!this.current || this.current.role !== 'assistant') {
      this.flush()
      this.current = {
        id: this.nextId('assistant', at),
        role: 'assistant',
        agent: this.agent,
        at,
        text: '',
        tools: [],
        texts: [],
        moreTools: 0
      }
    }
    this.touch(at)
    return this.current
  }

  assistantText(text: string, at: number) {
    const clean = cleanMessage(text)
    // `NO_REPLY`: the agent chose to say nothing; a turn with only that is no turn.
    if (!clean || isSilentReply(clean)) return
    this.openQuestion = null
    // Each assistant message is its own turn; the tools it calls next belong to it.
    if (this.current?.role === 'assistant' && this.current.texts.length) this.flush()
    this.assistantTurn(at).texts.push(clean)
    this.scan(clean, at)
  }

  tool(name: string, at: number, opts: { asks?: boolean; waits?: boolean; input?: unknown } = {}) {
    const turn = this.assistantTurn(at)
    this.openQuestion = null
    if (opts.input !== undefined) this.activity(turn, name, opts.input, at, opts.asks === true)
    const clean = name.length > MAX_TOOL_NAME_CHARS ? `${name.slice(0, MAX_TOOL_NAME_CHARS - 1)}…` : name
    if (!turn.tools.includes(clean)) {
      if (turn.tools.length < MAX_TOOLS_PER_TURN) turn.tools.push(clean)
      else turn.moreTools += 1
    }
    if (opts.waits) turn.state = 'waiting'
    else if (opts.asks && turn.state !== 'waiting') turn.state = 'asked'
  }

  /** What a tool call's input says: checklist changes, files written, the question it asks. */
  private activity(turn: Turn, name: string, input: unknown, at: number, asks: boolean) {
    const progress = progressEvent(name, input)
    if (progress) this.progress.apply(progress, at)
    for (const file of fileTouches(name, input)) {
      this.files.delete(file.path)
      this.files.set(file.path, { ...file, at })
      if (file.kind === 'delete') continue
      const list = (turn.files ??= [])
      if (!list.includes(file.path) && list.length < MAX_TURN_FILES) list.push(file.path)
    }
    if (asks) {
      const question = askedQuestion(input)
      if (question) this.openQuestion = { ...question, at }
    }
  }

  /** A tool call ended: an answered question closes, and failures in a row are counted. */
  toolResult(at: number, ok: boolean, closesQuestion = true) {
    this.touch(at)
    if (closesQuestion) this.openQuestion = null
    this.failureStreak = ok ? 0 : this.failureStreak + 1
  }

  /** Tool input or output: image paths and GitHub links only (plain URLs there are mostly noise). */
  toolText(text: string, at: number) {
    if (!text) return
    this.touch(at)
    for (const path of findImagePaths(text)) if (!this.images.has(path)) this.images.set(path, at)
    for (const ref of findReferences(text)) if (ref.url) this.refs.push(ref)
    for (const m of text.matchAll(/\bhttps?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+\b/gi)) {
      this.links.add(m[0], at)
    }
  }

  private scan(text: string, at: number) {
    this.links.add(text, at)
    this.refs.push(...findReferences(text))
    for (const path of findImagePaths(text)) if (!this.images.has(path)) this.images.set(path, at)
  }

  finish(base: {
    sessionId: string
    cwd: string | null
    title: string | null
    workspaces?: string[]
  }): ParsedTranscript {
    this.flush()
    return {
      agent: this.agent,
      sessionId: base.sessionId,
      cwd: base.cwd,
      workspaces: base.workspaces ?? [],
      title: base.title,
      firstPrompt: this.firstPrompt,
      turns: this.turns,
      links: this.links.list(),
      references: mergeReferences(this.refs),
      imagePaths: [...this.images].map(([path, at]) => ({ path, at })),
      userPromptCount: this.userPromptCount,
      promptTimes: this.promptTimes,
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
      truncated: false,
      bytes: 0,
      tailStart: 0,
      progress: this.progress.snapshot(),
      files: [...this.files.values()].reverse().slice(0, MAX_FILES),
      openQuestion: this.openQuestion,
      failureStreak: this.failureStreak,
      activeMs: this.activeMs
    }
  }
}

/** Plain text of a content value: a string, or an array of `{ type, text }` blocks. */
export function contentText(
  content: unknown,
  types: readonly string[] = ['text', 'input_text', 'output_text']
): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      const record = asRecord(block)
      if (!record) return ''
      const type = asString(record.type)
      if (type && !types.includes(type) && type.toLowerCase() !== 'text') return ''
      return asString(record.text) ?? ''
    })
    .filter(Boolean)
    .join('\n')
}

/** Any JSON value flattened to its text, for scanning tool input and output. */
export function jsonText(value: unknown, limit = 200_000): string {
  if (typeof value === 'string') return value.slice(0, limit)
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value).slice(0, limit)
  } catch {
    return ''
  }
}
