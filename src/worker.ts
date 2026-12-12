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
import { runClaude, type ClaudeRunner } from './exec.ts'
import { findImagePaths } from './extract.ts'
import { runGit, sessionCommits, type GitRunner } from './git.ts'
import { jsonText, type ParsedTranscript } from './parsers/builder.ts'
import { defaultEnv, expandHome, normalizePath, pathApi, type LocalEnv } from './paths.ts'
import type {
  AttentionItem,
  CommitRef,
  CompareResolved,
  CompareSide,
  Deliverables,
  FileDeliverable,
  InfoCard,
  LinkRef,
  Progress,
  SessionInfo,
  Shot,
  TimelineData
} from './protocol.ts'
import { isSessionKey, SessionTracker, sessionTitle, type FocusedWorkspace } from './sessions.ts'
import {
  collectDetectedShots,
  collectFolderShots,
  conventionDirs,
  mergeShots,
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
}

const HOOK_SHOTS_KEY = 'hookShots'
const COMPARE_FILES_KEY = 'compareFiles'
const MAX_HOOK_SHOTS = 300
const SHOT_WINDOW_MS = 10 * 60 * 1000
/** A timeline answer: turns, shots and the first page's extras together stay within `ANSWER_BUDGET_BYTES`. */
const TURN_BUDGET_BYTES = 352 * 1024
const TIMELINE_SHOT_BUDGET_BYTES = 96 * 1024
const TIMELINE_EXTRAS_BUDGET_BYTES = 48 * 1024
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
    const tracker = new SessionTracker({ host: orca.host, env: deps.env, log })
    /** The images frames may read, by the random ids the worker gave them. */
    const registry = new ShotRegistry(deps.env.platform)
    /** Shots last listed, by id: what `compare.open` may name. */
    const listedShots = new Map<string, Shot>()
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
      const shots = mergeShots([folder, auto], deps.env.platform).slice(0, MAX_LISTED_SHOTS)
      for (const id of listedShots.keys()) if (!registry.has(id)) listedShots.delete(id)
      for (const shot of shots) listedShots.set(shot.id, shot)
      return { shots, folder: dirs[0] ?? null }
    }

    /** Files and commits per session, until its transcript changes or `EXTRAS_TTL_MS` passes. */
    const extrasCache = new Map<string, { stamp: string; at: number; commits: CommitRef[]; git: boolean }>()
    /**
     * The files each session's Deliverables last listed, with who each file was then (`device:inode`),
     * by focus and session: `file.open` opens only one of them, and only while it is still that file.
     */
    const approvedFiles = new Map<string, Map<string, string>>()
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

    orca.panels.handle('sessions.list', async () => within(await tracker.listSessions()))

    orca.panels.handle('session.timeline', async ({ key: asked, before }): Promise<TimelineData> => {
      const session = await focusedSession(asked)
      if (!session) throw notInWorkspace()
      const { focused, key } = session
      const info = tracker.info(key)
      const parsed = tracker.transcript(key)
      const all = parsed?.turns ?? []
      const cursor = typeof before === 'number' && Number.isInteger(before) ? before : null
      const { page, start } = pageBackward(all, cursor, TURN_BUDGET_BYTES)
      const turns = page.map((t) => ({ ...t, tools: [...t.tools] }))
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
      if (cursor === null) {
        const listed = await workspaceShots(focused, key)
        const from = (parsed?.startedAt ?? info?.createdAt ?? 0) - SHOT_WINDOW_MS
        const to = (info?.running ? deps.now() : (parsed?.updatedAt ?? info?.updatedAt ?? deps.now())) + SHOT_WINDOW_MS
        const inSession = listed.shots.filter((s) => s.source === 'transcript' || (s.at >= from && s.at <= to))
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
      const answer = fitItem(
        { files: publicFiles(found.files), commits: found.commits, links, git: found.git },
        DELIVERABLES_BUDGET_BYTES
      )
      // Approved for `file.open`: the files this answer lists, each as the file it is now.
      const shown = new Set(answer.files.map((f) => f.path))
      const approvalKey = `${focusKey(session.focused)}|${session.key}`
      approvedFiles.delete(approvalKey)
      approvedFiles.set(
        approvalKey,
        new Map(found.files.filter((f) => shown.has(f.path)).map((f) => [f.path, f.identity]))
      )
      if (approvedFiles.size > 30) approvedFiles.delete(approvedFiles.keys().next().value!)
      return answer
    })

    orca.panels.handle('file.open', async ({ key: asked, path }) => {
      if (typeof path !== 'string' || !path || path.length > 4096) throw notOneOfItsFiles()
      const session = await focusedSession(asked)
      if (!session) throw notInWorkspace()
      const { focused, key } = session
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
        const files = workspaceFiles(tracker.transcript(key)?.files ?? [], now.ref.path, deps.env.platform)
        if (!files.some((f) => f.path === path)) throw notOneOfItsFiles()
        if (workspaceFileIdentity(now.ref.path, path, deps.env.platform) !== listed) throw notOneOfItsFiles()
      }
      if (!focused.ref.id) throw notOneOfItsFiles()
      await verify()
      try {
        await orca.host.call('editor.open', { workspaceId: focused.ref.id, path })
      } catch (error) {
        if (!focused.contextId || focused.contextId === focused.ref.id) throw error
        await verify()
        await orca.host.call('editor.open', { workspaceId: focused.contextId, path })
      }
      return { opened: true }
    })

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

    orca.panels.handle('compare.open', async ({ before, after = null }) => {
      const focused = await tracker.focusedWorkspace()
      if (!focused?.ref.path || !focused.ref.id)
        throw hostError('unavailable', 'No focused workspace folder to open the comparison in')
      const workspaces = workspaceKeys(focused, deps.env.platform)
      // Every shot named must be one listed for the focused workspace; no `after` shows `before` alone.
      const listed = (id: unknown) =>
        typeof id === 'string' && registry.allowedIn(id, workspaces) ? (listedShots.get(id) ?? null) : null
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
    let statusTimer: ReturnType<typeof setTimeout> | null = null
    let statusRunning: Promise<void> | null = null
    const updateStatusBar = async () => {
      if (closing || !orca.host.has('statusBar.update')) return
      const agents = (await tracker.activeWorkspaces()).flatMap((w) => w.agents)
      const next = statusBarState(agents)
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
    orca.events.on('workspace.changed', () => {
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

const worker = createWorker({ env: defaultEnv(), runner: runClaude, now: () => Date.now() })

export default function activate(orca: OrcaWorkerApi): void {
  worker.activate(orca)
}

export function deactivate(): Promise<void> {
  return worker.deactivate()
}
