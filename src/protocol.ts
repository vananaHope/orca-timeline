// The panel / compare editor <-> worker contract, declared once. src/worker.ts, src/panel/ and
// src/compare-editor/ all read it. Type-only: no runtime code lives here.

export type AgentKind = 'claude' | 'codex' | 'antigravity'

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

/** One speaker's contribution between two prompts of the other speaker. */
export type Turn = {
  id: string
  role: 'user' | 'assistant'
  agent: AgentKind
  /** Epoch ms of the first message of the turn. */
  at: number
  /** Plain text preview, already shortened. */
  text: string
  /** Tool names the assistant called during the turn, in order, de-duplicated. */
  tools: string[]
  /** `asked`: the assistant asked the person something; `waiting`: it waits on the person now. */
  state?: 'asked' | 'waiting'
}

export type LinkRef = { label: string; url: string; timestamp: number }

export type IssueRef = { kind: 'pr' | 'issue'; number: number; url?: string; repo?: string }

export type SessionInfo = {
  /** `${agent}:${sessionId}`. */
  key: string
  agent: AgentKind
  sessionId: string
  title: string
  createdAt: number | null
  updatedAt: number
  /** An Orca terminal runs it now. */
  running: boolean
  state: AgentState | null
  terminalId: string | null
  /** A local transcript was found, so the timeline can be drawn. */
  hasTranscript: boolean
}

export type WorkspaceRef = {
  /** The id `workspace.list` gives it, when Orca lists it. */
  id: string | null
  name: string
  path: string | null
  branch: string | null
  project: string | null
  /** The workspace is an Orca bot home (`~/.orca/bots/*`). */
  isBot: boolean
}

export type ShotSource = 'folder' | 'transcript' | 'hook'

/** A screenshot with its title, note and time. */
export type Shot = {
  /** Random id the worker gave this image; the only way a frame can read it. */
  id: string
  fileName: string
  path: string
  title: string
  note: string
  url: string | null
  /** Epoch ms: from the metadata, the file name, or the file's modification time. */
  at: number
  mime: string
  size: number
  source: ShotSource
}

export type InfoCard = {
  key: string
  title: string
  goal: string | null
  status: string | null
  nextStep: string | null
  links: LinkRef[]
  references: IssueRef[]
  /** The newest turns, for the rule-based fallback. */
  recent: { role: 'user' | 'assistant'; text: string; at: number }[]
  /** `haiku` when the LLM fields come from Claude Haiku, `rules` when only rule-based fields exist. */
  engine: 'haiku' | 'rules'
  generatedAt: number | null
  userPromptCount: number
  /** A Haiku run is in progress; `summary.updated` follows. */
  pending: boolean
  /** A non-blocking notice: summary disabled, claude missing, failed run. */
  notice: string | null
}

export type TimelineData = {
  session: SessionInfo | null
  /** The newest turns that fit one answer, oldest first; `olderCursor` asks for the ones before. */
  turns: Turn[]
  /** The session's shots; only in the first page. */
  shots: Shot[]
  userPromptCount: number
  /** Pass as `before` to get the turns before these; null when these reach the first turn. */
  olderCursor: number | null
  /** Turns in the parsed transcript. */
  totalTurns: number
  /** Only the end of a very large transcript was read. */
  truncated: boolean
  /**
   * Where in the transcript file the parsed turns start (bytes). `olderCursor` counts turns from
   * there: when it changes (the tail of a huge file slid), older pages loaded before do not join on.
   */
  window: number
}

export type ActiveAgent = {
  terminalId: string | null
  agent: string | null
  title: string | null
  state: AgentState
  stateStartedAt: number
}

export type ActiveWorkspace = {
  id: string
  name: string
  project: string | null
  branch: string | null
  state: string | null
  lastActivityAt: number | null
  agents: ActiveAgent[]
}

export type ImageChunk = {
  shotId: string
  mime: string
  size: number
  offset: number
  /** Base64 of the bytes from `offset`; at most `CHUNK_BYTES` bytes. */
  data: string
  done: boolean
}

/**
 * The whole content of a temporary `.shotcompare.json` file the compare editor opens: a token
 * the worker issued, nothing else. The worker alone knows which shots (and their titles, notes
 * and files) the token compares.
 */
export type CompareDescriptor = {
  kind: 'session-timeline.compare'
  version: 3
  token: string
}

export type CompareFileSide = { title: string; note: string; at: number; fileName: string }

export type CompareSide = CompareFileSide & { shotId: string }

declare module 'orca' {
  interface PluginRequests {
    /** Sessions of the focused workspace, newest first, and the one to show first. */
    'sessions.list': {
      output: { workspace: WorkspaceRef | null; sessions: SessionInfo[]; selectedKey: string | null }
    }
    /** Turns and shots of a session of the focused workspace; `before` pages back through older turns. */
    'session.timeline': { input: { key: string; before?: number | null }; output: TimelineData }
    /**
     * The Info Card of a session of the focused workspace. Claude Haiku runs only when
     * `allowSummarize` (the panel shows Timeline) and a summary is due, or with `force`
     * (the person pressed refresh); `summary.updated` follows.
     */
    'session.summary': {
      input: { key: string; force?: boolean; allowSummarize?: boolean }
      output: InfoCard
    }
    /** Every workspace with running agents. */
    'active.list': { output: { workspaces: ActiveWorkspace[] } }
    /** Shows a workspace, or focuses one terminal in it. */
    'active.jump': { input: { workspaceId: string; terminalId?: string | null }; output: { ok: boolean } }
    /** Shots of the focused workspace (convention folder, transcripts, hooks), newest first, a page at a time. */
    'shots.list': {
      input: { key?: string | null; cursor?: number | null }
      output: { shots: Shot[]; folder: string | null; nextCursor: number | null; total: number }
    }
    /**
     * One chunk of a shot's image bytes, small enough for the 1 MiB answer limit. A panel reads
     * shots listed for the focused workspace; the compare editor passes its `compareToken` and
     * reads only that comparison's two shots.
     */
    'shot.readImageChunk': {
      input: { shotId: string; offset: number; compareToken?: string | null }
      output: ImageChunk
    }
    /** Writes a temporary `.shotcompare.json` for two listed shots (by id) and opens it in the compare editor. */
    'compare.open': {
      input: { before: string; after: string }
      output: { opened: boolean; path: string; relativePath: string }
    }
    /** The two shots a compare file's token stands for; unknown tokens are refused. */
    'compare.resolve': { input: { token: string }; output: { before: CompareSide; after: CompareSide } }
  }
  interface PluginPanelEvents {
    /** The focused workspace or its agents changed: list the sessions again. */
    'sessions.changed': { reason: string }
    /** Workspaces or their agents changed: list the active ones again. */
    'active.changed': { reason: string }
    /** A Haiku run finished (or failed) for one session. */
    'summary.updated': InfoCard
    /** A hook saw a new image. */
    'shots.changed': { count: number }
  }
}
