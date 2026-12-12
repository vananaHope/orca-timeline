// The plugin's worker: answers the Timeline panel and the compare editor, watches agent tool calls
// for screenshots, and runs Claude Haiku summaries on demand.
import type { OrcaWorkerApi } from 'orca/worker'
import { ANSWER_BUDGET_BYTES, fitItem, pageBackward, pageForward, within } from './budget.ts'
import {
  buildDescriptor,
  newCompareToken,
  ownedFiles,
  removeCompareFiles,
  writeCompareFile,
  type OwnedCompareFile
} from './compare.ts'
import {
  attentionFor,
  publicFiles,
  sessionStats,
  workspaceFileIdentity,
  workspaceFiles,
  type ListedFile
} from './deliverables.ts'
import { botHomeOf, chatMilestones, markMail, pullLabel, sameTerminal, type BotHome } from './bots.ts'
import { CommandError, runClaude, type ClaudeRunner } from './exec.ts'
import { findImagePaths } from './extract.ts'
import { mergeCommit, runGit, sessionCommits, type GitRunner } from './git.ts'
import { OrcaReader, runOrca, type OrcaRunner } from './orca-cli.ts'
import {
  BotCenter,
  botsSignature,
  liveWorkers,
  overviewAnswer,
  placeFolder,
  pullParts,
  repoRows,
  type ChatPlace
} from './rollup.ts'
import { jsonText, type ParsedTranscript } from './parsers/builder.ts'
import { defaultEnv, expandHome, normalizePath, pathApi, samePath, type LocalEnv } from './paths.ts'
import type {
  AttentionItem,
  CommitRef,
  CompareResolved,
  CompareSide,
  Deliverables,
  FileDeliverable,
  InfoCard,
  LinkRef,
  Milestone,
  Progress,
  PullRef,
  SessionInfo,
  Shot,
  TimelineData
} from './protocol.ts'
import {
  isLocalHost,
  isSessionKey,
  SessionTracker,
  sessionTitle,
  type FocusedWorkspace,
  type WorkspaceListRow
} from './sessions.ts'
import {
  approveShots,
  collectDetectedShots,
  collectFolderShots,
  conventionDirs,
  mergeShots,
  probeApprover,
  readImageChunk,
  ShotRegistry,
  type DetectedImage
} from './shots.ts'
import { statusBarState } from './statusbar.ts'
import { isSensitiveUrl } from './redact.ts'
import { MAX_CARD_URL_CHARS, readSummarySettings, SummaryEngine, type CachedSummary } from './summary.ts'

export type WorkerDeps = {
  env: LocalEnv
  runner: ClaudeRunner
  now: () => number
  /** Runs `git`; tests pass a fake. */
  git?: GitRunner
  /** Runs the read-only `orca` CLI; without one, bot chats show their local transcripts only. */
  orca?: OrcaRunner
}

/** Without an `orca` runner the CLI is simply not there: bot homes fall back to their transcripts. */
const noOrca: OrcaRunner = async () => {
  throw new CommandError('orca CLI not available', 'unavailable')
}

const HOOK_SHOTS_KEY = 'hookShots'
const COMPARE_FILES_KEY = 'compareFiles'
const MAX_HOOK_SHOTS = 300
const SHOT_WINDOW_MS = 10 * 60 * 1000
/** A timeline answer: turns, shots and the first page's extras together stay within `ANSWER_BUDGET_BYTES`. */
const TURN_BUDGET_BYTES = 352 * 1024
const TIMELINE_SHOT_BUDGET_BYTES = 96 * 1024
const TIMELINE_EXTRAS_BUDGET_BYTES = 48 * 1024
/** A bot chat's milestones take this much of its turns' share of the answer. */
const MILESTONE_BUDGET_BYTES = 32 * 1024
const MAX_MILESTONES = 80
/** Worker workspaces of one chat that its Deliverables read (files, commits, shots). */
const MAX_ROLLUP_WORKERS = 8
/** Pull request merge commits a chat's Deliverables look up in registered checkouts. */
const MAX_ROLLUP_PRS = 12
/** Newest transcripts of a worker workspace looked at for the prompts that hand it a dispatch. */
const WORKER_TRANSCRIPTS = 10
/** Shot listings (workspace and session) whose ids `compare.open` remembers. */
const MAX_LISTINGS = 30

/**
 * The part of a worker workspace transcript that is one dispatch, and the worker's own Orca
 * session (its terminal) as the preamble that handed it the dispatch names it, when it does.
 */
type DispatchScope = { parsed: ParsedTranscript; from: number; to: number; terminal: string | null }

/**
 * A worker file the panel was shown, with what tied it to the chat then: who it was, the worker
 * workspace, the bot, the chat, and the worker's place and dispatches. `file.open` checks each again.
 */
type WorkerFileApproval = {
  identity: string
  root: string
  workspaceId: string
  botId: string | null
  botName: string
  chatId: string
  placeId: string
  dispatchIds: string[]
}
const MERGE_CACHE_MS = 60 * 1000
/** Files, commits and links of the Deliverables tab. */
const DELIVERABLES_BUDGET_BYTES = ANSWER_BUDGET_BYTES - 16 * 1024
/** Commits and files a session's extras keep before the transcript changes or this time passes. */
const EXTRAS_TTL_MS = 20 * 1000
/** Commits a little before the first prompt and after the last activity still belong to the session. */
const COMMIT_LEAD_MS = 2 * 60 * 1000
const COMMIT_TAIL_MS = 10 * 60 * 1000
const STATUS_BAR_ID = 'summary'
const STATUS_BAR_POLL_MS = 60 * 1000
const MAX_COMPARES = 50
/**
 * Compare files kept on disk, newest last: a new comparison removes only older ones, so an editor
 * tab still opening the file of a comparison opened a moment before finds it.
 */
export const KEEP_COMPARE_FILES = 5
/** Shots one listing returns at most, newest first: far below the registry's 5,000 ids. */
const MAX_LISTED_SHOTS = 1000
const FOCUS_CACHE_MS = 1000

/** The names a workspace goes by: its `workspace.list` id, its focus-context id and its folder. */
function workspaceKeys(focused: FocusedWorkspace, platform: NodeJS.Platform): string[] {
  const keys = [
    focused.ref.id,
    focused.contextId,
    focused.ref.path ? `path:${normalizePath(focused.ref.path, platform)}` : null
  ]
  return [...new Set(keys.filter((k): k is string => Boolean(k)))]
}

/** One focus snapshot's identity: the same workspace has the focus when two snapshots give the same key. */
function focusKey(focused: FocusedWorkspace): string {
  return JSON.stringify([focused.ref.id, focused.contextId, focused.ref.path])
}

type CompareRecord = CompareResolved & { workspaces: string[] }

/**
 * How a `shot.readImageChunk` request is checked: a custom editor (the compare tab) always by
 * the comparison its token names, whether or not it sends one; a panel by the focused workspace,
 * or by a comparison when it names one.
 */
export function shotReadRoute(surface: string | undefined, compareToken: unknown): 'compare' | 'focused' {
  return surface === 'editor' || compareToken != null ? 'compare' : 'focused'
}

type HookShot = { path: string; at: number; workspaceId: string | null; terminalId: string | null }

/** Files, commits and what needs the person, for one session. */
type SessionExtras = {
  files: ListedFile[]
  commits: CommitRef[]
  git: boolean
  attention: AttentionItem[]
  progress: Progress | null
}

/**
 * The time a session's commits are looked for in: from a little before its first event to a
 * little after its last one (now, while it runs). Null when the session has no known start.
 */
export function commitWindow(
  parsed: Pick<ParsedTranscript, 'startedAt' | 'updatedAt'> | null,
  info: Pick<SessionInfo, 'createdAt' | 'updatedAt' | 'running'> | null,
  now: number
): { from: number; to: number } | null {
  const start = parsed?.startedAt ?? info?.createdAt ?? null
  if (!start) return null
  const end = info?.running ? now : Math.min(now, (parsed?.updatedAt ?? info?.updatedAt ?? now) + COMMIT_TAIL_MS)
  return { from: start - COMMIT_LEAD_MS, to: Math.max(end, start) }
}

function hostError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

export function createWorker(deps: WorkerDeps) {
  let disposeCurrent: (() => Promise<void>) | null = null

  function activate(orca: OrcaWorkerApi): void {
    const log = (message: string) => orca.log(message)
    const platform = deps.env.platform
    const cli = new OrcaReader(deps.orca ?? noOrca, deps.now)
    const bots: BotCenter = new BotCenter({
      cli,
      now: deps.now,
      platform,
      rows: () => tracker.workspaceRows(),
      agentsIn: async (workspaceId) => (await orca.host.call('agents.list', { workspaceId })).agents,
      log
    })
    const tracker: SessionTracker = new SessionTracker({
      host: orca.host,
      env: deps.env,
      log,
      botChats: (home, fresh) => bots.chats(home, fresh)
    })
    /** The images frames may read, by the random ids the worker gave them. */
    const registry = new ShotRegistry(deps.env.platform)
    /**
     * Shots last listed, by listing (focused workspace and session) then id: what `compare.open`
     * may name. A listing replaces only its own: no id listed for another workspace or chat, or
     * left out by a filter, can be named.
     */
    const listedShots = new Map<string, Map<string, Shot>>()
    const listingKey = (focused: FocusedWorkspace, key: string | null) =>
      `${workspaceKeys(focused, deps.env.platform)[0] ?? ''}|${key ?? ''}`
    /** Comparisons opened by this worker, by the token in their file, with the workspace they belong to. */
    const compares = new Map<string, CompareRecord>()
    const forgetCompare = (token: string) => {
      const record = compares.get(token)
      if (!record) return
      compares.delete(token)
      registry.unpin(record.before.shotId)
      if (record.after) registry.unpin(record.after.shotId)
    }

    /** The focused workspace, remembered for a moment: image chunks ask for it many times a second. */
    let focusCache: { at: number; value: Promise<FocusedWorkspace | null> } | null = null
    const focusedNow = (): Promise<FocusedWorkspace | null> => {
      if (!focusCache || Date.now() - focusCache.at > FOCUS_CACHE_MS) {
        focusCache = { at: Date.now(), value: tracker.focusedWorkspace().catch(() => null) }
      }
      return focusCache.value
    }
    const engine = new SummaryEngine({
      runner: deps.runner,
      now: deps.now,
      log,
      store: {
        get: async (key) => ((await orca.storage.get(`summary:${key}`)) as CachedSummary | null) ?? null,
        set: async (key, value) => orca.storage.set(`summary:${key}`, value)
      },
      onUpdate: (card: InfoCard) => orca.panels.post('summary.updated', card)
    })

    const settings = async () => {
      try {
        return (await orca.settings.get()) as Record<string, unknown>
      } catch {
        return {}
      }
    }

    const screenshotsRoot = async () => {
      const raw = (await settings()).screenshotsDir
      const dir = typeof raw === 'string' && raw.trim() ? raw.trim() : '~/screenshots'
      return expandHome(dir, deps.env.home, deps.env.platform)
    }

    const hookShots = async (): Promise<HookShot[]> => {
      const value = await orca.storage.get(HOOK_SHOTS_KEY)
      return Array.isArray(value) ? (value as HookShot[]) : []
    }

    const notInWorkspace = () => hostError('not_found', 'That session is not in the focused workspace')
    /**
     * The focus generation: one more at each `workspace.changed` that names another focused
     * workspace (or none), not for terminals opened, closed or renamed in the same one. A request
     * that opens a file takes it first; a change seen at any point after, even while
     * `workspace.readContext` or `workspace.list` was still answering, refuses the open.
     */
    let focusSeq = 0
    let focusSeen: string | null = null
    const noteFocus = (context: { workspaceId?: string; branch: string; displayName: string } | null | undefined) => {
      const seen = context ? JSON.stringify([context.workspaceId ?? null, context.branch, context.displayName]) : 'none'
      if (seen !== focusSeen) focusSeq += 1
      focusSeen = seen
    }
    const sameGeneration = (seq: number) => {
      if (focusSeq !== seq) throw notInWorkspace()
    }
    /**
     * The focus read once more, after every wait of a check and right before `editor.open`: a
     * focus that moved while the CLI or the host answered, or a focus change Orca announced while
     * this read waited on `workspace.readContext` and `workspace.list`, refuses the open.
     */
    const stillFocused = async (focused: FocusedWorkspace, seq: number): Promise<FocusedWorkspace> => {
      sameGeneration(seq)
      const now = await tracker.focusedWorkspace()
      sameGeneration(seq)
      if (
        !now ||
        focusKey(now) !== focusKey(focused) ||
        now.ref.id !== focused.ref.id ||
        now.contextId !== focused.contextId ||
        now.hostId !== focused.hostId
      ) {
        throw notInWorkspace()
      }
      return now
    }
    /** `editor.open`, only while no focus change came since `seq`: nothing waits between the check and the call. */
    const openInEditor = (seq: number, workspaceId: string, path: string) => {
      sameGeneration(seq)
      return orca.host.call('editor.open', { workspaceId, path })
    }
    const notOneOfItsFiles = () => hostError('not_permitted', 'That file is not one this session wrote')

    /**
     * One focus snapshot per request: the session check and every shot id the request gives out
     * use the same workspace, even when the focus moves while the request runs.
     */
    const focusedSession = async (key: unknown): Promise<{ focused: FocusedWorkspace; key: string } | null> => {
      if (!isSessionKey(key)) return null
      const focused = await tracker.focusedWorkspace()
      if (!focused || !(await tracker.belongsToFocused(key, focused))) return null
      return { focused, key }
    }

    /** Set when the worker starts to stop: no compare file is created after that. */
    let closing = false

    /**
     * The stored list of compare files this worker owns is read and written by one task at a
     * time: two comparisons opened at once must not each write the list without the other's file.
     */
    let ownedQueue: Promise<unknown> = Promise.resolve()
    const withOwnedFiles = <T>(task: () => Promise<T>): Promise<T> => {
      const run = ownedQueue.then(task, task)
      ownedQueue = run.catch(() => undefined)
      return run
    }

    /**
     * Removes the compare files this worker created and stored, all but the newest `keep`, and
     * stores the rest (with the ones it could not remove). Call inside `withOwnedFiles`.
     */
    const removeOwnedNow = async (keep = 0): Promise<number> => {
      const owned = ownedFiles(await orca.storage.get(COMPARE_FILES_KEY).catch(() => null))
      const old = owned.slice(0, Math.max(0, owned.length - keep))
      if (!old.length) return 0
      const done = new Set(removeCompareFiles(old, deps.env.platform).map((f) => f.path))
      const left: OwnedCompareFile[] = owned.filter((f) => !done.has(f.path))
      await orca.storage.set(COMPARE_FILES_KEY, left).catch(() => undefined)
      return done.size
    }
    const cleanupOwned = () => withOwnedFiles(() => removeOwnedNow())

    // ---- posts, debounced so a burst of agent events is one refresh ----
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const postSoon = (event: 'sessions.changed' | 'active.changed', reason: string) => {
      if (timers.has(event)) return
      timers.set(
        event,
        setTimeout(() => {
          timers.delete(event)
          orca.panels.post(event, { reason })
        }, 400)
      )
    }

    type ChatContext = {
      home: BotHome
      chatId: string
      items: Awaited<ReturnType<BotCenter['chatPlaces']>>['items']
      places: ChatPlace[]
    }
    /**
     * A bot chat's items and workers, when `key` is a chat of the focused bot home; null for a
     * coding session. When the `orca` CLI cannot answer, a chat has no items and no workers.
     */
    const chatContext = async (focused: FocusedWorkspace, key: string): Promise<ChatContext | null> => {
      const chat = tracker.chat(key)
      // Only a bot home on this computer: a paired host's bot is never read.
      const home = chat && isLocalHost(focused.hostId) ? botHomeOf(focused.ref.path, platform) : null
      if (!chat || !home) return null
      try {
        return { home, chatId: chat.id, ...(await bots.chatPlaces(home, chat)) }
      } catch (error) {
        log(`bot chat ${chat.id} not read: ${error instanceof Error ? error.message : String(error)}`)
        return { home, chatId: chat.id, items: [], places: [] }
      }
    }

    /**
     * The parts of a worker's workspace transcripts that are its dispatch: a transcript whose
     * prompt hands it one of the place's dispatch ids, from that prompt until a prompt hands it
     * another dispatch, and never outside the time the CLI says the worker ran. A transcript that
     * no prompt ties to the dispatch adds nothing.
     */
    const dispatchScopes = (place: ChatPlace, folder: string): DispatchScope[] => {
      const ids = new Set(place.dispatchIds)
      if (!ids.size) return []
      const lo = place.startedAt !== null ? place.startedAt - COMMIT_LEAD_MS : -Infinity
      const hi = place.settledAt !== null ? place.settledAt + COMMIT_TAIL_MS : Infinity
      const out: DispatchScope[] = []
      for (const parsed of tracker.folderTranscripts(folder, WORKER_TRANSCRIPTS)) {
        const marks = parsed.dispatches ?? []
        const first = marks.findIndex((m) => ids.has(m.id))
        if (first < 0) continue
        const next = marks.slice(first + 1).find((m) => !ids.has(m.id))
        const from = Math.max(marks[first]!.at, lo)
        const to = Math.min(next ? next.at : Infinity, hi)
        if (from <= to) out.push({ parsed, from, to, terminal: marks[first]!.terminal ?? null })
      }
      return out
    }
    const inScope = (at: number, scope: Pick<DispatchScope, 'from' | 'to'>) => at >= scope.from && at <= scope.to
    /** A hook detection made in the terminal of the worker a dispatch scope belongs to, within that scope. */
    const hookOfDispatch = (hook: HookShot, scopes: readonly DispatchScope[]) =>
      !!hook.terminalId &&
      scopes.some(
        (scope) => scope.terminal !== null && sameTerminal(hook.terminalId!, scope.terminal) && inScope(hook.at, scope)
      )

    /**
     * A worker workspace's own convention folders: by its workspace name and folder name, never its
     * project's (`<root>/<project>`), which every checkout of the project shares. A name that is the
     * project's too is left out.
     */
    const workerShotDirs = (root: string, row: WorkspaceListRow, folder: string): string[] => {
      const base = folder
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop()
      const shared = new Set(conventionDirs(root, [row.project], platform).map((d) => normalizePath(d, platform)))
      return conventionDirs(root, [row.name, base], platform).filter((d) => !shared.has(normalizePath(d, platform)))
    }

    /** Live worker workspaces of a chat the worker may read: a local folder Orca lists, no bot home. */
    const livePlaces = (ctx: ChatContext | null): { place: ChatPlace; folder: string }[] =>
      (ctx?.places ?? [])
        .map((place) => ({ place, folder: placeFolder(place, platform) }))
        .filter((p): p is { place: ChatPlace; folder: string } => p.folder !== null)
        .slice(0, MAX_ROLLUP_WORKERS)

    /** Shots of the focused workspace: the convention folder, the session's transcript, and hook detections. */
    const workspaceShots = async (
      focused: FocusedWorkspace | null,
      key: string | null
    ): Promise<{ shots: Shot[]; folder: string | null }> => {
      if (!focused) return { shots: [], folder: null }
      const batch = registry.beginBatch()
      try {
        return await listWorkspaceShots(focused, key, batch)
      } finally {
        registry.endBatch(batch)
      }
    }

    const listWorkspaceShots = async (
      focused: FocusedWorkspace,
      key: string | null,
      batch: number
    ): Promise<{ shots: Shot[]; folder: string | null }> => {
      const { ref } = focused
      // Every id given out here is tied to this workspace: a panel can read it only while it is focused.
      const approver = registry.scope(workspaceKeys(focused, deps.env.platform)[0] ?? '', batch)
      const root = await screenshotsRoot()
      const pathName = ref.path
        ? ref.path
            .replace(/[\\/]+$/, '')
            .split(/[\\/]/)
            .pop()
        : null
      const dirs = conventionDirs(root, [ref.project, ref.name, pathName], deps.env.platform)
      const folder = collectFolderShots(dirs, approver, deps.env.platform)
      const detected: DetectedImage[] = []
      if (key) {
        for (const image of tracker.transcript(key)?.imagePaths ?? []) detected.push({ ...image, source: 'transcript' })
      }
      // Only hook detections proven to come from this workspace; ones without a workspace are never shown.
      for (const shot of await hookShots()) {
        if (shot.workspaceId && (shot.workspaceId === ref.id || shot.workspaceId === focused.contextId)) {
          detected.push({ path: shot.path, at: shot.at, source: 'hook' })
        }
      }
      const auto = collectDetectedShots(detected, ref.path, deps.env.home, approver, deps.env.platform)
      // A bot chat adds its workers' shots, each only with proof it is that dispatch's: the images
      // the dispatch's own transcript names, the hook saw in the worker's workspace, or that sit in
      // the worker's own folder, all within the dispatch. Every id is still tied to the bot home.
      const fromWorkers: Shot[][] = []
      const ctx = key ? await chatContext(focused, key) : null
      // Collected unapproved, filtered, and only then approved for the bot home, each as the very
      // file first checked: a shot a filter leaves out never gets an id.
      const probe = probeApprover(platform)
      const hooks = await hookShots()
      for (const { place, folder: workerFolder } of livePlaces(ctx)) {
        const row = place.row!
        const scopes = dispatchScopes(place, workerFolder)
        if (!scopes.length) continue
        const inDispatch = (at: number) => scopes.some((scope) => inScope(at, scope))
        const images: DetectedImage[] = [
          // Each mention within its dispatch, newest first. A path the session mentions again after
          // the dispatch ended (a later dispatch saving to it) counts for this one only while the
          // file is still as it was then: written again after the end, it is the later dispatch's.
          ...scopes
            .flatMap((scope) =>
              scope.parsed.imagePaths
                .filter((image) => inScope(image.at, scope))
                .map((image) => ({
                  ...image,
                  source: 'transcript' as const,
                  ...(scope.parsed.imagePaths.some((o) => o.path === image.path && o.at > scope.to)
                    ? { notAfter: scope.to }
                    : {})
                }))
            )
            .sort((a, b) => b.at - a.at),
          // A hook detection counts only from the dispatch worker's own terminal, while it ran: another
          // agent in the same workspace, or one the hook could not place in a terminal, adds nothing.
          ...hooks
            .filter((h) => h.workspaceId === row.id && hookOfDispatch(h, scopes))
            .map((h) => ({ path: h.path, at: h.at, source: 'hook' as const }))
        ]
        const seen = collectDetectedShots(images, workerFolder, deps.env.home, probe, platform)
        const own = collectFolderShots(workerShotDirs(root, row, workerFolder), probe, platform).filter((s) =>
          inDispatch(s.at)
        )
        fromWorkers.push(approveShots([...own, ...seen], approver).map((s) => ({ ...s, worker: row.name })))
      }
      const shots = mergeShots([folder, auto, ...fromWorkers], deps.env.platform).slice(0, MAX_LISTED_SHOTS)
      const listing = listingKey(focused, key)
      listedShots.delete(listing)
      listedShots.set(listing, new Map(shots.map((s) => [s.id, s])))
      while (listedShots.size > MAX_LISTINGS) listedShots.delete(listedShots.keys().next().value!)
      return { shots, folder: dirs[0] ?? null }
    }

    /** Files and commits per session, until its transcript changes or `EXTRAS_TTL_MS` passes. */
    const extrasCache = new Map<string, { stamp: string; at: number; commits: CommitRef[]; git: boolean }>()
    /**
     * The files each session's Deliverables last listed, with who each file was then (`device:inode`),
     * by focus and session: `file.open` opens only one of them, and only while it is still that file.
     */
    const approvedFiles = new Map<string, Map<string, string>>()
    /**
     * The worker files each bot chat's Deliverables last listed, by focus and chat, then by worker
     * and path: who each was then, and the worker workspace it is in.
     */
    const approvedWorkerFiles = new Map<string, Map<string, WorkerFileApproval>>()
    /** Merge commits found for a pull request in a checkout, kept a minute. */
    const mergeCache = new Map<string, { at: number; value: Promise<CommitRef | null> }>()
    const mergeOf = (path: string, number: number): Promise<CommitRef | null> => {
      const key = `${path}#${number}`
      const now = deps.now()
      const hit = mergeCache.get(key)
      if (hit && now - hit.at <= MERGE_CACHE_MS && now >= hit.at) return hit.value
      const value = mergeCommit(path, number, deps.git ?? runGit, platform)
      mergeCache.set(key, { at: now, value })
      if (mergeCache.size > 100) mergeCache.delete(mergeCache.keys().next().value!)
      return value
    }

    /**
     * A bot chat's Deliverables rolled up from the workers it started: the files their tools wrote
     * in their live workspaces, the commits made there while they worked, and the pull requests its
     * items and workers link, with the merge commit a registered checkout holds.
     */
    const chatRollup = async (ctx: ChatContext) => {
      const files: (ListedFile & { worker: string; approval: WorkerFileApproval })[] = []
      const commits: CommitRef[] = []
      const now = deps.now()
      for (const { place, folder } of livePlaces(ctx)) {
        const scopes = dispatchScopes(place, folder)
        const touches = scopes
          .flatMap((scope) => scope.parsed.files.filter((f) => inScope(f.at, scope)))
          .sort((a, b) => b.at - a.at)
        for (const f of workspaceFiles(touches, folder, platform)) {
          files.push({
            ...f,
            worker: place.id,
            approval: {
              identity: f.identity,
              root: folder,
              workspaceId: place.row!.id,
              botId: ctx.home.id,
              botName: ctx.home.name,
              chatId: ctx.chatId,
              placeId: place.id,
              dispatchIds: [...place.dispatchIds]
            }
          })
        }
        const started = place.startedAt ?? Math.min(...scopes.map((s) => s.parsed.startedAt ?? now), now)
        const to = place.settledAt ? Math.min(now, place.settledAt + COMMIT_TAIL_MS) : now
        const found = await sessionCommits(folder, started - COMMIT_LEAD_MS, to, deps.git ?? runGit, platform)
        commits.push(...found.commits.map((c) => ({ ...c, source: place.row!.name })))
      }
      const urls = [
        ...new Set([...ctx.items.flatMap((i) => i.prUrls), ...ctx.places.flatMap((p) => (p.prUrl ? [p.prUrl] : []))])
      ].slice(0, MAX_ROLLUP_PRS)
      const rows = urls.length ? await tracker.workspaceRows() : []
      const prs: PullRef[] = []
      for (const url of urls) {
        const parts = pullParts(url)
        let merged: CommitRef | null = null
        for (const row of parts ? repoRows(parts.repo, rows, platform) : []) {
          const found = await mergeOf(row.path, parts!.number)
          if (found) {
            merged = { ...found, source: row.name }
            break
          }
        }
        const item = ctx.items.find((i) => i.prUrls.includes(url))?.number ?? null
        prs.push({ url, label: pullLabel(url), item, merged })
      }
      return { files, commits, prs, workers: BotCenter.sources(ctx.places) }
    }

    /** Shots each session's timeline showed last, for the card's counts. */
    const shotCounts = new Map<string, number>()

    const sessionExtras = async (focused: FocusedWorkspace, key: string): Promise<SessionExtras> => {
      const info = tracker.info(key)
      const parsed = tracker.transcript(key)
      const now = deps.now()
      const path = focused.ref.path
      const stamp = JSON.stringify([path, parsed?.bytes ?? 0, parsed?.updatedAt ?? 0, info?.running ?? false])
      let cached = extrasCache.get(key)
      // Files are listed fresh each time (a few `lstat`s); only the `git log` run is kept a while.
      const files = workspaceFiles(parsed?.files ?? [], path, deps.env.platform)
      if (!cached || cached.stamp !== stamp || now - cached.at > EXTRAS_TTL_MS || now < cached.at) {
        const window = commitWindow(parsed, info, now)
        const { git, commits } =
          path && window
            ? await sessionCommits(path, window.from, window.to, deps.git ?? runGit, deps.env.platform)
            : { git: false, commits: [] }
        cached = { stamp, at: now, commits, git }
        extrasCache.set(key, cached)
        if (extrasCache.size > 30) extrasCache.delete(extrasCache.keys().next().value!)
      }
      return {
        files,
        commits: cached.commits,
        git: cached.git,
        attention: attentionFor(parsed, info, now),
        progress: parsed?.progress ?? null
      }
    }

    orca.panels.handle('sessions.list', async () => {
      const listed = await tracker.listSessions()
      const home = botHomeOf(listed.workspace?.path ?? null, platform)
      return within({
        ...listed,
        mode: home ? ('bot' as const) : ('workspace' as const),
        bot: home ? { id: home.id, name: home.name, agent: home.agent } : null
      })
    })

    orca.panels.handle('session.timeline', async ({ key: asked, before }): Promise<TimelineData> => {
      const session = await focusedSession(asked)
      if (!session) throw notInWorkspace()
      const { focused, key } = session
      const info = tracker.info(key)
      const parsed = tracker.transcript(key)
      const all = parsed?.turns ?? []
      const cursor = typeof before === 'number' && Number.isInteger(before) ? before : null
      const chat = tracker.chat(key)
      const { page, start } = pageBackward(
        all,
        cursor,
        chat ? TURN_BUDGET_BYTES - MILESTONE_BUDGET_BYTES : TURN_BUDGET_BYTES
      )
      // A bot chat's agent mail (workers reporting, other bots replying) is drawn as milestone rows.
      const copied = page.map((t) => ({ ...t, tools: [...t.tools] }))
      const turns = chat ? markMail(copied) : copied
      const last = turns[turns.length - 1]
      if (
        cursor === null &&
        last &&
        last.role === 'assistant' &&
        info?.running &&
        (info.state === 'waiting' || info.state === 'blocked')
      ) {
        last.state = 'waiting'
      }
      let shots: Shot[] = []
      let extras: Pick<TimelineData, 'commits' | 'attention' | 'progress' | 'stats'> = {
        commits: [],
        attention: [],
        progress: null,
        stats: null
      }
      let milestones: Milestone[] = []
      if (cursor === null && chat) {
        const ctx = await chatContext(focused, key)
        if (ctx) {
          const rows = chatMilestones(ctx.items, (d) => BotCenter.placeOf(ctx.places, d.ref, d.latest))
          // The newest milestones get the budget first: a long chat drops its oldest, never its latest.
          milestones = pageBackward(rows.slice(-MAX_MILESTONES), null, MILESTONE_BUDGET_BYTES).page
        }
      }
      if (cursor === null) {
        const listed = await workspaceShots(focused, key)
        const from = (parsed?.startedAt ?? info?.createdAt ?? 0) - SHOT_WINDOW_MS
        const to = (info?.running ? deps.now() : (parsed?.updatedAt ?? info?.updatedAt ?? deps.now())) + SHOT_WINDOW_MS
        const inSession = listed.shots.filter(
          (s) => s.source === 'transcript' || s.worker || (s.at >= from && s.at <= to)
        )
        shots = pageForward(inSession, 0, TIMELINE_SHOT_BUDGET_BYTES).page
        shotCounts.set(key, inSession.length)
        const found = await sessionExtras(focused, key)
        extras = fitItem(
          {
            commits: found.commits,
            attention: found.attention,
            progress: found.progress,
            stats: sessionStats(parsed, {
              files: found.files.length,
              commits: found.commits.length,
              shots: inSession.length
            })
          },
          TIMELINE_EXTRAS_BUDGET_BYTES
        )
      }
      return within({
        session: info,
        turns,
        shots,
        ...extras,
        ...(chat ? { milestones } : {}),
        userPromptCount: parsed?.userPromptCount ?? 0,
        olderCursor: start > 0 ? start : null,
        totalTurns: all.length,
        truncated: parsed?.truncated ?? false,
        window: parsed?.tailStart ?? 0
      })
    })

    orca.panels.handle('session.summary', async ({ key: asked, force, allowSummarize }) => {
      const session = await focusedSession(asked)
      if (!session) throw notInWorkspace()
      const { key, focused } = session
      const info = tracker.info(key)
      const parsed = tracker.transcript(key)
      const title = sessionTitle(parsed?.title ?? info?.title ?? key)
      const found = await sessionExtras(focused, key)
      const stats = sessionStats(parsed, {
        files: found.files.length,
        commits: found.commits.length,
        shots: shotCounts.get(key) ?? 0
      })
      return engine.card({ key, title, parsed, stats }, readSummarySettings(await settings()), {
        force: force === true,
        allowStart: allowSummarize === true
      })
    })

    orca.panels.handle('session.deliverables', async ({ key: asked }): Promise<Deliverables> => {
      const session = await focusedSession(asked)
      if (!session) throw notInWorkspace()
      const found = await sessionExtras(session.focused, session.key)
      const links: LinkRef[] = (tracker.transcript(session.key)?.links ?? []).filter(
        (l) => typeof l.url === 'string' && l.url.length <= MAX_CARD_URL_CHARS && !isSensitiveUrl(l.url)
      )
      const ctx = await chatContext(session.focused, session.key)
      const rolled = ctx ? await chatRollup(ctx) : null
      const commits = [...found.commits, ...(rolled?.commits ?? [])]
        .filter((c, i, all) => all.findIndex((o) => o.hash === c.hash) === i)
        .sort((a, b) => b.at - a.at)
        .slice(0, 100)
      const answer = fitItem(
        {
          files: [
            ...publicFiles(found.files),
            ...(rolled?.files ?? []).map(({ identity: _i, approval: _a, ...f }) => f)
          ],
          commits,
          links,
          git: found.git || commits.length > 0,
          ...(rolled ? { workers: rolled.workers, prs: rolled.prs } : {})
        },
        DELIVERABLES_BUDGET_BYTES
      )
      // Approved for `file.open`: the files this answer lists, each as the file it is now.
      const shown = new Set(answer.files.map((f) => `${f.worker ?? ''}\n${f.path}`))
      const approvalKey = `${focusKey(session.focused)}|${session.key}`
      approvedFiles.delete(approvalKey)
      approvedFiles.set(
        approvalKey,
        new Map(found.files.filter((f) => shown.has(`\n${f.path}`)).map((f) => [f.path, f.identity]))
      )
      if (approvedFiles.size > 30) approvedFiles.delete(approvedFiles.keys().next().value!)
      approvedWorkerFiles.delete(approvalKey)
      if (rolled) {
        approvedWorkerFiles.set(
          approvalKey,
          new Map(
            rolled.files
              .filter((f) => shown.has(`${f.worker}\n${f.path}`))
              .map((f) => [`${f.worker}\n${f.path}`, f.approval])
          )
        )
        if (approvedWorkerFiles.size > 30) approvedWorkerFiles.delete(approvedWorkerFiles.keys().next().value!)
      }
      return answer
    })

    orca.panels.handle('file.open', async ({ key: asked, path, worker }) => {
      if (typeof path !== 'string' || !path || path.length > 4096) throw notOneOfItsFiles()
      // Taken before the first focus read: any focus change from here on refuses the open.
      const seq = focusSeq
      const session = await focusedSession(asked)
      if (!session) throw notInWorkspace()
      const { focused, key } = session
      if (worker !== undefined && worker !== null) {
        if (typeof worker !== 'string' || worker.length > 200) throw notOneOfItsFiles()
        return openWorkerFile(focused, key, worker, path, seq)
      }
      // Only a file the panel was shown in this session's Deliverables, and only while it is the file it was then.
      const listed = approvedFiles.get(`${focusKey(focused)}|${key}`)?.get(path)
      if (!listed) throw notOneOfItsFiles()
      /**
       * Checked again right before each `editor.open`, never from a cache: the same workspace still
       * has the focus, the session is still in its freshly listed sessions, its transcript still
       * names the file, and the file is still the one listed (same device and inode, no link on the way).
       */
      const verify = async (): Promise<void> => {
        const now = await tracker.focusedWorkspace()
        if (
          !now ||
          focusKey(now) !== focusKey(focused) ||
          !(await tracker.belongsToFocused(key, now, { fresh: true }))
        ) {
          throw notInWorkspace()
        }
        await stillFocused(focused, seq)
        const files = workspaceFiles(tracker.transcript(key)?.files ?? [], now.ref.path, deps.env.platform)
        if (!files.some((f) => f.path === path)) throw notOneOfItsFiles()
        if (workspaceFileIdentity(now.ref.path, path, deps.env.platform) !== listed) throw notOneOfItsFiles()
      }
      if (!focused.ref.id) throw notOneOfItsFiles()
      await verify()
      try {
        await openInEditor(seq, focused.ref.id, path)
      } catch (error) {
        if (!focused.contextId || focused.contextId === focused.ref.id || focusSeq !== seq) throw error
        await verify()
        await openInEditor(seq, focused.contextId, path)
      }
      return { opened: true }
    })

    /**
     * A file a bot chat's worker wrote, opened in that worker's workspace: only one the chat's
     * Deliverables listed, and only after checking again, never from a cache, that the bot home
     * still has the focus, the chat is still listed, the workspace is still the same folder in
     * `workspace.list`, a transcript there still names the file, and it is still the same file.
     */
    const openWorkerFile = async (
      focused: FocusedWorkspace,
      key: string,
      worker: string,
      path: string,
      seq: number
    ): Promise<{ opened: boolean }> => {
      const listed = approvedWorkerFiles.get(`${focusKey(focused)}|${key}`)?.get(`${worker}\n${path}`)
      if (!listed) throw notOneOfItsFiles()
      const verify = async (): Promise<void> => {
        const now = await tracker.focusedWorkspace()
        if (
          !now ||
          focusKey(now) !== focusKey(focused) ||
          !isLocalHost(now.hostId) ||
          !(await tracker.belongsToFocused(key, now, { fresh: true }))
        ) {
          throw notInWorkspace()
        }
        // The same local bot and the same chat as when the file was listed.
        const home = botHomeOf(now.ref.path, platform)
        const chat = tracker.chat(key)
        if (!home || home.id !== listed.botId || home.name !== listed.botName || chat?.id !== listed.chatId) {
          throw notOneOfItsFiles()
        }
        // Read again from the CLI, no cache: the chat still links this worker's dispatch, and the
        // worker still works in that same workspace. A CLI that cannot answer refuses the file.
        let fresh: Awaited<ReturnType<BotCenter['chatPlaces']>>
        try {
          fresh = await bots.chatPlaces(home, chat, true)
        } catch {
          throw notOneOfItsFiles()
        }
        const place = fresh.places.find(
          (p) => p.id === listed.placeId && p.dispatchIds.some((d) => listed.dispatchIds.includes(d))
        )
        if (!place?.row || place.row.id !== listed.workspaceId || !samePath(place.row.path, listed.root, platform)) {
          throw notOneOfItsFiles()
        }
        const row = (await tracker.workspaceRows()).find((r) => r.id === listed.workspaceId)
        if (!row || !isLocalHost(row.hostId) || !samePath(row.path, listed.root, platform)) throw notOneOfItsFiles()
        // The CLI and the host took time to answer: the focus may have moved meanwhile. Nothing
        // waits between this read and `editor.open`, only the file checks below.
        await stillFocused(focused, seq)
        const touches = dispatchScopes(place, listed.root).flatMap((scope) =>
          scope.parsed.files.filter((f) => inScope(f.at, scope))
        )
        if (!workspaceFiles(touches, listed.root, platform).some((f) => f.path === path)) throw notOneOfItsFiles()
        if (workspaceFileIdentity(listed.root, path, platform) !== listed.identity) throw notOneOfItsFiles()
      }
      await verify()
      await openInEditor(seq, listed.workspaceId, path)
      return { opened: true }
    }

    // Compact questions, oldest first, within the answer; the total and a truncation flag tell the
    // panel how many wait when they do not all fit, so none goes missing in silence.
    orca.panels.handle('bots.overview', async (input) =>
      overviewAnswer(
        await bots.overview(
          Boolean(input && typeof input === 'object' && (input as { force?: unknown }).force === true)
        )
      )
    )

    orca.panels.handle('active.list', async () => within({ workspaces: await tracker.activeWorkspaces() }))

    orca.panels.handle('active.jump', async ({ workspaceId, terminalId }) => {
      if (terminalId) {
        try {
          const result = await orca.host.call('terminal.focus', { terminalId })
          if (result.focused) return { ok: true }
        } catch (error) {
          log(`terminal.focus failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      await orca.host.call('workspace.open', { workspaceId })
      return { ok: true }
    })

    orca.panels.handle('shots.list', async ({ key, cursor }) => {
      // A session of another workspace adds nothing: only this workspace's shots are listed.
      const focused = await tracker.focusedWorkspace()
      const sessionKey = isSessionKey(key) && (await tracker.belongsToFocused(key, focused)) ? key : null
      const { shots, folder } = await workspaceShots(focused, sessionKey)
      const { page, next } = pageForward(
        shots,
        typeof cursor === 'number' && Number.isInteger(cursor) ? cursor : 0,
        ANSWER_BUDGET_BYTES - 16 * 1024
      )
      return { shots: page, folder, nextCursor: next, total: shots.length }
    })

    orca.panels.handle('shot.readImageChunk', async ({ shotId, offset, compareToken }, context) => {
      if (typeof shotId !== 'string') throw hostError('invalid_params', 'bad shot id')
      const denied = () =>
        hostError('not_permitted', 'That shot is not part of the focused workspace or this comparison')
      if (shotReadRoute(context?.panel?.surface, compareToken) === 'compare') {
        // The compare editor reads only the two shots of the comparison its file names, in that comparison's workspace.
        const record = typeof compareToken === 'string' ? compares.get(compareToken) : undefined
        if (!record) throw hostError('not_found', 'This comparison has expired: open it again from the Timeline panel')
        if (shotId !== record.before.shotId && shotId !== record.after?.shotId) throw denied()
        if (!registry.allowedIn(shotId, record.workspaces)) throw denied()
      } else {
        const focused = await focusedNow()
        if (!focused || !registry.allowedIn(shotId, workspaceKeys(focused, deps.env.platform))) throw denied()
      }
      return readImageChunk(registry, shotId, offset, undefined, deps.env.platform)
    })

    orca.panels.handle('compare.open', async ({ before, after = null, key = null }) => {
      const focused = await tracker.focusedWorkspace()
      if (!focused?.ref.path || !focused.ref.id)
        throw hostError('unavailable', 'No focused workspace folder to open the comparison in')
      const workspaces = workspaceKeys(focused, deps.env.platform)
      // Every shot named must be one the last listing of this workspace and session showed; no
      // `after` shows `before` alone. Another chat's or workspace's listing does not count.
      const sessionKey = isSessionKey(key) && (await tracker.belongsToFocused(key, focused)) ? key : null
      const shown = listedShots.get(listingKey(focused, sessionKey))
      const listed = (id: unknown) =>
        typeof id === 'string' && registry.allowedIn(id, workspaces) ? (shown?.get(id) ?? null) : null
      const single = after === null || after === undefined
      const a = listed(before)
      const b = single ? null : listed(after)
      if (!a || (!single && !b)) {
        throw hostError(
          'invalid_params',
          single ? 'Pick a listed shot of this workspace to open' : 'Pick two listed shots of this workspace to compare'
        )
      }
      const workspacePath = focused.ref.path
      const token = newCompareToken()
      const owned = await withOwnedFiles(async () => {
        // The worker began to stop while this request waited: its last cleanup may have run already.
        if (closing) throw hostError('unavailable', 'Session Timeline is stopping: open the comparison again')
        const file = writeCompareFile(workspacePath, buildDescriptor(token), deps.now(), deps.env.platform)
        try {
          const stored = ownedFiles(await orca.storage.get(COMPARE_FILES_KEY))
          await orca.storage.set(COMPARE_FILES_KEY, [...stored, file])
        } catch (error) {
          // Not recorded, so no later cleanup would find it: the file goes now.
          removeCompareFiles([file], deps.env.platform)
          throw error
        }
        // Older files go, the newest few stay: another tab may still be opening one of them.
        await removeOwnedNow(KEEP_COMPARE_FILES)
        return file
      })
      const side = (shot: Shot): CompareSide => ({
        shotId: shot.id,
        title: shot.title,
        note: shot.note,
        at: shot.at,
        fileName: shot.fileName
      })
      compares.set(
        token,
        b
          ? { mode: 'compare', before: side(a), after: side(b), workspaces }
          : { mode: 'single', before: side(a), after: null, workspaces }
      )
      registry.pin(a.id)
      if (b) registry.pin(b.id)
      while (compares.size > MAX_COMPARES) forgetCompare(compares.keys().next().value!)
      const path = owned.path
      // editor.open takes a path relative to the workspace, with forward slashes.
      const relativePath = pathApi(deps.env.platform).relative(workspacePath, path).split(/[\\/]/).join('/')
      try {
        await orca.host.call('editor.open', { workspaceId: focused.ref.id, path: relativePath })
      } catch (error) {
        if (!focused.contextId || focused.contextId === focused.ref.id) throw error
        await orca.host.call('editor.open', { workspaceId: focused.contextId, path: relativePath })
      }
      return { opened: true, path, relativePath }
    })

    orca.panels.handle('compare.resolve', ({ token }) => {
      const found = typeof token === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(token) ? compares.get(token) : undefined
      if (!found || !registry.has(found.before.shotId) || (found.after && !registry.has(found.after.shotId))) {
        throw hostError('not_found', 'This comparison has expired: open it again from the Timeline panel')
      }
      const resolved: CompareResolved = found.after
        ? { mode: 'compare', before: found.before, after: found.after }
        : { mode: 'single', before: found.before, after: null }
      return resolved
    })

    // ---- status bar: who waits on the person, in every workspace, even while the panel is closed ----
    let statusShown = ''
    let botsShown = ''
    let statusTimer: ReturnType<typeof setTimeout> | null = null
    let statusRunning: Promise<void> | null = null
    const updateStatusBar = async () => {
      if (closing || !orca.host.has('statusBar.update')) return
      const agents = (await tracker.activeWorkspaces()).flatMap((w) => w.agents)
      const overview = await bots.overview().catch(() => null)
      const counts = overview?.available
        ? {
            needsYou: Math.max(overview.questionsTotal, overview.questions.length),
            workers: liveWorkers(overview),
            more: overview.questionsMore
          }
        : null
      // Not only the counts: a question replaced by another (same count) is a change too.
      const botStamp = botsSignature(overview) ?? ''
      if (counts && botStamp !== botsShown) orca.panels.post('bots.changed', counts)
      botsShown = botStamp
      const next = statusBarState(agents, counts)
      const stamp = JSON.stringify(next)
      if (stamp === statusShown || closing) return
      await orca.host.call('statusBar.update', { id: STATUS_BAR_ID, icon: 'activity', visible: true, ...next })
      statusShown = stamp
    }
    const statusSoon = () => {
      if (statusTimer || closing) return
      statusTimer = setTimeout(() => {
        statusTimer = null
        if (statusRunning) return statusSoon()
        statusRunning = updateStatusBar()
          .catch((error) => log(`status bar update failed: ${error instanceof Error ? error.message : String(error)}`))
          .finally(() => {
            statusRunning = null
          })
      }, 500)
    }
    const statusPoll = setInterval(statusSoon, STATUS_BAR_POLL_MS)
    statusSoon()

    // ---- events ----
    orca.events.on('workspace.changed', (event) => {
      noteFocus(event?.context)
      focusCache = null
      postSoon('sessions.changed', 'workspace')
    })
    orca.events.on('agent.status.changed', () => {
      postSoon('sessions.changed', 'agent')
      postSoon('active.changed', 'agent')
      statusSoon()
    })
    orca.events.on('workspace.created', () => {
      postSoon('active.changed', 'created')
      statusSoon()
    })
    orca.events.on('workspace.removed', () => {
      postSoon('active.changed', 'removed')
      statusSoon()
    })

    // ---- hook: observe tool results for images; never blocks the agent ----
    let hookQueue: Promise<void> = Promise.resolve()
    orca.hooks.on('agent.tool.after', (event) => {
      // A tool call Orca cannot place in a workspace is never recorded: its images would show everywhere.
      const workspaceId = event.workspaceId
      if (!workspaceId) return
      const mentioned = findImagePaths(`${jsonText(event.input, 50_000)}\n${jsonText(event.output, 50_000)}`)
      if (!mentioned.length) return
      hookQueue = hookQueue
        .then(async () => {
          const row = (await tracker.workspaceRows()).find((r) => r.id === workspaceId)
          if (!row?.path) return
          const found = collectDetectedShots(
            mentioned.map((path) => ({ path, at: deps.now(), source: 'hook' as const })),
            row.path,
            deps.env.home,
            registry.scope(workspaceId),
            deps.env.platform
          )
          if (!found.length) return
          const existing = await hookShots()
          const known = new Set(existing.map((s) => s.path))
          const added = found
            .filter((shot) => !known.has(shot.path))
            .map((shot) => ({
              path: shot.path,
              at: deps.now(),
              workspaceId,
              terminalId: event.terminalId ?? null
            }))
          if (!added.length) return
          await orca.storage.set(HOOK_SHOTS_KEY, [...added, ...existing].slice(0, MAX_HOOK_SHOTS))
          orca.panels.post('shots.changed', { count: added.length })
        })
        .catch((error) => log(`hook shot capture failed: ${error instanceof Error ? error.message : String(error)}`))
    })

    // ---- commands ----
    orca.commands.register('session-timeline.refreshSummary', async () => {
      const { selectedKey } = await tracker.listSessions()
      if (!selectedKey) return 'Session Timeline: no session in the focused workspace.'
      const info = tracker.info(selectedKey)
      const parsed = tracker.transcript(selectedKey)
      const card = await engine.card(
        { key: selectedKey, title: sessionTitle(parsed?.title ?? info?.title ?? selectedKey), parsed },
        readSummarySettings(await settings()),
        { force: true }
      )
      if (card.pending) return 'Session Timeline: summary refresh started.'
      return card.notice ?? 'Session Timeline: summary is up to date.'
    })

    orca.commands.register('session-timeline.cleanupCompare', async () => {
      const removed = await cleanupOwned()
      for (const token of [...compares.keys()]) forgetCompare(token)
      return `Session Timeline: removed ${removed} compare file(s).`
    })

    // Files a worker that stopped without deactivate left behind: only the ones it recorded as its own.
    void cleanupOwned().catch(() => undefined)

    disposeCurrent = async () => {
      // From here no compare file is created; the cleanup below waits for any being written.
      closing = true
      engine.dispose()
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      clearInterval(statusPoll)
      if (statusTimer) clearTimeout(statusTimer)
      statusTimer = null
      for (const token of [...compares.keys()]) forgetCompare(token)
      await cleanupOwned().catch(() => undefined)
    }
  }

  async function deactivate(): Promise<void> {
    const dispose = disposeCurrent
    disposeCurrent = null
    await dispose?.()
  }

  return { activate, deactivate }
}

const worker = createWorker({ env: defaultEnv(), runner: runClaude, now: () => Date.now(), orca: runOrca })

export default function activate(orca: OrcaWorkerApi): void {
  worker.activate(orca)
}

export function deactivate(): Promise<void> {
  return worker.deactivate()
}
