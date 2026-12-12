// Orca bots read-only: the bot home a workspace is, the `orca bot … --json` answers read into plain
// data, a bot chat matched to its local transcript, and the milestones and questions shown for it.
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { cleanMessage } from './clean.ts'
import { agentKind, botRoot, hasUntrustedLink, normalizePath, pathApi } from './paths.ts'
import type {
  AgentKind,
  BotDecision,
  BotQuestion,
  ChatRef,
  MailRef,
  Milestone,
  QuestionOption,
  SessionInfo,
  Turn
} from './protocol.ts'
import { redact } from './redact.ts'

const MAX_BOT_JSON_BYTES = 64 * 1024
const TITLE_CHARS = 300
const TEXT_CHARS = 4000
/** A chat and a transcript whose last activity is this close are the same conversation. */
const MATCH_WINDOW_MS = 2 * 60 * 1000
/** A worker's `worker_done` mail and the CLI's record of that worker finishing are one event. */
export const SAME_EVENT_MS = 10 * 60 * 1000

/** One line of text to show: secrets masked first (before folding and cutting), then cut to `max`. */
function text(value: unknown, max = TITLE_CHARS): string {
  if (typeof value !== 'string') return ''
  const flat = redact(value.slice(0, 64 * 1024))
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** Multi-line text, secrets masked, cut to `max`. */
function body(value: unknown, max = TEXT_CHARS): string {
  if (typeof value !== 'string') return ''
  const masked = redact(value.slice(0, 64 * 1024).replace(/\r\n?/g, '\n')).trim()
  return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

// ---------- the bot home a workspace is ----------

export type BotHome = { root: string; id: string | null; name: string; agent: AgentKind | null }

/**
 * `bot.json` of a bot home: a plain file (no link or junction on its path), at most 64 KiB, with a
 * name. Null when it is missing or unreadable.
 */
export function readBotJson(folder: string, platform: NodeJS.Platform = process.platform): BotHome | null {
  const file = pathApi(platform).join(folder, 'bot.json')
  let fd: number | null = null
  try {
    if (hasUntrustedLink(file, platform)) return null
    const before = lstatSync(file)
    if (!before.isFile() || before.size > MAX_BOT_JSON_BYTES) return null
    fd = openSync(file, 'r')
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.ino !== before.ino || stat.size > MAX_BOT_JSON_BYTES) return null
    const buffer = Buffer.alloc(stat.size)
    readSync(fd, buffer, 0, stat.size, 0)
    const data = record(JSON.parse(buffer.toString('utf8')))
    const name = text(data?.name, 100)
    if (!name) return null
    const id = typeof data?.id === 'string' && /^[\w-]{1,64}$/.test(data.id) ? data.id : null
    return { root: folder, id, name, agent: agentKind(typeof data?.agent === 'string' ? data.agent : null) }
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/**
 * The bot whose home `workspacePath` is: an Orca bot home (`~/.orca/bots/<bot>`), or a folder with
 * its own `bot.json`. Null for a code workspace.
 */
export function botHomeOf(workspacePath: string | null, platform: NodeJS.Platform = process.platform): BotHome | null {
  if (!workspacePath) return null
  const root = botRoot(workspacePath)
  if (root) {
    // `botRoot` lower-cases; the bot's own folder is the workspace path cut at the same depth.
    const depth = root.split('/').length
    const folder = normalizePath(workspacePath, 'linux').split('/').slice(0, depth).join('/')
    const own = workspacePath
      .replace(/\\/g, '/')
      .split('/')
      .slice(0, depth)
      .join(platform === 'win32' ? '\\' : '/')
    const found = readBotJson(own || folder, platform)
    const dir = root.split('/').pop() ?? 'bot'
    return found ?? { root: own || folder, id: null, name: dir, agent: null }
  }
  return readBotJson(workspacePath, platform)
}

// ---------- `orca bot … --json` answers ----------

export type CliBot = { id: string | null; name: string; agent: AgentKind | null; paused: boolean; chats: number }

/**
 * `orca bot list --json`: this computer's bots. A paired server's or another computer's bots
 * (marked with the server or computer they live on) are left out.
 */
export function parseBotList(result: unknown): CliBot[] {
  const out: CliBot[] = []
  for (const raw of list(record(result)?.bots)) {
    const bot = record(raw)
    if (!bot) continue
    const remote = ['on', 'server', 'host', 'environment', 'client', 'onClient', 'remote', 'computer'].some(
      (key) => bot[key] !== undefined && bot[key] !== null && bot[key] !== false && bot[key] !== 'local'
    )
    const name = text(bot.name, 100)
    if (remote || !name) continue
    out.push({
      id: typeof bot.id === 'string' ? bot.id : null,
      name,
      agent: agentKind(typeof bot.agent === 'string' ? bot.agent : null),
      paused: bot.paused === true,
      chats: num(record(bot.chats)?.count) ?? 0
    })
  }
  return out
}

export type CliChat = ChatRef & { lastAsked: string; lastSaid: string; closed: boolean }

/** `orca bot chats --json`: the bot's open chats, newest first. */
export function parseChats(result: unknown): CliChat[] {
  const out: CliChat[] = []
  for (const raw of list(record(result)?.chats)) {
    const chat = record(raw)
    const id = typeof chat?.id === 'string' && /^[\w:-]{1,100}$/.test(chat.id) ? chat.id : null
    if (!chat || !id) continue
    const home = chat.home === true
    out.push({
      id,
      title: text(chat.title) || (home ? 'Home Chat' : 'Chat'),
      home,
      lastActivityAt: num(chat.lastActivityAt) ?? 0,
      lastAsked: typeof chat.lastAsked === 'string' ? chat.lastAsked.slice(0, 4000) : '',
      lastSaid: typeof chat.lastSaid === 'string' ? chat.lastSaid.slice(0, 4000) : '',
      closed: chat.closed === true
    })
  }
  return out.filter((c) => !c.closed).sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

export type CliDispatch = {
  ref: string
  /** The newest dispatch of a retried worker. */
  latest: string | null
  title: string
  state: string
  agent: string | null
  startedAt: number | null
  settledAt: number | null
  report: { subject: string; body: string } | null
  prUrl: string | null
}

export type ItemQuestion = { eventId: string | null; gist: string; context: string; decisions: BotDecision[] }

export type CliItem = {
  number: number
  title: string
  status: string
  chatId: string | null
  chatTitle: string | null
  question: ItemQuestion | null
  dispatches: CliDispatch[]
  prUrls: string[]
  createdAt: number
  updatedAt: number
  closedAt: number | null
}

/** `owner/repo#n`, `pr:owner/repo#n` or a GitHub pull request URL, as the URL the panel may open. */
export function pullUrl(ref: unknown): string | null {
  if (typeof ref === 'string') {
    const short = /^(?:pr:)?([\w.-]{1,100})\/([\w.-]{1,100})#(\d{1,7})$/.exec(ref.trim())
    if (short) return `https://github.com/${short[1]}/${short[2]}/pull/${short[3]}`
    const url = /^https:\/\/github\.com\/([\w.-]{1,100})\/([\w.-]{1,100})\/pull\/(\d{1,7})(?:[/?#].*)?$/.exec(
      ref.trim()
    )
    if (url) return `https://github.com/${url[1]}/${url[2]}/pull/${url[3]}`
    return null
  }
  const pr = record(ref)
  return pr ? pullUrl(pr.url ?? pr.ref ?? null) : null
}

/** `owner/repo#n` of a pull request URL `pullUrl` made. */
export function pullLabel(url: string): string {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(url)
  return m ? `${m[1]}/${m[2]}#${m[3]}` : url
}

function parseQuestion(raw: unknown): ItemQuestion | null {
  const q = record(raw)
  if (!q) return null
  const decisions: BotDecision[] = []
  for (const d of list(q.decisions).slice(0, 5)) {
    const decision = record(d)
    const question = text(decision?.question, 500)
    if (!decision || !question) continue
    const options: QuestionOption[] = []
    for (const r of list(decision.replies).slice(0, 8)) {
      const reply = record(r)
      const label = text(reply?.label, 150)
      if (!label) continue
      options.push({ label, description: text(reply?.detail, 500) || null, recommended: reply?.recommended === true })
    }
    decisions.push({ question, options, multi: decision.multi === true })
  }
  // The text usually ends with the decisions' own questions; they show once, above their options.
  const asked = new Set(decisions.map((d) => d.question.trim()))
  const context = body(q.text)
    .split(/\n{2,}/)
    .filter((part) => !asked.has(part.trim()))
    .join('\n\n')
  const gist = text(q.gist, 300) || decisions[0]?.question || text(q.text, 300)
  if (!gist && !decisions.length) return null
  const eventId = typeof q.eventId === 'string' && /^[\w:.-]{1,100}$/.test(q.eventId) ? q.eventId : null
  return { eventId, gist, context, decisions }
}

function parseItem(raw: unknown): CliItem | null {
  const item = record(raw)
  const number = num(item?.number)
  if (!item || number === null || !Number.isInteger(number) || number < 0) return null
  const chat = record(item.chat)
  const dispatches: CliDispatch[] = []
  const prUrls: string[] = []
  for (const l of list(item.links)) {
    const link = record(l)
    if (!link) continue
    if (link.kind === 'dispatch' && typeof link.ref === 'string') {
      // A worker on a paired server is not this computer's: its workspace is not here.
      if (link.host !== undefined && link.host !== null) continue
      const report = record(link.report)
      dispatches.push({
        ref: link.ref,
        latest: typeof link.latest === 'string' ? link.latest : null,
        title: text(link.title),
        state: text(link.state, 40) || 'unknown',
        agent: typeof link.agent === 'string' ? text(link.agent, 40) : null,
        startedAt: num(link.startedAt),
        settledAt: num(link.settledAt),
        report: report ? { subject: text(report.subject), body: body(report.body) } : null,
        prUrl: pullUrl(link.pr)
      })
    } else if (link.kind === 'pr') {
      const url = pullUrl(link.ref) ?? pullUrl(link.pr)
      if (url) prUrls.push(url)
    }
  }
  for (const d of dispatches) if (d.prUrl) prUrls.push(d.prUrl)
  return {
    number,
    title: text(item.title),
    status: text(item.status, 40),
    chatId: typeof chat?.id === 'string' ? chat.id : null,
    chatTitle: chat ? text(chat.title) || (chat.kind === 'home' ? 'Home Chat' : null) : null,
    question: parseQuestion(item.question),
    dispatches,
    prUrls: [...new Set(prUrls)],
    createdAt: num(item.createdAt) ?? 0,
    updatedAt: num(item.updatedAt) ?? num(item.lastActivityAt) ?? 0,
    closedAt: num(item.closedAt)
  }
}

/** `orca bot item list --json`: the bot's items. */
export function parseItems(result: unknown): CliItem[] {
  return list(record(result)?.items)
    .map(parseItem)
    .filter((i): i is CliItem => i !== null)
}

/** `orca bot item show --json`: one item. */
export function parseItemShow(result: unknown): CliItem | null {
  return parseItem(record(result)?.item)
}

export type CliWork = {
  id: string
  title: string
  agent: string | null
  state: string
  dispatchId: string | null
  /** The worker's workspace name, as Orca's sidebar shows it. */
  workspace: string | null
  prUrl: string | null
  startedAt: number | null
  /** The chat that asked for it, when the CLI names it by id (never by its title, which two chats may share). */
  sourceChatId: string | null
}

function chatIdOf(value: unknown): string | null {
  return typeof value === 'string' && /^[\w:-]{1,100}$/.test(value) ? value : null
}

/** A dispatch id (`ctx_…`) as Orca prints it. */
export function dispatchIdOf(value: unknown): string | null {
  return typeof value === 'string' && /^ctx_[\w-]{1,64}$/.test(value) ? value : null
}

/** `orca bot item list --json`: the cursor of the next page, when there is one. */
export function nextCursor(result: unknown): string | null {
  const cursor = record(result)?.nextCursor
  return typeof cursor === 'string' && /^[\w:.]{1,120}$/.test(cursor) ? cursor : null
}

/** `orca bot work list --json`: the bot's workers on this computer (a paired server's are left out). */
export function parseWork(result: unknown): CliWork[] {
  const out: CliWork[] = []
  for (const raw of list(record(result)?.items)) {
    const w = record(raw)
    if (!w || typeof w.id !== 'string') continue
    if (w.server !== undefined && w.server !== null) continue
    out.push({
      id: w.id,
      title: text(w.title),
      agent: typeof w.agent === 'string' ? text(w.agent, 40) : null,
      state: text(w.state, 40) || 'unknown',
      dispatchId: typeof w.dispatchId === 'string' ? w.dispatchId : null,
      workspace: text(w.workspace, 200) || null,
      prUrl: pullUrl(w.pr),
      startedAt: num(w.startedAt),
      sourceChatId: chatIdOf(record(w.source)?.chatId ?? record(record(w.source)?.chat)?.id)
    })
  }
  return out
}

// ---------- a bot chat and its local transcript ----------

/** The last words each side said in a transcript, to match it to a chat. */
export type TranscriptTail = { lastUser: string | null; lastAssistant: string | null; updatedAt: number }

/** Text compared across the CLI and a transcript: cleaned the same way, spaces folded, the first 60 characters. */
export function matchText(value: string | null | undefined): string {
  if (!value) return ''
  return cleanMessage(value).replace(/\s+/g, ' ').trim().slice(0, 60).toLowerCase()
}

/** `orca_session_id:<id>` and `<id>` name the same terminal. */
function terminalOf(id: string | null | undefined): string {
  return (id ?? '').replace(/^orca_session_id:/i, '').toLowerCase()
}

/** True when a terminal id and a chat id name the same Orca terminal (a chat's id is its terminal's). */
export function sameTerminal(terminalId: string, chatId: string): boolean {
  const a = terminalOf(terminalId)
  return a.length > 0 && a === terminalOf(chatId)
}

/**
 * Which session each chat is. A chat's id is the Orca terminal its agent runs in, so a live agent
 * in that terminal is its session; otherwise the transcript whose last prompt or answer is the
 * chat's (`lastAsked`, `lastSaid`); otherwise the one last active within two minutes of it. Each
 * session is one chat at most.
 */
export function matchChats(
  chats: readonly CliChat[],
  sessions: readonly Pick<SessionInfo, 'key' | 'terminalId' | 'updatedAt' | 'hasTranscript'>[],
  tailOf: (key: string) => TranscriptTail | null
): Map<string, string> {
  const matched = new Map<string, string>()
  const used = new Set<string>()
  const take = (chat: CliChat, key: string) => {
    matched.set(chat.id, key)
    used.add(key)
  }
  for (const chat of chats) {
    const live = sessions.find((s) => s.terminalId && sameTerminal(s.terminalId, chat.id))
    if (live && !used.has(live.key)) take(chat, live.key)
  }
  const tails = new Map<string, TranscriptTail>()
  for (const s of sessions) {
    if (!s.hasTranscript) continue
    const tail = tailOf(s.key)
    if (tail) tails.set(s.key, tail)
  }
  for (const chat of chats) {
    if (matched.has(chat.id)) continue
    const asked = matchText(chat.lastAsked)
    const said = matchText(chat.lastSaid)
    if (!asked && !said) continue
    for (const [key, tail] of tails) {
      if (used.has(key)) continue
      const user = matchText(tail.lastUser)
      const assistant = matchText(tail.lastAssistant)
      const same = (a: string, b: string) => a.length >= 8 && b.length >= 8 && (a.startsWith(b) || b.startsWith(a))
      if ((asked && same(asked, user)) || (said && same(said, assistant))) {
        take(chat, key)
        break
      }
    }
  }
  for (const chat of chats) {
    if (matched.has(chat.id) || !chat.lastActivityAt) continue
    let best: { key: string; gap: number } | null = null
    for (const s of sessions) {
      if (used.has(s.key) || !s.hasTranscript) continue
      const gap = Math.abs((tails.get(s.key)?.updatedAt ?? s.updatedAt) - chat.lastActivityAt)
      if (gap <= MATCH_WINDOW_MS && (!best || gap < best.gap)) best = { key: s.key, gap }
    }
    if (best) take(chat, best.key)
  }
  return matched
}

// ---------- what a bot chat shows ----------

/** `✉ kind · sender: subject`; a sender may hold a colon (`bot:QA`), the subject follows `: `. */
const MAIL_RE = /^✉ ([\w .:/-]+?) · ((?:[^:\n]|:(?! ))+?)(?:: ([^\n]*))?(?:\n|$)/

/** The mail a cleaned prompt is (`✉ kind · sender: subject`), or null for words the person typed. */
export function mailOf(text: string): MailRef | null {
  const m = MAIL_RE.exec(text)
  return m ? { kind: m[1]!.trim(), from: m[2]!.trim(), subject: (m[3] ?? '').trim() } : null
}

/** A bot chat's turns with the agent mail it received marked, to draw as milestone rows. */
export function markMail(turns: readonly Turn[]): Turn[] {
  return turns.map((t) => {
    if (t.role !== 'user') return t
    const mail = mailOf(t.text)
    return mail ? { ...t, mail } : t
  })
}

const AGENT_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }

function agentLabel(agent: string | null): string {
  if (!agent) return 'Worker'
  const kind = agentKind(agent)
  return kind ? AGENT_NAMES[kind]! : text(agent, 40)
}

const DONE_STATES = /^(completed|done|succeeded|merged)$/i
const FAILED_STATES = /^(failed|canceled|cancelled|stopped|abandoned|error)$/i

/** Where a worker works: its workspace, when the person's Orca lists it. */
export type WorkerPlace = { id: string | null; name: string; branch: string | null; live: boolean }

/**
 * The milestones of one chat: each worker it started and how it ended, the pull requests, and its
 * items done or waiting on the person, oldest first.
 */
export function chatMilestones(
  items: readonly CliItem[],
  placeOf: (dispatch: CliDispatch) => WorkerPlace | null
): Milestone[] {
  const out: Milestone[] = []
  const seenPr = new Set<string>()
  for (const item of items) {
    for (const d of item.dispatches) {
      const workspace = placeOf(d)
      const base = {
        item: item.number,
        agent: d.agent,
        workspace,
        dispatchIds: [d.ref, ...(d.latest ? [d.latest] : [])]
      }
      if (d.startedAt) {
        out.push({
          ...base,
          id: `start:${d.ref}`,
          at: d.startedAt,
          kind: 'start',
          label: `⚙ ${agentLabel(d.agent)} 작업 시작 · #${item.number}`,
          detail: d.title || null,
          prUrl: null
        })
      }
      if (d.settledAt) {
        const ok = DONE_STATES.test(d.state)
        const failed = FAILED_STATES.test(d.state)
        const subject = d.report?.subject ? ` · ${d.report.subject}` : ''
        out.push({
          ...base,
          id: `settle:${d.ref}`,
          at: d.settledAt,
          kind: ok || !failed ? 'done' : 'failed',
          label: `${failed ? '✗' : '✓'} ${agentLabel(d.agent)} ${failed ? d.state : '완료'} · #${item.number}${subject}`,
          detail: [d.title, d.report?.body].filter(Boolean).join('\n\n') || null,
          prUrl: d.prUrl
        })
      }
      if (d.prUrl) seenPr.add(d.prUrl)
    }
    for (const url of item.prUrls) {
      if (seenPr.has(url)) continue
      seenPr.add(url)
      out.push({
        id: `pr:${item.number}:${url}`,
        at: item.closedAt ?? item.updatedAt,
        kind: 'pr',
        label: `⎇ PR ${pullLabel(url)} · #${item.number}`,
        detail: item.title || null,
        item: item.number,
        agent: null,
        prUrl: url,
        workspace: null
      })
    }
    if (item.status === 'done' && item.closedAt) {
      out.push({
        id: `item:${item.number}`,
        at: item.closedAt,
        kind: 'item',
        label: `✓ #${item.number} 완료 · ${item.title}`,
        detail: null,
        item: item.number,
        agent: null,
        prUrl: null,
        workspace: null
      })
    }
    if (item.status === 'needs_you' && item.question) {
      out.push({
        id: `ask:${item.number}`,
        at: item.updatedAt,
        kind: 'ask',
        label: `? #${item.number} 질문 · ${item.question.gist}`,
        detail: item.question.context || null,
        item: item.number,
        agent: null,
        prUrl: null,
        workspace: null
      })
    }
  }
  return out.sort((a, b) => a.at - b.at)
}

/** One Needs you item as the Questions card shows it. */
export function botQuestion(
  bot: string,
  item: CliItem,
  where: { workspaceId: string | null; terminalId: string | null }
): BotQuestion | null {
  if (item.status !== 'needs_you') return null
  const q = item.question
  return {
    id: `${bot}#${item.number}`,
    bot,
    item: item.number,
    title: item.title,
    context: q?.context ?? '',
    decisions: q?.decisions.length ? q.decisions : q?.gist ? [{ question: q.gist, options: [], multi: false }] : [],
    chatTitle: item.chatTitle,
    since: item.updatedAt,
    eventId: q?.eventId ?? null,
    workspaceId: where.workspaceId,
    terminalId: where.terminalId
  }
}

/**
 * Workers whose work belongs to a chat, by stable ids only: a dispatch of one of the chat's items
 * (the list is read with `--chat=<id>`), or work the CLI says that chat id asked for. Never by
 * the chat's title, which another chat may share.
 */
export function chatWorkers(chat: Pick<CliChat, 'id'>, items: readonly CliItem[], work: readonly CliWork[]): CliWork[] {
  const refs = new Set(
    items
      .filter((i) => i.chatId !== null && sameTerminal(i.chatId, chat.id))
      .flatMap((i) => i.dispatches.flatMap((d) => [d.ref, d.latest ?? d.ref]))
  )
  return work.filter((w) => (w.dispatchId && refs.has(w.dispatchId)) || (w.sourceChatId && w.sourceChatId === chat.id))
}
