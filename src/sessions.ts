// Sessions of the focused workspace (live agents, Orca's history, local transcripts) and the All active list.
import { statSync } from 'node:fs'
import type { HostApi } from 'orca/host'
import { findAntigravityTranscripts, parseAntigravityFile } from './parsers/antigravity.ts'
import type { ParsedTranscript } from './parsers/builder.ts'
import { findClaudeTranscripts, parseClaudeFile, type TranscriptFile } from './parsers/claude.ts'
import { findCodexTranscripts, parseCodexFile, readCodexTitles } from './parsers/codex.ts'
import { botHomeOf, matchChats, type BotHome, type CliChat, type TranscriptTail } from './bots.ts'
import { agentKind, botRoot, isBotPath, type LocalEnv } from './paths.ts'
import type { ActiveWorkspace, AgentKind, AgentState, SessionInfo, WorkspaceRef } from './protocol.ts'

type WorkerHost = HostApi<'worker'>
type WorkspaceListRow = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  path: string
  branch: string | null
  hostId: string | null
  status?: { state: string; unread: boolean; terminalCount: number; lastActivityAt: number | null }
}
type LiveAgent = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: AgentState
  stateStartedAt: number
  sessionId?: string | null
}

export { agentKind }

/** A session key (`agent:id`) longer than this is no session the worker knows: requests naming one are refused. */
export const MAX_SESSION_KEY_CHARS = 256
/** Session and agent titles are cut to this many characters wherever they come from. */
export const MAX_SESSION_TITLE_CHARS = 300

/** A title cut to `MAX_SESSION_TITLE_CHARS`, on one line. */
export function sessionTitle(title: string | null | undefined): string {
  const flat = String(title ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > MAX_SESSION_TITLE_CHARS ? `${flat.slice(0, MAX_SESSION_TITLE_CHARS - 1)}…` : flat
}

/** True for a string that can be a session key: a known agent, an id, and not too long. */
export function isSessionKey(key: unknown): key is string {
  return typeof key === 'string' && key.length <= MAX_SESSION_KEY_CHARS && parseSessionKey(key) !== null
}

export function sessionKey(agent: AgentKind, sessionId: string): string {
  return `${agent}:${sessionId}`
}

export function parseSessionKey(key: string): { agent: AgentKind; sessionId: string } | null {
  const m = /^(claude|codex|antigravity):(.+)$/.exec(key)
  return m ? { agent: m[1] as AgentKind, sessionId: m[2]! } : null
}

const STATE_RANK: Record<AgentState, number> = { blocked: 0, waiting: 0, working: 1, done: 2 }

/** Running sessions first (those waiting on the person, then working), then newest. */
export function sortSessions(sessions: SessionInfo[]): SessionInfo[] {
  return [...sessions].sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1
    if (a.running && b.running) {
      const rank = STATE_RANK[a.state ?? 'done'] - STATE_RANK[b.state ?? 'done']
      if (rank) return rank
    }
    return b.updatedAt - a.updatedAt
  })
}

/** The `workspace.list` row of the focused workspace: same id, else same name and branch. */
export function matchWorkspace(
  context: { workspaceId?: string; branch: string; displayName: string },
  rows: readonly WorkspaceListRow[]
): WorkspaceListRow | null {
  if (context.workspaceId) {
    const byId = rows.find((row) => row.id === context.workspaceId)
    if (byId) return byId
  }
  const byNameAndBranch = rows.filter(
    (row) => row.name === context.displayName && (row.branch ?? '') === (context.branch ?? '')
  )
  if (byNameAndBranch.length === 1) return byNameAndBranch[0]!
  const byName = rows.filter((row) => row.name === context.displayName)
  if (byName.length === 1) return byName[0]!
  const byBranch = context.branch ? rows.filter((row) => row.branch === context.branch) : []
  return byBranch.length === 1 ? byBranch[0]! : null
}

type TranscriptRef = TranscriptFile & { title: string | null; workspaces?: string[] }

export type SessionTrackerDeps = {
  host: WorkerHost
  env: LocalEnv
  log?: (message: string) => void
  /** A bot's open chats (`orca bot chats`), or null when the CLI cannot tell; `fresh` reads past every cache. */
  botChats?: (home: BotHome, fresh?: boolean) => Promise<CliChat[] | null>
}

/** Transcripts read to match bot chats, newest first: older ones are matched by time alone. */
const MATCHED_TRANSCRIPTS = 15

/**
 * A bot home's sessions as its chats: each chat with the session it is (titled as the chat, or a
 * session of its own when no local transcript is it yet), newest first, then the sessions no chat
 * claimed. Pure.
 */
export function chatSessions(
  sessions: readonly SessionInfo[],
  chats: readonly CliChat[],
  matched: ReadonlyMap<string, string>,
  agent: AgentKind
): SessionInfo[] {
  const byKey = new Map(sessions.map((s) => [s.key, s]))
  const claimed = new Set<string>()
  const out: SessionInfo[] = []
  for (const chat of chats) {
    const ref = { id: chat.id, title: chat.title, home: chat.home, lastActivityAt: chat.lastActivityAt }
    const key = matched.get(chat.id)
    const session = key ? byKey.get(key) : undefined
    if (session) {
      claimed.add(session.key)
      out.push({
        ...session,
        title: sessionTitle(chat.title) || session.title,
        updatedAt: Math.max(session.updatedAt, chat.lastActivityAt),
        chat: ref
      })
      continue
    }
    const sessionId = `chat-${chat.id}`
    out.push({
      key: sessionKey(agent, sessionId),
      agent,
      sessionId,
      title: sessionTitle(chat.title),
      createdAt: null,
      updatedAt: chat.lastActivityAt,
      running: false,
      state: null,
      terminalId: null,
      hasTranscript: false,
      chat: ref
    })
  }
  return [...out, ...sessions.filter((s) => !claimed.has(s.key))]
}

/** `hostId`: where Orca says the workspace lives (`local`, or a paired host); null when not listed. */
export type FocusedWorkspace = { ref: WorkspaceRef; contextId: string | null; hostId?: string | null }

/** A workspace on this computer: no host, or Orca's `local`. */
export function isLocalHost(hostId: string | null | undefined): boolean {
  return !hostId || hostId === 'local'
}

export class SessionTracker {
  private readonly deps: SessionTrackerDeps
  private readonly transcripts = new Map<string, TranscriptRef>()
  private readonly parsed = new Map<string, { mtime: number; size: number; value: ParsedTranscript }>()
  private readonly sessionInfo = new Map<string, SessionInfo>()
  /** The last listing: which workspace, and its sessions' keys. */
  private listed: { workspace: string; keys: Set<string> } | null = null

  constructor(deps: SessionTrackerDeps) {
    this.deps = deps
  }

  private async call<T>(method: string, params?: unknown): Promise<T | null> {
    try {
      const call = this.deps.host.call as unknown as (m: string, p?: unknown) => Promise<T>
      return await call(method, params)
    } catch (error) {
      this.deps.log?.(`${method} failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  async workspaceRows(includeStatus = false): Promise<WorkspaceListRow[]> {
    const result = await this.call<{ workspaces: WorkspaceListRow[] }>(
      'workspace.list',
      includeStatus ? { includeStatus } : {}
    )
    return result?.workspaces ?? []
  }

  async focusedWorkspace(): Promise<FocusedWorkspace | null> {
    const context = await this.call<{ workspaceId?: string; branch: string; displayName: string } | null>(
      'workspace.readContext',
      {}
    )
    if (!context) return null
    const row = matchWorkspace(context, await this.workspaceRows())
    return {
      contextId: context.workspaceId ?? null,
      hostId: row ? (row.hostId ?? null) : null,
      ref: {
        id: row?.id ?? null,
        name: row?.name ?? context.displayName,
        path: row?.path ?? null,
        branch: row?.branch ?? context.branch ?? null,
        project: row?.project ?? null,
        isBot: isBotPath(row?.path)
      }
    }
  }

  /** Local transcripts of a workspace folder, from all three agents. */
  localTranscripts(workspacePath: string): TranscriptRef[] {
    const { env } = this.deps
    const out: TranscriptRef[] = []
    const safely = <T>(label: string, fn: () => T[]): T[] => {
      try {
        return fn()
      } catch (error) {
        this.deps.log?.(`${label} scan failed: ${error instanceof Error ? error.message : String(error)}`)
        return []
      }
    }
    out.push(...safely('claude', () => findClaudeTranscripts(env, workspacePath)).map((f) => ({ ...f, title: null })))
    const codex = safely('codex', () => findCodexTranscripts(env, workspacePath))
    if (codex.length) {
      const titles = safely('codex titles', () => [...readCodexTitles(env)])
      const byId = new Map(titles)
      out.push(...codex.map((f) => ({ ...f, title: byId.get(f.sessionId) ?? null })))
    }
    out.push(...safely('antigravity', () => findAntigravityTranscripts(env, workspacePath)))
    return out
  }

  /** Names a focused workspace for comparing two listings. */
  private static workspaceKey(focused: FocusedWorkspace): string {
    return JSON.stringify([focused.ref.id, focused.contextId, focused.ref.path])
  }

  /**
   * True when `key` is one of the sessions of the workspace focused now, or of `focusedNow` when
   * the caller took that snapshot already (one request checks and lists against one workspace).
   * A request may name a session the panel listed for a workspace that has lost the focus since;
   * that one is refused.
   */
  async belongsToFocused(
    key: string,
    focusedNow?: FocusedWorkspace | null,
    options: { fresh?: boolean } = {}
  ): Promise<boolean> {
    const focused = focusedNow === undefined ? await this.focusedWorkspace() : focusedNow
    if (!focused) return false
    const workspace = SessionTracker.workspaceKey(focused)
    // `fresh`: the sessions are listed again, the bot's chats read again from the CLI past its cache,
    // so a session or chat gone since the last listing no longer counts.
    if (!options.fresh && this.listed?.workspace === workspace && this.listed.keys.has(key)) return true
    const { sessions } = await this.listSessions(focused, { fresh: options.fresh === true })
    return sessions.some((s) => s.key === key)
  }

  /** The focused workspace's sessions, sorted, with the one to show first. */
  async listSessions(
    focusedNow?: FocusedWorkspace | null,
    options: { fresh?: boolean } = {}
  ): Promise<{
    workspace: WorkspaceRef | null
    sessions: SessionInfo[]
    selectedKey: string | null
  }> {
    const focused = focusedNow === undefined ? await this.focusedWorkspace() : focusedNow
    if (!focused) {
      this.listed = null
      return { workspace: null, sessions: [], selectedKey: null }
    }
    const { ref, contextId } = focused
    const sessions = new Map<string, SessionInfo>()
    const put = (info: SessionInfo) => {
      // An id too long for a key is skipped: no request could name it.
      if (info.key.length > MAX_SESSION_KEY_CHARS) return
      const existing = sessions.get(info.key)
      if (!existing) return sessions.set(info.key, info)
      sessions.set(info.key, {
        ...existing,
        title: existing.title || info.title,
        createdAt: existing.createdAt ?? info.createdAt,
        updatedAt: Math.max(existing.updatedAt, info.updatedAt),
        running: existing.running || info.running,
        state: existing.state ?? info.state,
        terminalId: existing.terminalId ?? info.terminalId,
        hasTranscript: existing.hasTranscript || info.hasTranscript
      })
    }

    if (ref.path) {
      for (const t of this.localTranscripts(ref.path)) {
        const key = sessionKey(t.agent, t.sessionId)
        this.transcripts.set(key, t)
        put({
          key,
          agent: t.agent,
          sessionId: t.sessionId,
          title: t.title ?? this.parsed.get(key)?.value.title ?? '',
          createdAt: null,
          updatedAt: t.mtime,
          running: false,
          state: null,
          terminalId: null,
          hasTranscript: true
        })
      }
    }

    const history = ref.id
      ? await this.call<{
          sessions: {
            sessionId: string
            agent: string
            title: string
            createdAt: number | null
            updatedAt: number
            running: boolean
          }[]
        }>('agent.listSessions', { workspaceId: ref.id, limit: 50 })
      : null
    for (const s of history?.sessions ?? []) {
      const kind = agentKind(s.agent)
      if (!kind) continue
      const key = sessionKey(kind, s.sessionId)
      put({
        key,
        agent: kind,
        sessionId: s.sessionId,
        title: s.title,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        running: s.running,
        state: null,
        terminalId: null,
        hasTranscript: this.transcripts.has(key)
      })
    }

    const live = await this.call<{ agents: LiveAgent[] }>('agents.list', contextId ? { workspaceId: contextId } : {})
    for (const a of live?.agents ?? []) {
      const kind = agentKind(a.agent)
      if (!kind) continue
      const sessionId = a.sessionId ?? (a.terminalId ? `live-${a.terminalId}` : null)
      if (!sessionId) continue
      const key = sessionKey(kind, sessionId)
      put({
        key,
        agent: kind,
        sessionId,
        title: a.title ?? '',
        createdAt: null,
        updatedAt: a.stateStartedAt,
        running: true,
        state: a.state,
        terminalId: a.terminalId,
        hasTranscript: this.transcripts.has(key)
      })
    }

    // Bot isolation, once more: a bot home's sessions show only in that bot home.
    const workspaceBot = botRoot(ref.path)
    let list = sortSessions(
      [...sessions.values()].filter((s) => {
        const t = this.transcripts.get(s.key)
        const cwd = t?.workspaces?.[0]
        return !cwd || botRoot(cwd) === workspaceBot
      })
    ).map((s) => ({ ...s, title: sessionTitle(s.title) || `${s.agent} ${s.sessionId.slice(0, 8)}` }))
    // A bot home on a paired host is not this computer's: its chats are never read.
    if (isLocalHost(focused.hostId)) list = await this.withChats(ref, list, options.fresh === true)
    for (const s of list) this.sessionInfo.set(s.key, s)
    this.listed = { workspace: SessionTracker.workspaceKey(focused), keys: new Set(list.map((s) => s.key)) }
    return { workspace: ref, sessions: list, selectedKey: list[0]?.key ?? null }
  }

  /** In a bot home: its chats in place of its sessions, each matched to its transcript. */
  private async withChats(ref: WorkspaceRef, list: SessionInfo[], fresh: boolean): Promise<SessionInfo[]> {
    const home = this.deps.botChats ? botHomeOf(ref.path, this.deps.env.platform) : null
    if (!home || !this.deps.botChats) return list
    let chats: CliChat[] | null = null
    try {
      chats = await this.deps.botChats(home, fresh)
    } catch (error) {
      this.deps.log?.(`bot chats failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!chats?.length) return list
    const readable = new Set(
      list
        .filter((s) => s.hasTranscript)
        .slice(0, MATCHED_TRANSCRIPTS)
        .map((s) => s.key)
    )
    const tailOf = (key: string): TranscriptTail | null => {
      if (!readable.has(key)) return null
      const parsed = this.transcript(key)
      if (!parsed) return null
      const last = (role: 'user' | 'assistant') =>
        [...parsed.turns].reverse().find((t) => t.role === role)?.text ?? null
      return { lastUser: last('user'), lastAssistant: last('assistant'), updatedAt: parsed.updatedAt ?? 0 }
    }
    const agent = home.agent ?? list[0]?.agent ?? 'claude'
    return chatSessions(list, chats, matchChats(chats, list, tailOf), agent)
  }

  /**
   * The newest `limit` transcripts recorded in a folder (a bot worker's workspace), parsed. They do
   * not join any listing: no request can name them as a session of the focused workspace.
   */
  folderTranscripts(folder: string, limit = 3): ParsedTranscript[] {
    const refs = this.localTranscripts(folder)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, limit)
    const out: ParsedTranscript[] = []
    for (const ref of refs) {
      const key = `worker|${sessionKey(ref.agent, ref.sessionId)}`
      this.transcripts.set(key, ref)
      const parsed = this.transcript(key)
      if (parsed) out.push(parsed)
    }
    return out
  }

  /** The bot chat a listed session is, when the focused workspace is a bot home. */
  chat(key: string): SessionInfo['chat'] {
    return this.sessionInfo.get(key)?.chat ?? null
  }

  info(key: string): SessionInfo | null {
    return this.sessionInfo.get(key) ?? null
  }

  /** The parsed transcript of a session; cached until the file changes. */
  transcript(key: string): ParsedTranscript | null {
    const ref = this.transcripts.get(key)
    if (!ref) return null
    let stat
    try {
      stat = statSync(ref.file)
    } catch {
      return null
    }
    const cached = this.parsed.get(key)
    if (cached && cached.mtime === stat.mtimeMs && cached.size === stat.size) return cached.value
    let value: ParsedTranscript
    try {
      if (ref.agent === 'claude') value = parseClaudeFile(ref.file)
      else if (ref.agent === 'codex') value = parseCodexFile(ref.file, ref.title)
      else
        value = parseAntigravityFile({
          file: ref.file,
          sessionId: ref.sessionId,
          title: ref.title,
          workspaces: ref.workspaces ?? []
        })
    } catch (error) {
      this.deps.log?.(`parse ${key} failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
    if (ref.title && !value.title) value = { ...value, title: ref.title }
    this.parsed.set(key, { mtime: stat.mtimeMs, size: stat.size, value })
    if (this.parsed.size > 30) this.parsed.delete(this.parsed.keys().next().value!)
    return value
  }

  /** Every workspace with agents now: Orca's status, then each one's agents. */
  async activeWorkspaces(limit = 24): Promise<ActiveWorkspace[]> {
    const rows = await this.workspaceRows(true)
    const candidates = rows
      .filter(
        (row) => row.status && (row.status.terminalCount > 0 || /working|permission|active/.test(row.status.state))
      )
      .sort((a, b) => (b.status?.lastActivityAt ?? 0) - (a.status?.lastActivityAt ?? 0))
      .slice(0, limit)
    const out: ActiveWorkspace[] = []
    for (const row of candidates) {
      const result = await this.call<{ agents: LiveAgent[] }>('agents.list', { workspaceId: row.id })
      const agents = (result?.agents ?? []).map((a) => ({
        terminalId: a.terminalId,
        agent: a.agent,
        title: a.title === null ? null : sessionTitle(a.title),
        state: a.state,
        stateStartedAt: a.stateStartedAt
      }))
      if (!agents.length) continue
      out.push({
        id: row.id,
        name: row.name,
        project: row.project ?? null,
        branch: row.branch,
        state: row.status?.state ?? null,
        lastActivityAt: row.status?.lastActivityAt ?? null,
        agents
      })
    }
    return out
  }
}

export type { WorkspaceListRow }
