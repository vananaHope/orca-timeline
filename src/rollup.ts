// What the worker knows of the local bots, from the read-only `orca bot` commands: a bot home's
// chats, the workers a chat started and where they work, and every bot's questions and workers.
import {
  botQuestion,
  chatWorkers,
  parseBotList,
  parseChats,
  parseItems,
  parseWork,
  pullLabel,
  readBotJson,
  sameTerminal,
  type BotHome,
  type CliChat,
  type CliItem,
  type CliWork,
  type WorkerPlace
} from './bots.ts'
import type { OrcaReader } from './orca-cli.ts'
import { isBotPath, normalizePath, pathApi } from './paths.ts'
import type { BotQuestion, BotsOverview, BotStatusRow, BotWorkerRow, WorkerSource } from './protocol.ts'
import type { WorkspaceListRow } from './sessions.ts'

/** Bots read at once for the overview: each costs two `orca` runs. */
const OVERVIEW_CONCURRENCY = 3
const MAX_BOTS = 24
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

  async chats(home: BotHome): Promise<CliChat[]> {
    return parseChats(await this.deps.cli.read(['bot', 'chats'], { '--bot': botSelector(home) }))
  }

  /** The items of one chat, open and closed (newest 50). */
  async chatItems(home: BotHome, chatId: string): Promise<CliItem[]> {
    return parseItems(
      await this.deps.cli.read(['bot', 'item', 'list'], {
        '--bot': botSelector(home),
        '--chat': chatId,
        '--all': true,
        '--limit': '50'
      })
    )
  }

  async work(home: Pick<BotHome, 'id' | 'name'>): Promise<CliWork[]> {
    return parseWork(await this.deps.cli.read(['bot', 'work', 'list'], { '--bot': botSelector(home) }))
  }

  /**
   * The workers a chat started (its items' dispatches and the work asked for from it), each with
   * its workspace while Orca lists it. A settled worker whose workspace is gone keeps its title.
   */
  async chatPlaces(
    home: BotHome,
    chat: Pick<CliChat, 'id' | 'title'>
  ): Promise<{ items: CliItem[]; places: ChatPlace[] }> {
    const [items, work, rows] = await Promise.all([
      this.chatItems(home, chat.id),
      this.work(home).catch(() => [] as CliWork[]),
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
      const notice = error instanceof Error ? error.message : String(error)
      return { available: false, notice, bots: [], questions: [], workers: [], at }
    }
    const rows = await this.deps.rows()
    // Each bot's home in Orca's sidebar, by the id (or name) in its `bot.json`.
    const homes = new Map<string, WorkspaceListRow>()
    for (const row of rows) {
      if (!row.path || !isBotPath(row.path)) continue
      const home = readBotJson(row.path, this.deps.platform)
      if (home?.id) homes.set(`id:${home.id}`, row)
      if (home?.name) homes.set(`name:${home.name}`, row)
    }
    const statuses: BotStatusRow[] = []
    const questions: BotQuestion[] = []
    const workers: BotWorkerRow[] = []
    let failed = 0
    const queue = [...bots]
    const runOne = async () => {
      for (let bot = queue.shift(); bot; bot = queue.shift()) {
        const home = (bot.id && homes.get(`id:${bot.id}`)) || homes.get(`name:${bot.name}`) || null
        const selector = { id: bot.id, name: bot.name }
        const [items, work] = await Promise.all([
          this.deps.cli
            .read(['bot', 'item', 'list'], { '--bot': botSelector(selector) }, fresh)
            .then(parseItems)
            .catch(() => {
              failed += 1
              return [] as CliItem[]
            }),
          this.work(selector).catch(() => [] as CliWork[])
        ])
        const asking = items.filter((i) => i.status === 'needs_you')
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
          openItems: items.filter((i) => i.status !== 'done' && i.status !== 'canceled').length,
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
      workers,
      at
    }
  }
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
