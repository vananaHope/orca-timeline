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
  /** Files the assistant wrote or edited during the turn, as its tools named them (at most 12). */
  files?: string[]
  /** In a bot chat: this prompt is agent mail (a worker's `worker_done`, another bot's reply), drawn as a milestone row. */
  mail?: MailRef
  /**
   * A worker's `worker_done` mail alone in its prompt (no other mail, no words of the person): the
   * dispatch (`ctx_…`) and task (`task_…`) its payload reports on, to tell one worker's mail from another's.
   */
  dispatchId?: string
  taskId?: string
}

/** One piece of Orca agent mail a bot chat received: its kind (`worker_done`, `handoff`, …), sender and subject. */
export type MailRef = { kind: string; from: string; subject: string }

export type StepStatus = 'done' | 'in_progress' | 'pending' | 'blocked'

/** One item of the checklist an agent keeps with its to-do tool (`TodoWrite`, `update_plan`, …). */
export type ProgressStep = { text: string; status: StepStatus }

/** The agent's latest checklist; absent when the session never used a to-do tool. */
export type Progress = {
  steps: ProgressStep[]
  done: number
  total: number
  /** 0–100, rounded. */
  percent: number
  /** Steps per status over the whole checklist, even when `steps` holds only its first ones. */
  counts?: Record<StepStatus, number>
  /** Epoch ms of the snapshot. */
  updatedAt: number
}

/** Counts shown on the Info Card at once, Haiku or not. */
export type SessionStats = {
  turnCount: number
  fileCount: number
  commitCount: number
  shotCount: number
  /** Time with activity, gaps over a few minutes left out. */
  activeMs: number
}

export type QuestionOption = { label: string; description: string | null; recommended: boolean }

/**
 * Something that needs the person: a `question` the agent waits on (an open question tool, or a
 * waiting agent's last message), or a `stuck` agent (blocked, silent while working, failing).
 */
export type AttentionItem = {
  kind: 'question' | 'stuck'
  id: string
  title: string
  detail: string | null
  options: QuestionOption[]
  /** Epoch ms since when it waits or is stuck. */
  since: number
  reason: 'asked' | 'waiting' | 'blocked' | 'idle' | 'failures'
  /** The terminal running the agent, to focus it. */
  terminalId: string | null
}

/** A file of the workspace the session wrote or edited. */
export type FileDeliverable = {
  /** Relative to the workspace, forward slashes: what `file.open` takes. */
  path: string
  name: string
  at: number
  kind: 'write' | 'edit'
  markdown: boolean
  /** In a bot chat: the worker (`WorkerSource.id`) whose workspace holds the file; `file.open` passes it back. */
  worker?: string | null
}

/** A commit made in the workspace while the session ran. */
export type CommitRef = {
  hash: string
  short: string
  subject: string
  at: number
  files: number
  /** In a bot chat: the worker or repository it was made in. */
  source?: string | null
}

/** A worker a bot chat started, as the Deliverables roll-up names it. */
export type WorkerSource = {
  /** Opaque to the panel: the worker's dispatch id, or its work id. */
  id: string
  /** Its workspace name, or its title when its workspace is gone. */
  label: string
  agent: string | null
  state: string | null
  /** Its workspace is still in `workspace.list`. */
  live: boolean
}

/** A pull request a bot chat's items or workers link, with the merge commit found in a registered repository. */
export type PullRef = {
  /** `https://github.com/<owner>/<repo>/pull/<n>` only. */
  url: string
  /** `owner/repo#n`. */
  label: string
  item: number | null
  merged: CommitRef | null
}

export type Deliverables = {
  files: FileDeliverable[]
  commits: CommitRef[]
  links: LinkRef[]
  /** The workspace is a Git repository the worker could read. */
  git: boolean
  /** Bot chats only: the workers rolled up and the pull requests they opened. */
  workers?: WorkerSource[]
  prs?: PullRef[]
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
  /** In bot mode: the bot chat this session is (`orca bot chats`). */
  chat?: ChatRef | null
}

/** One chat of a bot, as `orca bot chats` lists it. */
export type ChatRef = { id: string; title: string; home: boolean; lastActivityAt: number }

/**
 * `workspace`: a code workspace, its coding sessions. `bot`: an Orca bot home (`~/.orca/bots/<bot>`
 * or a folder with a `bot.json`), its chats with their workers and questions.
 */
export type PanelMode = 'workspace' | 'bot'

/** The bot whose home is focused. */
export type BotRef = { id: string | null; name: string; agent: AgentKind | null }

/**
 * A one-line row between a bot chat's turns: a worker it started or that finished, a pull
 * request, an item done or waiting on the person.
 */
export type Milestone = {
  id: string
  at: number
  kind: 'start' | 'done' | 'failed' | 'pr' | 'item' | 'ask'
  /** `⚙ Claude 작업 시작 · #12`. */
  label: string
  /** The worker's report, the item's question: plain text, secrets masked. */
  detail: string | null
  item: number | null
  /** The worker's agent, when a worker. */
  agent: string | null
  prUrl: string | null
  /** The worker's workspace, when known; `live` while `workspace.list` still has it. */
  workspace: { id: string | null; name: string; branch: string | null; live: boolean } | null
  /** A worker's milestone: its dispatch and the retries of it, to match the worker's own mail. */
  dispatchIds?: string[]
}

/** One decision of a bot's Needs you question, with its quick replies. */
export type BotDecision = { question: string; options: QuestionOption[]; multi: boolean }

/** A bot item waiting on the person (`Needs you`): its question, choices and recommendation. */
export type BotQuestion = {
  id: string
  bot: string
  item: number
  title: string
  /** The bot's words around the question. */
  context: string
  decisions: BotDecision[]
  chatTitle: string | null
  since: number
  /** The question's own event: a new question on the same item has a new one. */
  eventId: string | null
  /** Where to answer it in Orca: the bot's home workspace, and the chat's terminal when Orca runs it. */
  workspaceId: string | null
  terminalId: string | null
}

/** One local bot in Bots & Workers. */
export type BotStatusRow = {
  name: string
  agent: string | null
  paused: boolean
  openItems: number
  needsYou: number
  working: number
  workspaceId: string | null
}

/** A worker a local bot started. */
export type BotWorkerRow = {
  id: string
  bot: string
  title: string
  agent: string | null
  state: string
  workspaceName: string | null
  workspaceId: string | null
  branch: string | null
  live: boolean
  prUrl: string | null
  startedAt: number | null
}

export type BotsOverview = {
  /** The `orca` CLI answered. */
  available: boolean
  notice: string | null
  bots: BotStatusRow[]
  /** Oldest first; may hold fewer than wait (see `questionsTruncated`), each made compact. */
  questions: BotQuestion[]
  /** How many questions wait, all bots together, even those `questions` leaves out. */
  questionsTotal: number
  /** Some questions are not in `questions`: the answer's budget or the pages read ran out. */
  questionsTruncated: boolean
  /** The CLI had more Needs you pages than were read: `questionsTotal` is the least that wait. */
  questionsMore: boolean
  workers: BotWorkerRow[]
  at: number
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
  /** In a bot chat: the worker workspace it came from. */
  worker?: string | null
}

export type InfoCard = {
  key: string
  title: string
  goal: string | null
  status: string | null
  nextStep: string | null
  links: LinkRef[]
  stats: SessionStats
  progress: Progress | null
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
  /** Commits made while the session ran, newest first; only in the first page. */
  commits: CommitRef[]
  /** What needs the person now; only in the first page. */
  attention: AttentionItem[]
  /** Bot chats: its workers, pull requests and items as one-line rows; only in the first page. */
  milestones?: Milestone[]
  progress: Progress | null
  stats: SessionStats | null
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

/** What a compare file's token stands for: two shots side by side, or one shot shown large. */
export type CompareResolved =
  { mode: 'compare'; before: CompareSide; after: CompareSide } | { mode: 'single'; before: CompareSide; after: null }

declare module 'orca' {
  interface PluginRequests {
    /** Sessions of the focused workspace, newest first, and the one to show first. */
    'sessions.list': {
      output: {
        workspace: WorkspaceRef | null
        sessions: SessionInfo[]
        selectedKey: string | null
        mode: PanelMode
        bot: BotRef | null
      }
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
    /** Files the session wrote, commits made meanwhile and links it shared, for the Deliverables tab. */
    'session.deliverables': { input: { key: string }; output: Deliverables }
    /**
     * Opens a file the session wrote (a `FileDeliverable.path` of the focused workspace) in an Orca
     * editor tab; in a bot chat, with `worker`, a file of that worker's workspace.
     */
    'file.open': { input: { key: string; path: string; worker?: string | null }; output: { opened: boolean } }
    /**
     * Local bots (never a paired server's), their Needs you questions and their workers, read with
     * the read-only `orca bot` commands. Nothing is ever sent for the person.
     */
    'bots.overview': { input: { force?: boolean }; output: BotsOverview }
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
    /**
     * Writes a temporary `.shotcompare.json` for listed shots (by id) and opens it in the compare
     * editor: two shots compare, `before` alone (no `after`) is shown large.
     */
    'compare.open': {
      /** `key`: the session whose listing showed the shots; only shots that listing showed can be named. */
      input: { before: string; after?: string | null; key?: string | null }
      output: { opened: boolean; path: string; relativePath: string }
    }
    /** The shot or two a compare file's token stands for; unknown tokens are refused. */
    'compare.resolve': { input: { token: string }; output: CompareResolved }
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
    /** The local bots' questions or workers changed. */
    'bots.changed': { needsYou: number; workers: number; more: boolean }
  }
}
