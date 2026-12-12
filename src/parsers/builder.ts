// Shared by the three parsers: reads JSONL, folds messages into turns, collects links and image paths.
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import {
  askedQuestion,
  createdTaskId,
  fileTouches,
  progressEvent,
  ProgressTracker,
  type AskedQuestion,
  type FileTouch
} from '../activity.ts'
import { cleanMessage, isSilentReply, soloWorkerDone } from '../clean.ts'
import {
  endsWithQuestion,
  findImagePaths,
  findReferences,
  keepLines,
  LinkCollector,
  mergeReferences,
  preview
} from '../extract.ts'
import type { AgentKind, IssueRef, LinkRef, Progress, Turn } from '../protocol.ts'
import { redact } from '../redact.ts'

/** A dispatch a prompt handed the session, when, and the worker's own Orca session (`orca_session_id:…`). */
export type DispatchMark = { id: string; at: number; terminal?: string }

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
  /**
   * Images the session mentioned, one entry per mention time (oldest first for each path): a
   * worker session reused for another dispatch that saves to the same path again keeps both.
   */
  imagePaths: { path: string; at: number }[]
  /**
   * The Orca dispatches this session was given, from the worker preamble of its prompts
   * (`--dispatch-id ctx_…`), oldest first: which part of a worker's transcript is which dispatch.
   */
  dispatches?: DispatchMark[]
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
/** Tool calls kept waiting on their result at most; the oldest is forgotten past it. */
export const MAX_PENDING_CALLS = 500

/** A tool call whose result has not come yet. */
type PendingCall = { turnId: string; at: number; files: FileTouch[]; creates: boolean; unnamed: boolean }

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
    dispatches: [...(head.dispatches ?? []), ...(value.dispatches ?? [])]
      .filter((d, i, all) => all.findIndex((o) => o.id === d.id && o.at === d.at) === i)
      .sort((a, b) => a.at - b.at)
      .slice(-MAX_DISPATCHES),
    truncated: true
  }
}

const MAX_DISPATCHES = 50
/** Image paths a transcript keeps, and the mention times it keeps for each. */
const MAX_IMAGES = 2000
const MAX_IMAGE_MENTIONS = 20
const ID = 'ctx_[\\w-]{1,64}'
const TASK = 'task_[\\w-]{1,64}'
/** Where Orca's worker preamble opens a prompt: its first lines, before the task. */
const PREAMBLE_HEAD_CHARS = 600
/** Blocks an agent injects ahead of a prompt (`<system-reminder>…</system-reminder>`). */
const LEADING_BLOCKS_RE = /^(?:\s*<([\w-]{1,40})(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>)+/
const PREAMBLE_OPENING_RE = /^You are working inside Orca, a multi-agent IDE\. You are a dispatched worker\.$/m
const PREAMBLE_TASK_RE = new RegExp(`^Your task ID is: (${TASK})[ \\t]*$`, 'm')

/** Orca's worker preamble ends at this line; the task follows it. */
const PREAMBLE_TASK_MARKER_RE = /^=== TASK ===[ \t]*$/m
/** How far into a prompt the preamble's header (everything before `=== TASK ===`) may reach. */
const PREAMBLE_HEADER_CHARS = 8000
const PREAMBLE_SESSION_RE = /^Your Orca session ID is: (orca_session_id:[\w-]{1,100})[ \t]*$/m

/** What Orca's worker preamble hands a session: its dispatch, its task, and its own Orca session (terminal). */
export type WorkerPreamble = { dispatchId: string; taskId: string; session: string | null }

/**
 * Orca's worker preamble, when a prompt opens with it. Only its header counts, the part before
 * the `=== TASK ===` line: the opening line at the very start of the prompt, the `Your task ID is:`
 * line, and the `orca orchestration` command lines giving that same task and one `--dispatch-id`.
 * The task below the header, whatever it quotes (commands, code blocks, another preamble), hands
 * nothing; a header naming two dispatches is no preamble. Words that only mention a dispatch, a
 * flag or an id anywhere else hand nothing.
 */
export function workerPreambleOf(text: string): WorkerPreamble | null {
  const head = text
    .replace(/^\uFEFF/, '')
    .replace(LEADING_BLOCKS_RE, '')
    .trimStart()
  const opening = PREAMBLE_OPENING_RE.exec(head)
  if (!opening || opening.index > 0) return null
  const marker = PREAMBLE_TASK_MARKER_RE.exec(head)
  if (!marker || marker.index > PREAMBLE_HEADER_CHARS) return null
  const header = head.slice(0, marker.index)
  const taskId = PREAMBLE_TASK_RE.exec(header.slice(0, PREAMBLE_HEAD_CHARS))?.[1]
  if (!taskId) return null
  const command = new RegExp(
    `^[ \\t]*orca orchestration [a-z-]+ .*--task-id ${taskId} --dispatch-id (${ID})(?=[ \\t]|$)`,
    'gm'
  )
  const ids = new Set([...header.matchAll(command)].map((m) => m[1]!))
  if (ids.size !== 1) return null
  const session = PREAMBLE_SESSION_RE.exec(header.slice(0, PREAMBLE_HEAD_CHARS))?.[1] ?? null
  return { dispatchId: [...ids][0]!, taskId, session }
}

/** The dispatch Orca's worker preamble hands a session (see `workerPreambleOf`), or none. */
export function preambleDispatchIds(text: string): string[] {
  const preamble = workerPreambleOf(text)
  return preamble ? [preamble.dispatchId] : []
}

/** The dispatch an agent mail's `[Payload: {…}]` reports on, or null. */
export function payloadDispatchId(text: string): string | null {
  const at = text.search(/\[Payload\s*:\s*\{/)
  if (at < 0) return null
  const m = new RegExp(`"dispatchId"\\s*:\\s*"(${ID})"`).exec(text.slice(at, at + 8000))
  return m ? m[1]! : null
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
  /** Each mentioned image path with the times it was mentioned, oldest first. */
  private readonly images = new Map<string, number[]>()
  private current: (Turn & { texts: string[]; moreTools: number }) | null = null
  private readonly progress = new ProgressTracker()
  private readonly files = new Map<string, FileTouch & { at: number }>()
  private openQuestion: (AskedQuestion & { at: number }) | null = null
  /** The call id of the question tool `openQuestion` came from: only its own result answers it. */
  private openQuestionCall: string | null = null
  /**
   * Tool calls waiting on their result, by call id: the files they would write and the task they
   * would create count only once the result says the call succeeded.
   */
  private readonly pending = new Map<string, PendingCall>()
  /** Calls with no id of their own (Antigravity), oldest first: each step result settles the oldest. */
  private readonly unnamed: string[] = []
  private unnamedCount = 0
  private failureStreak = 0
  private lastActive: number | null = null
  private activeMs = 0
  userPromptCount = 0
  readonly promptTimes: number[] = []
  firstPrompt: string | null = null
  readonly dispatches: DispatchMark[] = []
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
    // The panel draws headings, lists and code from the text: its line breaks stay.
    turn.text = keepLines(text)
    if (turn.role === 'assistant' && !turn.state && text && endsWithQuestion(text)) turn.state = 'asked'
    if (turn.text || turn.tools.length) this.turns.push(turn)
    this.current = null
  }

  private closeQuestion() {
    this.openQuestion = null
    this.openQuestionCall = null
  }

  /** A prompt: `text` as the parser cleaned it; `raw` as recorded, for the dispatch ids cleaning removes. */
  user(text: string, at: number, raw: string = text) {
    // Injected blocks, Orca notices and mail boilerplate go: a turn of nothing else is no turn.
    const clean = cleanMessage(text)
    if (!clean) return
    this.closeQuestion()
    this.flush()
    this.touch(at)
    this.userPromptCount += 1
    this.promptTimes.push(at)
    if (this.firstPrompt === null) this.firstPrompt = preview(redact(clean), 2000)
    // Only a prompt that is one worker's `worker_done` mail alone reports on a dispatch.
    const solo = soloWorkerDone(raw)
    const mailDispatch = solo?.dispatchId ?? null
    if (!solo) {
      const preamble = workerPreambleOf(raw)
      if (preamble && this.dispatches.length < MAX_DISPATCHES) {
        this.dispatches.push({
          id: preamble.dispatchId,
          at,
          ...(preamble.session ? { terminal: preamble.session } : {})
        })
      }
    }
    this.scan(clean, at)
    this.current = {
      id: this.nextId('user', at),
      role: 'user',
      agent: this.agent,
      at,
      text: '',
      tools: [],
      texts: [clean],
      moreTools: 0,
      ...(mailDispatch ? { dispatchId: mailDispatch, ...(solo?.taskId ? { taskId: solo.taskId } : {}) } : {})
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
    this.closeQuestion()
    // Each assistant message is its own turn; the tools it calls next belong to it.
    if (this.current?.role === 'assistant' && this.current.texts.length) this.flush()
    this.assistantTurn(at).texts.push(clean)
    this.scan(clean, at)
  }

  /**
   * A tool call. `callId` (Claude's `tool_use` id, Codex's `call_id`) ties it to its result; a call
   * without one is settled by the next result in order (`toolResult` with `inOrder`).
   */
  tool(
    name: string,
    at: number,
    opts: { asks?: boolean; waits?: boolean; input?: unknown; callId?: string | null } = {}
  ) {
    const turn = this.assistantTurn(at)
    // A question asked by a call with an id stays open until that call's own result (or a prompt) comes.
    if (!this.openQuestionCall) this.closeQuestion()
    let id = opts.callId || null
    if (!id) {
      id = `#${++this.unnamedCount}`
      this.unnamed.push(id)
      if (this.unnamed.length > MAX_PENDING_CALLS) this.unnamed.shift()
    }
    if (opts.input !== undefined) this.activity(turn, name, opts.input, at, opts.asks === true, id, !opts.callId)
    const clean = name.length > MAX_TOOL_NAME_CHARS ? `${name.slice(0, MAX_TOOL_NAME_CHARS - 1)}…` : name
    if (!turn.tools.includes(clean)) {
      if (turn.tools.length < MAX_TOOLS_PER_TURN) turn.tools.push(clean)
      else turn.moreTools += 1
    }
    if (opts.waits) turn.state = 'waiting'
    else if (opts.asks && turn.state !== 'waiting') turn.state = 'asked'
  }

  /** What a tool call's input says: checklist changes, files written, the question it asks. */
  private activity(
    turn: Turn,
    name: string,
    input: unknown,
    at: number,
    asks: boolean,
    callId: string,
    unnamed: boolean
  ) {
    const progress = progressEvent(name, input)
    let creates = false
    if (progress?.kind === 'create' && !progress.id) {
      // The task's id comes back in the call's result; until then it goes by the call.
      this.progress.apply({ ...progress, id: null, callId }, at)
      creates = true
    } else if (progress) this.progress.apply(progress, at)
    const files = fileTouches(name, input)
    if (files.length || creates) {
      this.pending.set(callId, { turnId: turn.id, at, files, creates, unnamed })
      if (this.pending.size > MAX_PENDING_CALLS) this.pending.delete(this.pending.keys().next().value!)
    }
    if (asks) {
      const question = askedQuestion(input)
      if (question) {
        this.openQuestion = { ...question, at }
        this.openQuestionCall = unnamed ? null : callId
      }
    }
  }

  /** The turn a call was made in, wherever it is now. */
  private turnById(id: string): Turn | null {
    if (this.current?.id === id) return this.current
    for (let i = this.turns.length - 1; i >= 0; i--) if (this.turns[i]!.id === id) return this.turns[i]!
    return null
  }

  /** A call succeeded: the files it wrote become the session's. */
  private commitFiles(call: PendingCall) {
    const turn = this.turnById(call.turnId)
    for (const file of call.files) {
      this.files.delete(file.path)
      this.files.set(file.path, { ...file, at: call.at })
      if (file.kind === 'delete' || !turn) continue
      const list = (turn.files ??= [])
      if (!list.includes(file.path) && list.length < MAX_TURN_FILES) list.push(file.path)
    }
  }

  /**
   * A tool call ended. With `callId`, it settles that call: its files and task count only when it
   * succeeded, and only its own result answers the question it asked. With `inOrder` (Antigravity
   * steps, or a Claude or Codex result that names no call), it settles the oldest call that named none. Failures in a row are counted.
   */
  toolResult(
    at: number,
    ok: boolean,
    opts: { callId?: string | null; output?: unknown; closesQuestion?: boolean; inOrder?: boolean } = {}
  ) {
    this.touch(at)
    const id = opts.callId || (opts.inOrder ? (this.unnamed.shift() ?? null) : null)
    if (opts.closesQuestion !== false) {
      if (this.openQuestionCall ? id === this.openQuestionCall : true) this.closeQuestion()
    }
    this.failureStreak = ok ? 0 : this.failureStreak + 1
    if (!id) return
    const call = this.pending.get(id)
    if (!call) return
    this.pending.delete(id)
    if (ok) this.commitFiles(call)
    if (call.creates) this.progress.settle(id, ok, ok ? createdTaskId(opts.output) : null)
  }

  /** Tool input or output: image paths and GitHub links only (plain URLs there are mostly noise). */
  toolText(text: string, at: number) {
    if (!text) return
    this.touch(at)
    for (const path of findImagePaths(text)) this.noteImage(path, at)
    for (const ref of findReferences(text)) if (ref.url) this.refs.push(ref)
    for (const m of text.matchAll(/\bhttps?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+\b/gi)) {
      this.links.add(m[0], at)
    }
  }

  /**
   * One mention of an image: kept with its time, not only the first, so each dispatch of a reused
   * session finds its own. At most `MAX_IMAGE_MENTIONS` times a path (the newest replaces the last
   * when full) and `MAX_IMAGES` paths.
   */
  private noteImage(path: string, at: number) {
    const times = this.images.get(path)
    if (!times) {
      if (this.images.size < MAX_IMAGES) this.images.set(path, [at])
      return
    }
    if (times.includes(at)) return
    if (times.length < MAX_IMAGE_MENTIONS) times.push(at)
    else times[times.length - 1] = Math.max(times[times.length - 1]!, at)
  }

  private scan(text: string, at: number) {
    this.links.add(text, at)
    this.refs.push(...findReferences(text))
    for (const path of findImagePaths(text)) this.noteImage(path, at)
  }

  finish(base: {
    sessionId: string
    cwd: string | null
    title: string | null
    workspaces?: string[]
  }): ParsedTranscript {
    this.flush()
    // Antigravity records no result to wait for: its calls that never saw a step after them (the
    // newest step) count. Claude and Codex do record one, so a call of theirs with no result wrote
    // nothing that counts.
    if (this.agent === 'antigravity') {
      for (const id of this.unnamed) {
        const call = this.pending.get(id)
        if (call?.unnamed) this.commitFiles(call)
      }
    }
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
      imagePaths: [...this.images].flatMap(([path, times]) => times.map((at) => ({ path, at }))),
      dispatches: this.dispatches,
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
