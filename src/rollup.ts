// What the worker knows of the local bots, from the read-only `orca bot` commands: a bot home's
// chats, the workers a chat started and where they work, and every bot's questions and workers.
import {
  botHomeOf,
  botQuestion,
  chatWorkers,
  nextCursor,
  parseBotList,
  parseChats,
  parseItems,
  parseWork,
  pullLabel,
  readBotJson,
  sameTerminal,
  type BotHome,
  type CliBot,
  type CliChat,
  type CliItem,
  type CliWork,
  type WorkerPlace
} from './bots.ts'
import { ANSWER_BUDGET_BYTES, pageForward, within } from './budget.ts'
import { CommandError } from './exec.ts'
import { cliNotice, type OrcaReader } from './orca-cli.ts'
import { isBotPath, normalizePath, pathApi } from './paths.ts'
import type { BotDecision, BotQuestion, BotsOverview, BotStatusRow, BotWorkerRow, WorkerSource } from './protocol.ts'
import { isLocalHost, type WorkspaceListRow } from './sessions.ts'

/** Bots read at once for the overview: each costs two `orca` runs. */
const OVERVIEW_CONCURRENCY = 3
const MAX_BOTS = 24
/** Needs you items read per bot: pages of 100, so an old question is never hidden behind newer items. */
const NEEDS_YOU_PAGE = 100
const MAX_NEEDS_YOU_PAGES = 5
/** The overview is read again after this long; the status bar polls every minute. */
export const OVERVIEW_TTL_MS = 30_000

type LiveAgent = { terminalId: string | null }

export type BotCenterDeps = {
  cli: OrcaReader
  now: () => number
  platform: NodeJS.Platform
  rows: () => Promise<WorkspaceListRow[]>
  agentsIn: (workspaceId: string) => Promise<LiveAgent[]>
  log?: (message: string) => void
}

/** A worker of a chat and the workspace it works in, when Orca still lists it. */
export type ChatPlace = {
  /** What the panel names it by: its dispatch id, else its work id. */
  id: string
  label: string
  agent: string | null
  state: string | null
  dispatchIds: string[]
  row: WorkspaceListRow | null
  startedAt: number | null
  settledAt: number | null
  prUrl: string | null
}

/** How `orca bot` names a bot: its id when known (a UUID is never read as a flag), else its name. */
export function botSelector(home: Pick<BotHome, 'id' | 'name'>): string {
  return home.id ?? home.name
}

/**
 * A worker's workspace in `workspace.list`, by the name `orca bot work list` gives: only a local
 * one, never a bot home, and only when exactly one row has that name.
 */
export function workerRow(name: string | null, rows: readonly WorkspaceListRow[]): WorkspaceListRow | null {
  if (!name) return null
  const found = rows.filter(
    (r) => r.name === name && (r.hostId === null || r.hostId === 'local') && r.path && !isBotPath(r.path)
  )
  return found.length === 1 ? found[0]! : null
}

/** Registered checkouts that may hold a repository's merge commits: same project or folder name, local, no bot home. */
export function repoRows(
  repo: string,
  rows: readonly WorkspaceListRow[],
  platform: NodeJS.Platform
): WorkspaceListRow[] {
  const name = repo.toLowerCase()
  const base = (p: string) => normalizePath(p, platform).split('/').pop() ?? ''
  return rows
    .filter((r) => (r.hostId === null || r.hostId === 'local') && r.path && !isBotPath(r.path))
    .filter((r) => (r.project ?? '').toLowerCase() === name || base(r.path).toLowerCase() === name)
    .sort((a, b) => Number(/^(main|master)$/.test(b.branch ?? '')) - Number(/^(main|master)$/.test(a.branch ?? '')))
    .slice(0, 2)
}

export class BotCenter {
  private readonly deps: BotCenterDeps
  private overviewCache: { at: number; value: Promise<BotsOverview> } | null = null

  constructor(deps: BotCenterDeps) {
    this.deps = deps
  }

  /**
   * The bot a home is, as this computer's `orca bot list` names it: by its id, else (no id in its
   * `bot.json`) by its name. A bot that list leaves out (another computer's or a paired server's)
   * is refused, so nothing of it is read.
   */
  async localBot(home: Pick<BotHome, 'id' | 'name'>, fresh = false): Promise<CliBot> {
    const bots = parseBotList(await this.deps.cli.read(['bot', 'list'], {}, fresh))
    const found = home.id ? bots.find((b) => b.id === home.id) : bots.find((b) => b.name === home.name)
    if (!found) throw new CommandError(`${home.name} is not a bot of this computer`, 'not_permitted')
    return found
  }

  async chats(home: BotHome, fresh = false): Promise<CliChat[]> {
    await this.localBot(home, fresh)
    return parseChats(await this.deps.cli.read(['bot', 'chats'], { '--bot': botSelector(home) }, fresh))
  }

  /** The items of one chat, open and closed (newest 50). */
  async chatItems(home: BotHome, chatId: string, fresh = false): Promise<CliItem[]> {
    return parseItems(
      await this.deps.cli.read(
        ['bot', 'item', 'list'],
        {
          '--bot': botSelector(home),
          '--chat': chatId,
          '--all': true,
          '--limit': '50'
        },
        fresh
      )
    )
  }

  async work(home: Pick<BotHome, 'id' | 'name'>, fresh = false): Promise<CliWork[]> {
    return parseWork(await this.deps.cli.read(['bot', 'work', 'list'], { '--bot': botSelector(home) }, fresh))
  }

  /** Every Needs you item of a bot, page after page (`--cursor`), up to `MAX_NEEDS_YOU_PAGES` pages. */
  async needsYou(home: Pick<BotHome, 'id' | 'name'>, fresh = false): Promise<CliItem[]> {
    return (await this.needsYouPages(home, fresh)).items
  }

  /** `needsYou`, and whether the CLI still had pages after the last one read (`more`). */
  async needsYouPages(home: Pick<BotHome, 'id' | 'name'>, fresh = false): Promise<{ items: CliItem[]; more: boolean }> {
    const out: CliItem[] = []
    let cursor: string | null = null
    let more = false
    for (let page = 0; page < MAX_NEEDS_YOU_PAGES; page++) {
      const result = await this.deps.cli.read(
        ['bot', 'item', 'list'],
        {
          '--bot': botSelector(home),
          '--status': 'needs_you',
          '--limit': String(NEEDS_YOU_PAGE),
          ...(cursor ? { '--cursor': cursor } : {})
        },
        fresh
      )
      out.push(...parseItems(result).filter((i) => i.status === 'needs_you'))
      const next = nextCursor(result)
      more = false
      if (!next || next === cursor) break
      cursor = next
      more = true
    }
    return { items: out.filter((item, i, all) => all.findIndex((o) => o.number === item.number) === i), more }
  }

  /**
   * The workers a chat started (its items' dispatches and the work asked for from it), each with
   * its workspace while Orca lists it. A settled worker whose workspace is gone keeps its title.
   */
  async chatPlaces(
    home: BotHome,
    chat: Pick<CliChat, 'id'>,
    fresh = false
  ): Promise<{ items: CliItem[]; places: ChatPlace[] }> {
    await this.localBot(home, fresh)
    const [items, work, rows] = await Promise.all([
      this.chatItems(home, chat.id, fresh),
      this.work(home, fresh).catch(() => [] as CliWork[]),
      this.deps.rows()
    ])
    const places = new Map<string, ChatPlace>()
    for (const w of chatWorkers(chat, items, work)) {
      const id = w.dispatchId ?? w.id
      places.set(id, {
        id,
        label: w.workspace ?? w.title,
        agent: w.agent,
        state: w.state,
        dispatchIds: w.dispatchId ? [w.dispatchId] : [],
        row: workerRow(w.workspace, rows),
        startedAt: w.startedAt,
        settledAt: null,
        prUrl: w.prUrl
      })
    }
    for (const item of items) {
      for (const d of item.dispatches) {
        const known = [...places.values()].find(
          (p) => p.dispatchIds.includes(d.ref) || (d.latest && p.dispatchIds.includes(d.latest))
        )
        if (known) {
          known.settledAt = d.settledAt ?? known.settledAt
          known.prUrl = known.prUrl ?? d.prUrl
          known.dispatchIds = [...new Set([...known.dispatchIds, d.ref, ...(d.latest ? [d.latest] : [])])]
          continue
        }
        places.set(d.ref, {
          id: d.ref,
          label: d.title || d.ref,
          agent: d.agent,
          state: d.state,
          dispatchIds: [d.ref, ...(d.latest ? [d.latest] : [])],
          row: null,
          startedAt: d.startedAt,
          settledAt: d.settledAt,
          prUrl: d.prUrl
        })
      }
    }
    return { items, places: [...places.values()] }
  }

  /** The worker place of a dispatch, as a milestone names it. */
  static placeOf(places: readonly ChatPlace[], ref: string, latest: string | null): WorkerPlace | null {
    const place = places.find((p) => p.dispatchIds.includes(ref) || (latest !== null && p.dispatchIds.includes(latest)))
    if (!place) return null
    return place.row
      ? { id: place.row.id, name: place.row.name, branch: place.row.branch, live: true }
      : { id: null, name: place.label, branch: null, live: false }
  }

  static sources(places: readonly ChatPlace[]): WorkerSource[] {
    return places.map((p) => ({
      id: p.id,
      label: p.row?.name ?? p.label,
      agent: p.agent,
      state: p.state,
      live: !!p.row
    }))
  }

  /** Every local bot, its Needs you questions and its workers; read again after `OVERVIEW_TTL_MS` or when forced. */
  overview(force = false): Promise<BotsOverview> {
    const now = this.deps.now()
    const cached = this.overviewCache
    if (cached && !force && now - cached.at <= OVERVIEW_TTL_MS && now >= cached.at) return cached.value
    const value = this.readOverview(force)
    this.overviewCache = { at: now, value }
    value.catch(() => {
      if (this.overviewCache?.value === value) this.overviewCache = null
    })
    return value
  }

  private async readOverview(fresh: boolean): Promise<BotsOverview> {
    const at = this.deps.now()
    let bots
    try {
      bots = parseBotList(await this.deps.cli.read(['bot', 'list'], {}, fresh)).slice(0, MAX_BOTS)
    } catch (error) {
      // A fixed sentence: never the CLI's own output, a path or an argument.
      return {
        available: false,
        notice: cliNotice(error),
        bots: [],
        questions: [],
        questionsTotal: 0,
        questionsTruncated: false,
        questionsMore: false,
        workers: [],
        at
      }
    }
    const rows = await this.deps.rows()
    // Each bot's home in Orca's sidebar, by the id (or name) in its `bot.json`, read as `botHomeOf`
    // reads the focused workspace: a folder under `~/.orca/bots/` or any other local folder whose
    // own checked `bot.json` names the bot. Only a home on this computer, never a paired host's
    // folder that only looks like one.
    const homes = new Map<string, WorkspaceListRow>()
    for (const row of rows) {
      if (!isLocalHost(row.hostId) || !row.path) continue
      const home = isBotPath(row.path)
        ? readBotJson(row.path, this.deps.platform)
        : row.kind === 'folder'
          ? botHomeOf(row.path, this.deps.platform)
          : null
      if (home?.id && !homes.has(`id:${home.id}`)) homes.set(`id:${home.id}`, row)
      if (home?.name && !homes.has(`name:${home.name}`)) homes.set(`name:${home.name}`, row)
    }
    const statuses: BotStatusRow[] = []
    const questions: BotQuestion[] = []
    const workers: BotWorkerRow[] = []
    let failed = 0
    let moreQuestions = false
    const queue = [...bots]
    const runOne = async () => {
      for (let bot = queue.shift(); bot; bot = queue.shift()) {
        const home = (bot.id && homes.get(`id:${bot.id}`)) || homes.get(`name:${bot.name}`) || null
        const selector = { id: bot.id, name: bot.name }
        let readFailed = false
        const failure =
          <T>(fallback: T) =>
          () => {
            readFailed = true
            return fallback
          }
        const [items, asking, work] = await Promise.all([
          this.deps.cli
            .read(['bot', 'item', 'list'], { '--bot': botSelector(selector) }, fresh)
            .then(parseItems)
            .catch(failure([] as CliItem[])),
          // Read apart, every page: the open list holds only the newest 50 items.
          this.needsYouPages(selector, fresh)
            .then(({ items: found, more }) => {
              if (more) moreQuestions = true
              return found
            })
            .catch(failure([] as CliItem[])),
          this.work(selector, fresh).catch(() => [] as CliWork[])
        ])
        if (readFailed) failed += 1
        let agents: LiveAgent[] = []
        if (asking.length && home) agents = await this.deps.agentsIn(home.id).catch(() => [])
        for (const item of asking) {
          const terminal = agents.find((a) => a.terminalId && item.chatId && sameTerminal(a.terminalId, item.chatId))
          const q = botQuestion(bot.name, item, {
            workspaceId: home?.id ?? null,
            terminalId: terminal?.terminalId ?? null
          })
          if (q) questions.push(q)
        }
        const live = work.filter((w) => /working|running|waiting|blocked|started/i.test(w.state))
        statuses.push({
          name: bot.name,
          agent: bot.agent,
          paused: bot.paused,
          openItems: Math.max(
            items.filter((i) => i.status !== 'done' && i.status !== 'canceled').length,
            asking.length
          ),
          needsYou: asking.length,
          working: live.length,
          workspaceId: home?.id ?? null
        })
        for (const w of work) {
          const row = workerRow(w.workspace, rows)
          workers.push({
            id: w.dispatchId ?? w.id,
            bot: bot.name,
            title: w.title,
            agent: w.agent,
            state: w.state,
            workspaceName: w.workspace,
            workspaceId: row?.id ?? null,
            branch: row?.branch ?? null,
            live: !!row,
            prUrl: w.prUrl,
            startedAt: w.startedAt
          })
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(OVERVIEW_CONCURRENCY, bots.length) }, runOne))
    const order = new Map(bots.map((b, i) => [b.name, i]))
    statuses.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0))
    questions.sort((a, b) => a.since - b.since)
    workers.sort((a, b) => Number(b.live) - Number(a.live) || (b.startedAt ?? 0) - (a.startedAt ?? 0))
    return {
      available: true,
      notice: failed ? `Could not read the items of ${failed} bot${failed > 1 ? 's' : ''}` : null,
      bots: statuses,
      questions,
      questionsTotal: questions.length,
      questionsTruncated: moreQuestions,
      questionsMore: moreQuestions,
      workers,
      at
    }
  }
}

/** One question as the overview sends it: its words cut short, a few decisions and choices. */
const QUESTION_CONTEXT_CHARS = 1500
const QUESTION_TEXT_CHARS = 300
const MAX_DECISIONS = 6
const MAX_OPTIONS = 8
/** Questions take this much of an overview answer, oldest first; workers the rest. */
export const QUESTIONS_BUDGET_BYTES = 320 * 1024
const MAX_OVERVIEW_WORKERS = 200

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** A question made compact for the overview answer. */
export function compactQuestion(q: BotQuestion): BotQuestion {
  const decision = (d: BotDecision): BotDecision => ({
    question: cut(d.question, QUESTION_TEXT_CHARS),
    multi: d.multi,
    options: d.options.slice(0, MAX_OPTIONS).map((o) => ({
      label: cut(o.label, QUESTION_TEXT_CHARS),
      description: o.description === null ? null : cut(o.description, QUESTION_TEXT_CHARS),
      recommended: o.recommended
    }))
  })
  return {
    ...q,
    title: cut(q.title, QUESTION_TEXT_CHARS),
    context: cut(q.context, QUESTION_CONTEXT_CHARS),
    decisions: q.decisions.slice(0, MAX_DECISIONS).map(decision)
  }
}

/**
 * The overview as one answer: questions compact and oldest first within `QUESTIONS_BUDGET_BYTES`,
 * never dropped in silence: `questionsTotal` keeps how many wait and `questionsTruncated` says
 * some are not in `questions`. Pure.
 */
export function fitOverview(overview: BotsOverview, budget = QUESTIONS_BUDGET_BYTES): BotsOverview {
  const compact = overview.questions.map(compactQuestion)
  const { page } = pageForward(compact, 0, budget)
  return {
    ...overview,
    questions: page,
    questionsTotal: Math.max(overview.questionsTotal, overview.questions.length),
    questionsTruncated: overview.questionsTruncated || page.length < compact.length,
    workers: overview.workers.slice(0, MAX_OVERVIEW_WORKERS)
  }
}

/**
 * What the panel and the status bar must notice: the counts, and each question by its item, its
 * question event and when it changed. Two answers with the same counts but a question replaced
 * differ here.
 */
export function botsSignature(overview: BotsOverview | null): string | null {
  if (!overview?.available) return null
  return JSON.stringify({
    needsYou: overview.questionsTotal,
    truncated: overview.questionsTruncated,
    workers: liveWorkers(overview),
    questions: overview.questions.map((q) => [q.bot, q.item, q.eventId, q.since]),
    // Each worker as the Bots & Workers tab shows it: one replaced by another, or changing its
    // state, workspace or pull request, is a change even when the counts stay the same.
    shown: overview.workers.map((w) => [
      w.id,
      w.bot,
      w.title,
      w.state,
      w.live,
      w.workspaceId,
      w.workspaceName,
      w.branch,
      w.prUrl
    ])
  })
}

/**
 * The overview as the panel receives it: fitted (`fitOverview`), then cut to the whole answer's
 * budget (`within`). When that last cut leaves fewer questions than were fitted, or than wait in
 * all, `questionsTruncated` says so: the count the panel shows stays `questionsTotal`. Pure.
 */
export function overviewAnswer(overview: BotsOverview, budget = ANSWER_BUDGET_BYTES): BotsOverview {
  const fitted = fitOverview(overview)
  const sent = within(fitted, budget)
  const total = Math.max(fitted.questionsTotal, overview.questions.length)
  const cut = sent.questions.length < fitted.questions.length || sent.questions.length < total
  return {
    ...sent,
    questionsTotal: total,
    questionsTruncated: sent.questionsTruncated || fitted.questionsTruncated || cut
  }
}

/** Workers running now, for the status bar. */
export function liveWorkers(overview: BotsOverview): number {
  return overview.workers.filter((w) => w.live && /working|running/i.test(w.state)).length
}

/** `owner/repo#n` of a pull request URL: the repository's name and the number, or null. */
export function pullParts(url: string): { repo: string; number: number } | null {
  const m = /^([^/]+)\/([^#]+)#(\d+)$/.exec(pullLabel(url))
  return m ? { repo: m[2]!, number: Number(m[3]) } : null
}

/** A worker workspace's folder, when it is a plain local folder the worker may read from. */
export function placeFolder(place: ChatPlace, platform: NodeJS.Platform): string | null {
  const path = place.row?.path
  if (!path || isBotPath(path)) return null
  return pathApi(platform).isAbsolute(path) ? path : null
}
