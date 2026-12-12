// The Timeline panel: state, data loading and drawing. Plain DOM; the worker does all file work.
import type {
  ActiveWorkspace,
  AgentKind,
  AttentionItem,
  CommitRef,
  Deliverables,
  FileDeliverable,
  InfoCard,
  LinkRef,
  SessionInfo,
  Shot,
  TimelineData,
  Turn,
  WorkspaceRef
} from '../protocol'
import { isSensitiveUrl } from '../redact'
import { copyText, h, icon, openExternal } from '../ui/dom'
import { ago, clock, duration, stamp } from '../ui/format'
import { fillThumb, loadImage } from '../ui/images'
import { createSlider, type Slider } from '../ui/slider'
import {
  ATTENTION_TICK_MS,
  canSummarize,
  clearShots,
  isFrameVisible,
  loadSessionParts,
  PairLoadGate,
  refreshesQuietly,
  tickRefreshes,
  TimelineRefreshGate,
  type PanelView
} from './refresh'
import { ClampRefresh, watchClamps } from './clamp'
import { ANCHOR_ATTR, captureAnchor, isSelecting, restoreAnchor, type ScrollAnchor } from './scroll'
import {
  agentName,
  buildTimeline,
  filterCount,
  joinOlderPage,
  refreshTimeline,
  TIMELINE_FILTERS,
  toggleFold,
  ZOOM_LEVELS,
  type TimelineFilter,
  type TimelineItem
} from './timeline'
import {
  agentStrip,
  cardMarkdown,
  optionLabel,
  progressLabel,
  progressSegments,
  screenshotRule,
  settledDraft,
  SheetStack,
  statsLine
} from './view'

type Tab = 'timeline' | 'deliverables'
type DeliverableFilter = 'all' | 'shots' | 'files' | 'commits' | 'links'
type Sheet =
  | { kind: 'turn'; turn: Turn }
  | { kind: 'attention'; which: AttentionItem['kind'] }
  | { kind: 'progress' }
  | { kind: 'settings' }

type State = {
  tab: Tab
  view: 'session' | 'active'
  workspace: WorkspaceRef | null
  sessions: SessionInfo[]
  selectedKey: string | null
  /** The person picked the session: keep it while it exists instead of following the newest. */
  pinned: boolean
  menuOpen: boolean
  timeline: TimelineData | null
  card: InfoCard | null
  deliverables: { key: string; value: Deliverables } | null
  shots: Shot[]
  shotsFolder: string | null
  /** Cursor for the next page of shots, or null when all are loaded. */
  shotsNext: number | null
  shotsTotal: number
  loadingOlder: boolean
  active: ActiveWorkspace[]
  zoom: number
  filter: TimelineFilter
  deliverableFilter: DeliverableFilter
  linksOpen: boolean
  expanded: Set<string>
  openTurns: Set<string>
  before: Shot | null
  after: Shot | null
  settings: Record<string, unknown> | null
  loading: boolean
  error: string | null
  toast: string | null
}

const state: State = {
  tab: 'timeline',
  view: 'session',
  workspace: null,
  sessions: [],
  selectedKey: null,
  pinned: false,
  menuOpen: false,
  timeline: null,
  card: null,
  deliverables: null,
  shots: [],
  shotsFolder: null,
  shotsNext: null,
  shotsTotal: 0,
  loadingOlder: false,
  active: [],
  zoom: 1,
  filter: 'all',
  deliverableFilter: 'all',
  linksOpen: false,
  expanded: new Set(),
  openTurns: new Set(),
  before: null,
  after: null,
  settings: null,
  loading: true,
  error: null,
  toast: null
}

// The scroll boxes stay in the page across redraws: taking them out would reset their scroll position.
const head = h('div', { class: 'chrome' })
const body = h('div', { class: 'body' })
const foot = h('div', { class: 'chrome' })
const sheetHead = h('div', { class: 'sheet-head' })
const sheetBody = h('div', { class: 'sheet-body' })
const sheetHost = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', hidden: true }, sheetHead, sheetBody)
const app = h('div', { id: 'app' }, head, body, foot, sheetHost)
/** The attribute naming a control across redraws, to give its focus back. */
const FOCUS_ATTR = 'data-focus'
/** The timeline item the person just pressed: the next redraw keeps it where it was on screen. */
let pinKey: string | null = null
/** After the last sheet closes: the reading position the panel had when the first one opened. */
let restoreAt: ScrollAnchor | null = null
let toastTimer: ReturnType<typeof setTimeout> | undefined
const sheets = new SheetStack<Sheet, ScrollAnchor>()
let shownSheet: Sheet | null = null

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function toast(text: string) {
  state.toast = text
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    state.toast = null
    render()
  }, 3500)
  render()
}

async function copy(text: string, what: string) {
  toast((await copyText(text)) ? `Copied ${what}` : `Could not copy ${what}`)
}

function badge(agent: AgentKind) {
  const short = agent === 'claude' ? 'CC' : agent === 'codex' ? 'CX' : 'AG'
  return h('span', { class: `badge ${agent}`, title: agentName(agent) }, short)
}

function runDot(session: { running: boolean; state: string | null }) {
  const cls = session.running ? (session.state ?? 'working') : 'idle'
  const label = session.running ? `Running (${session.state ?? 'working'})` : 'Not running'
  return h('span', { class: `run-dot ${cls}`, title: label, 'aria-label': label })
}

function count(n: number | null) {
  return n ? h('span', { class: 'count' }, n > 999 ? '999+' : String(n)) : null
}

// ---------- loading ----------

const gate = new TimelineRefreshGate()

function panelView(): PanelView {
  return { visible: isFrameVisible(document, window), view: state.view, tab: state.tab }
}

/** Loads the session when the Timeline shows; otherwise keeps the change for when it does. */
function refreshSession(): void {
  const view = panelView()
  // On Deliverables the summary waits for the Timeline, but Questions and Stuck above it stay live.
  if (gate.request(view) || refreshesQuietly(view)) void loadSession()
}

/** Sheets that show one session's details: they close when another session or workspace takes its place. */
const sessionSheet = (sheet: Sheet) => sheet.kind !== 'settings'

/** Forgets what the panel showed of the previous session: its timeline, card, open turns and sheets. */
function resetSession() {
  state.expanded.clear()
  state.openTurns.clear()
  state.timeline = null
  state.card = null
  state.deliverables = null
  state.linksOpen = false
  if (sheets.some(sessionSheet)) {
    sheets.drop(sessionSheet)
    restoreAt = null
  }
}

/**
 * Forgets the previous workspace's shots at once, with the inline comparison picked from them: a
 * slow or failing list for the new workspace never leaves the old thumbnails or folder on show.
 */
function forgetShots() {
  shotsWorkspace += 1
  clearShots(state)
  inlineSlider = null
}

/** The tab or visibility changed: load what was kept while the Timeline was out of sight. */
function viewChanged(): void {
  if (gate.resume(panelView())) void loadSession()
}

let sessionsSeq = 0
async function loadSessions() {
  const seq = ++sessionsSeq
  try {
    const result = await orca.plugin.request('sessions.list')
    if (seq !== sessionsSeq) return
    const workspaceChanged =
      (result.workspace?.id ?? result.workspace?.name) !== (state.workspace?.id ?? state.workspace?.name)
    state.workspace = result.workspace
    state.sessions = result.sessions
    state.error = null
    if (workspaceChanged) {
      state.pinned = false
      forgetShots()
    }
    const stillThere = state.selectedKey && result.sessions.some((s) => s.key === state.selectedKey)
    const previous = state.selectedKey
    if (!state.pinned || !stillThere) state.selectedKey = result.selectedKey
    // Another session or workspace took the place: nothing of the previous one stays open on top of it.
    if (workspaceChanged || state.selectedKey !== previous) resetSession()
    state.loading = false
    render()
    refreshSession()
    await loadShots()
  } catch (error) {
    state.loading = false
    state.error = message(error)
    render()
  }
}

let sessionSeq = 0
async function loadSession(forceSummary = false) {
  const key = state.selectedKey
  const seq = ++sessionSeq
  if (!key) {
    state.timeline = null
    state.card = null
    render()
    return
  }
  // Haiku may start by itself only while the person sees the Timeline; refresh forces it.
  const allowSummarize = canSummarize(panelView())
  // The timeline and the card settle apart: a failed summary never blocks the timeline or its shots.
  const loaded = await loadSessionParts(
    () => orca.plugin.request('session.timeline', { key }),
    () => orca.plugin.request('session.summary', { key, force: forceSummary, allowSummarize })
  )
  // A newer load, or another session selected meanwhile: this answer is for a view no longer shown.
  if (seq !== sessionSeq || key !== state.selectedKey) return
  const timeline = loaded.timeline
  if (timeline) {
    // Older turns the person loaded stay below the refreshed newest page, while the transcript window is the same.
    state.timeline = refreshTimeline(state.timeline, timeline, key)
  } else {
    state.error = message(loaded.timelineError)
  }
  if (loaded.card) state.card = loaded.card
  else if (state.card?.key !== key) state.card = null
  if (loaded.cardError && timeline) toast(`Could not load the summary: ${message(loaded.cardError)}`)
  render()
  void loadDeliverables()
}

let deliverablesSeq = 0
async function loadDeliverables() {
  const key = state.selectedKey
  const seq = ++deliverablesSeq
  if (!key) return
  try {
    const value = await orca.plugin.request('session.deliverables', { key })
    if (seq !== deliverablesSeq || state.selectedKey !== key) return
    state.deliverables = { key, value }
    render()
  } catch (error) {
    if (state.tab === 'deliverables') toast(`Could not load the deliverables: ${message(error)}`)
  }
}

async function loadOlderTurns() {
  const data = state.timeline
  const key = state.selectedKey
  if (!data || data.olderCursor === null || !key || state.loadingOlder) return
  state.loadingOlder = true
  render()
  try {
    const older = await orca.plugin.request('session.timeline', { key, before: data.olderCursor })
    if (state.selectedKey !== key || state.timeline !== data) return
    const joined = joinOlderPage(data, older)
    // The transcript's tail slid since this page was shown: its cursor no longer lines up, so load it again.
    if (joined) state.timeline = joined
    else void loadSession()
  } catch (error) {
    toast(`Could not load older turns: ${message(error)}`)
  } finally {
    state.loadingOlder = false
    render()
  }
}

let shotsSeq = 0
/** Counts workspace changes: a shots answer asked for in an earlier workspace is dropped. */
let shotsWorkspace = 0
async function loadShots(more = false) {
  const cursor = more ? state.shotsNext : null
  if (more && cursor === null) return
  const seq = ++shotsSeq
  const key = state.selectedKey
  const workspace = shotsWorkspace
  try {
    const result = await orca.plugin.request('shots.list', { key, cursor })
    if (seq !== shotsSeq || key !== state.selectedKey || workspace !== shotsWorkspace) return
    const known = new Set(state.shots.map((s) => s.id))
    state.shots = more ? [...state.shots, ...result.shots.filter((s) => !known.has(s.id))] : result.shots
    state.shotsFolder = result.folder
    state.shotsNext = result.nextCursor
    state.shotsTotal = result.total
    if (more) {
      render()
      return
    }
    const ids = new Set(result.shots.map((s) => s.id))
    if (state.before && !ids.has(state.before.id) && !state.timeline?.shots.some((s) => s.id === state.before?.id))
      state.before = null
    if (state.after && !ids.has(state.after.id) && !state.timeline?.shots.some((s) => s.id === state.after?.id))
      state.after = null
    render()
  } catch (error) {
    if (seq !== shotsSeq || workspace !== shotsWorkspace) return
    state.error = message(error)
    render()
  }
}

async function loadActive() {
  try {
    state.active = (await orca.plugin.request('active.list')).workspaces
    render()
  } catch (error) {
    if (state.view === 'active') state.error = message(error)
    render()
  }
}

async function loadSettings() {
  try {
    state.settings = (await orca.settings.get()) as Record<string, unknown>
  } catch (error) {
    state.settings = {}
    toast(`Could not read the settings: ${message(error)}`)
  }
  render()
}

async function saveSetting(key: string, value: string | number | boolean) {
  // What the field held when the value was sent: an edit made while the save runs is kept.
  const field = key === 'screenshotsDir' ? 'folder' : key === 'summaryEveryPrompts' ? 'every' : null
  const sent = field ? settingsDraft[field] : null
  try {
    await orca.settings.set(key, value)
    // Saved: the field shows the saved value from now on, unless the person typed on meanwhile.
    if (field) settingsDraft[field] = settledDraft(sent, settingsDraft[field])
    state.settings = { ...(state.settings ?? {}), [key]: value }
    toast('Setting saved')
    if (key === 'screenshotsDir') void loadShots()
    else void loadSession()
  } catch (error) {
    toast(`Could not save the setting: ${message(error)}`)
  }
}

// ---------- actions ----------

function selectSession(key: string) {
  state.selectedKey = key
  state.pinned = true
  state.menuOpen = false
  resetSession()
  render()
  refreshSession()
  void loadShots()
}

function showTab(tab: Tab) {
  state.tab = tab
  state.view = 'session'
  render()
  viewChanged()
  if (tab === 'deliverables') {
    void loadDeliverables()
    void loadShots()
  }
}

function toggleShot(shot: Shot) {
  if (state.before?.id === shot.id) state.before = null
  else if (state.after?.id === shot.id) state.after = null
  else if (!state.before) state.before = shot
  else if (!state.after) state.after = shot
  else {
    state.before = state.after
    state.after = shot
  }
  if (state.before && state.after && state.before.at > state.after.at) {
    ;[state.before, state.after] = [state.after, state.before]
  }
  render()
}

async function openLarge() {
  if (!state.before || !state.after) return
  try {
    await orca.plugin.request('compare.open', { before: state.before.id, after: state.after.id })
  } catch (error) {
    toast(`Could not open the comparison: ${message(error)}`)
  }
}

async function openFile(file: FileDeliverable) {
  const key = state.selectedKey
  if (!key) return
  try {
    await orca.plugin.request('file.open', { key, path: file.path })
  } catch (error) {
    toast(`Could not open ${file.name}: ${message(error)}`)
  }
}

async function jump(workspaceId: string, terminalId: string | null) {
  try {
    await orca.plugin.request('active.jump', { workspaceId, terminalId })
  } catch (error) {
    toast(`Could not switch: ${message(error)}`)
  }
}

/** Redraws keeping the pressed item `key` where it is on screen. */
function redrawAt(key: string) {
  pinKey = key
  render()
}

/** Opens a drill-down sheet over the panel; the panel keeps its scroll position underneath. */
function openSheet(sheet: Sheet, opener: string | null) {
  sheets.open(sheet, captureAnchor(body), opener)
  if (sheet.kind === 'settings' && !state.settings) void loadSettings()
  render()
  sheetHead.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
}

/** `← Back` closes one sheet, `×` all; the panel scrolls back to where it was, and its opener gets the focus. */
function closeSheet(all: boolean) {
  const entry = all ? sheets.close() : sheets.back()
  if (entry) restoreAt = entry.position
  render()
  if (!entry?.opener) return
  const opener = [...app.querySelectorAll<HTMLElement>(`[${FOCUS_ATTR}]`)].find(
    (el) => el.getAttribute(FOCUS_ATTR) === entry.opener
  )
  opener?.focus({ preventScroll: true })
}

// ---------- drawing: header ----------

function zoomButtons() {
  const zoom = state.zoom
  const set = (next: number) => {
    state.zoom = next
    render()
  }
  return h(
    'div',
    { class: 'zoom', role: 'group', 'aria-label': 'Timeline zoom' },
    h(
      'button',
      { class: 'iconbtn', title: 'Zoom out', disabled: zoom <= 0, on: { click: () => set(Math.max(0, zoom - 1)) } },
      icon('minus')
    ),
    h(
      'button',
      {
        class: 'iconbtn',
        title: 'Zoom in',
        disabled: zoom >= ZOOM_LEVELS.length - 1,
        on: { click: () => set(Math.min(ZOOM_LEVELS.length - 1, zoom + 1)) }
      },
      icon('plus')
    )
  )
}

function sessionPicker() {
  const selected = state.sessions.find((s) => s.key === state.selectedKey) ?? null
  const now = Date.now()
  const row = h(
    'div',
    { class: 'session-row' },
    h(
      'button',
      {
        class: 'picker',
        'aria-haspopup': 'listbox',
        'aria-expanded': String(state.menuOpen),
        disabled: !state.sessions.length,
        on: {
          click: () => {
            state.menuOpen = !state.menuOpen
            render()
          }
        }
      },
      selected ? [badge(selected.agent), runDot(selected)] : null,
      h(
        'span',
        { class: 'title' },
        selected ? selected.title : state.workspace ? 'No sessions in this workspace yet' : 'No workspace focused'
      ),
      selected ? h('span', { class: 'meta' }, ago(selected.updatedAt, now)) : null,
      icon('chevron')
    )
  )
  if (state.menuOpen) {
    row.append(
      h(
        'div',
        { class: 'menu', role: 'listbox' },
        state.sessions.map((s) =>
          h(
            'button',
            {
              class: `menu-item ${s.key === state.selectedKey ? 'on' : ''}`,
              role: 'option',
              'aria-selected': String(s.key === state.selectedKey),
              on: { click: () => selectSession(s.key) }
            },
            badge(s.agent),
            runDot(s),
            h('span', { class: 'title' }, s.title),
            h('span', { class: 'meta' }, ago(s.updatedAt, now))
          )
        )
      )
    )
  }
  return row
}

function topBar() {
  return h(
    'div',
    { class: 'top' },
    sessionPicker(),
    h(
      'button',
      {
        class: 'iconbtn',
        title: 'Settings and screenshot rule',
        [FOCUS_ATTR]: 'open:settings',
        on: { click: () => openSheet({ kind: 'settings' }, 'open:settings') }
      },
      icon('settings', 15)
    ),
    zoomButtons()
  )
}

/** One line: agents working and waiting in every workspace; a press shows All active. */
function stripRow() {
  const strip = agentStrip(state.active, state.workspace)
  const cls = strip.waiting ? 'waiting' : strip.working ? 'working' : 'idle'
  return h(
    'button',
    {
      class: `strip ${state.view === 'active' ? 'on' : ''}`,
      title: state.view === 'active' ? 'Back to the session' : 'Show every running agent',
      on: {
        click: () => {
          state.view = state.view === 'active' ? 'session' : 'active'
          render()
          if (state.view === 'active') void loadActive()
          else viewChanged()
        }
      }
    },
    h('span', { class: `live ${cls}` }),
    h('span', { class: 'txt' }, strip.text),
    strip.where ? h('span', { class: 'where' }, `· ${strip.where}`) : null,
    icon('next', 12)
  )
}

function deliverableTotal(): number {
  if (!state.selectedKey) return state.shotsTotal
  const d = state.deliverables?.key === state.selectedKey ? state.deliverables.value : null
  if (!d) {
    const stats = state.timeline?.stats
    return stats ? stats.fileCount + stats.commitCount + state.shotsTotal + (state.card?.links.length ?? 0) : 0
  }
  return d.files.length + d.commits.length + d.links.length + state.shotsTotal
}

function tabsRow() {
  const activeCount = state.active.reduce((n, w) => n + w.agents.length, 0)
  const tab = (id: Tab, label: string, n: number | null) =>
    h(
      'button',
      {
        class: `tab ${state.tab === id && state.view === 'session' ? 'on' : ''}`,
        role: 'tab',
        'aria-selected': String(state.tab === id && state.view === 'session'),
        on: { click: () => showTab(id) }
      },
      label,
      count(n)
    )
  return h(
    'div',
    { class: 'tabs', role: 'tablist' },
    tab('timeline', 'Timeline', state.timeline?.totalTurns ?? null),
    tab('deliverables', 'Deliverables', deliverableTotal()),
    h(
      'button',
      {
        class: `tab ${state.view === 'active' ? 'on' : ''}`,
        role: 'tab',
        'aria-selected': String(state.view === 'active'),
        on: {
          click: () => {
            state.view = 'active'
            render()
            void loadActive()
          }
        }
      },
      'All active',
      count(activeCount)
    )
  )
}

/** Questions (blue) and Stuck (red), pinned under the tabs while the selected session has them. */
function attentionRow() {
  if (state.view !== 'session') return null
  const items = state.timeline?.attention ?? []
  const questions = items.filter((i) => i.kind === 'question')
  const stuck = items.filter((i) => i.kind === 'stuck')
  if (!questions.length && !stuck.length) return null
  const now = Date.now()
  const pill = (which: AttentionItem['kind'], list: AttentionItem[]) => {
    const since = Math.min(...list.map((i) => i.since))
    const label =
      which === 'question'
        ? `Questions (${list.length} waiting)`
        : `Stuck${list.length > 1 ? ` (${list.length})` : ''} · ${duration(now - since)}`
    const key = `open:${which}`
    return h(
      'button',
      {
        class: `attn ${which}`,
        title: which === 'question' ? 'What the agent asks you' : 'Why the agent seems stuck',
        [FOCUS_ATTR]: key,
        on: { click: () => openSheet({ kind: 'attention', which }, key) }
      },
      icon(which === 'question' ? 'question' : 'alert', 13),
      h('span', { class: 'txt' }, label),
      h('span', { class: 'first' }, list[0]!.title),
      icon('next', 12)
    )
  }
  return h(
    'div',
    { class: 'attn-row' },
    questions.length ? pill('question', questions) : null,
    stuck.length ? pill('stuck', stuck) : null
  )
}

// ---------- drawing: Info Card ----------

function progressBar(progress: NonNullable<InfoCard['progress']>, compact = false) {
  const segments = progressSegments(progress)
  return h(
    'div',
    { class: `progress ${compact ? 'compact' : ''}` },
    h(
      'div',
      {
        class: 'bar',
        role: 'progressbar',
        'aria-valuemin': '0',
        'aria-valuemax': String(progress.total),
        'aria-valuenow': String(progress.done),
        'aria-label': progressLabel(progress)
      },
      segments.map((s) =>
        h('span', {
          class: `seg ${s.status}`,
          style: `flex: ${s.count}`,
          title: `${s.count} ${s.status.replace('_', ' ')}`
        })
      )
    ),
    h('span', { class: 'plabel' }, `${progressLabel(progress)} · ${progress.percent}%`)
  )
}

function infoCard() {
  const card = state.card
  if (!card) return null
  const stats = state.timeline?.stats ?? card.stats
  const progress = state.timeline?.progress ?? card.progress
  const refresh = h(
    'button',
    {
      class: `iconbtn ${card.pending ? 'spin' : ''}`,
      title: card.pending ? 'Summarizing with Claude Haiku…' : 'Refresh the summary now',
      disabled: card.pending,
      on: {
        click: () => {
          if (state.card) state.card = { ...state.card, pending: true }
          render()
          void loadSession(true)
        }
      }
    },
    icon('refresh')
  )
  const copyButton = h(
    'button',
    {
      class: 'btn small',
      title: 'Copy the summary, counts, checklist and links as Markdown',
      on: { click: () => void copy(cardMarkdown(card, stats, progress), 'the card as Markdown') }
    },
    icon('copy', 12),
    'Copy'
  )
  const goal = card.goal ?? card.title
  const now = Date.now()
  // The worker leaves secret links out; one that slips through is not drawn either.
  const links = card.links.filter((link) => !isSensitiveUrl(link.url))
  return h(
    'section',
    { class: 'card', 'aria-label': 'Info card' },
    h(
      'div',
      { class: 'card-head' },
      h('span', { class: 'card-icon' }, icon('target', 15)),
      h('div', { class: 'goal' }, h('span', { class: 'label' }, card.goal ? 'Goal' : 'Session'), goal)
    ),
    card.status
      ? h(
          'div',
          { class: 'card-row' },
          icon('status'),
          h('div', null, h('span', { class: 'k' }, 'Status'), card.status)
        )
      : null,
    card.nextStep
      ? h('div', { class: 'card-row' }, icon('next'), h('div', null, h('span', { class: 'k' }, 'Next'), card.nextStep))
      : null,
    !card.goal && card.recent.length
      ? card.recent.map((r) =>
          h(
            'div',
            { class: 'card-row muted' },
            icon(r.role === 'user' ? 'flag' : 'status'),
            h('div', null, h('span', { class: 'k' }, r.role === 'user' ? 'You' : 'Agent'), r.text)
          )
        )
      : null,
    stats ? h('div', { class: 'stats' }, statsLine(stats)) : null,
    progress
      ? h(
          'button',
          {
            class: 'progress-btn',
            title: 'Show the checklist',
            [FOCUS_ATTR]: 'open:progress',
            on: { click: () => openSheet({ kind: 'progress' }, 'open:progress') }
          },
          progressBar(progress)
        )
      : null,
    links.length
      ? h(
          'div',
          { class: 'links', [ANCHOR_ATTR]: 'card:links' },
          h(
            'button',
            {
              type: 'button',
              class: 'links-toggle',
              'aria-expanded': String(state.linksOpen),
              [FOCUS_ATTR]: 'card:links',
              on: {
                click: () => {
                  state.linksOpen = !state.linksOpen
                  redrawAt('card:links')
                }
              }
            },
            icon('link', 12),
            `Links (${links.length})`,
            h('span', { class: `caret ${state.linksOpen ? 'open' : ''}` }, '▸')
          ),
          state.linksOpen
            ? links.map((link) =>
                h(
                  'button',
                  { class: 'link', title: link.url, on: { click: () => void openExternal(link.url) } },
                  h('span', { class: 't' }, link.label),
                  h('time', null, stamp(link.timestamp, now))
                )
              )
            : null
        )
      : null,
    card.notice ? h('div', { class: 'notice' }, card.notice) : null,
    h('div', { class: 'card-actions' }, refresh, copyButton)
  )
}

// ---------- drawing: timeline ----------

function wave() {
  const svg = icon('minus', 18)
  svg.querySelector('path')?.setAttribute('d', 'M1 12c2.5-4 4.5-4 7 0s4.5 4 7 0s4.5-4 7 0')
  return svg
}

function shotCard(shot: Shot, thumbWidth: number) {
  const img = h('img', { class: 'thumb', alt: shot.title, width: thumbWidth, height: Math.round(thumbWidth * 0.625) })
  fillThumb(img, shot.id, thumbWidth)
  const tag = state.before?.id === shot.id ? 'Before' : state.after?.id === shot.id ? 'After' : null
  return h(
    'button',
    {
      class: `shot-card ${tag ? 'sel' : ''}`,
      title: `${shot.path}\nClick to pick it for comparison`,
      on: { click: () => toggleShot(shot) }
    },
    img,
    h(
      'div',
      { class: 'shot-meta' },
      h('div', { class: 'shot-title' }, shot.title, tag ? h('span', { class: 'sel-tag' }, tag) : null),
      h('span', { class: 'src' }, shot.source === 'folder' ? 'folder shot' : 'detected shot'),
      shot.note ? h('div', { class: 'shot-note' }, shot.note) : null
    )
  )
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

/** A short line under a turn: who, the first tools, how many files it wrote. */
function turnMeta(t: Turn, open: boolean, setOpen: (next: boolean) => void, key: string) {
  const who = t.role === 'user' ? 'You' : agentName(t.agent)
  const parts: (Node | string | null)[] = [h('span', { class: 'who' }, who)]
  if (state.zoom > 0 && t.tools.length && !open) {
    const shown = t.tools.slice(0, 2)
    parts.push(h('span', { class: 'sep' }, '·'), h('span', { class: 'tl-tools' }, shown.join(', ')))
    const hidden = t.tools.length - shown.length
    if (hidden > 0) {
      parts.push(
        h(
          'button',
          {
            type: 'button',
            class: 'more-tools',
            title: 'Show every tool',
            on: { click: () => setOpen(true) }
          },
          `+${hidden}`
        )
      )
    }
  }
  if (t.files?.length) {
    parts.push(h('span', { class: 'sep' }, '·'), `${t.files.length} file${t.files.length > 1 ? 's' : ''}`)
  }
  if (t.state) parts.push(h('span', { class: 'flag' }, t.state))
  return h(
    'div',
    { class: 'meta' },
    parts,
    h(
      'button',
      {
        type: 'button',
        class: 'turn-toggle',
        tabIndex: -1,
        title: open ? 'Fold this turn' : 'Read the whole turn',
        on: { click: () => setOpen(!open) }
      },
      open ? 'Less' : 'More',
      icon('chevron', 11)
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'details',
        title: 'Open this turn in a sheet',
        [FOCUS_ATTR]: `sheet:${key}`,
        on: { click: () => openSheet({ kind: 'turn', turn: t }, `sheet:${key}`) }
      },
      icon('expand', 11)
    )
  )
}

function timelineItem(item: TimelineItem) {
  const level = ZOOM_LEVELS[state.zoom]!
  switch (item.kind) {
    case 'now':
      return h(
        'li',
        { class: 'row now', [ANCHOR_ATTR]: 'now' },
        h('span', { class: 't' }, clock(item.at)),
        h('span', { class: 'dot' }),
        h('span', { class: 'c' }, 'Now')
      )
    case 'date':
      return h('li', { class: 'date' }, item.label)
    case 'gap':
      return h(
        'li',
        { class: 'row gap', title: 'No activity' },
        h('span', { class: 't' }, wave()),
        h('span', null),
        h('span', { class: 'c' }, item.label)
      )
    case 'fold': {
      const key = `fold:${item.id}`
      return h(
        'li',
        { class: 'row fold-row', [ANCHOR_ATTR]: key },
        h('span', { class: 't' }),
        h('span', { class: 'dot small' }),
        h(
          'div',
          { class: 'c' },
          h(
            'button',
            {
              type: 'button',
              class: `fold ${item.open ? 'open' : ''}`,
              title: item.open ? 'Fold these turns again' : 'Show the folded turns',
              'aria-expanded': String(item.open),
              [FOCUS_ATTR]: key,
              on: {
                click: () => {
                  toggleFold(state.expanded, item)
                  redrawAt(key)
                }
              }
            },
            item.open ? `Hide ${item.count}` : `+${item.count} ${item.role === 'user' ? 'prompts' : 'messages'}`
          )
        )
      )
    }
    case 'shot':
      return h(
        'li',
        { class: 'row shot', [ANCHOR_ATTR]: `shot:${item.shot.id}` },
        h('time', { class: 't' }, clock(item.shot.at)),
        h('span', { class: 'dot' }),
        h('div', { class: 'c' }, shotCard(item.shot, level.thumb))
      )
    case 'commit':
      return commitRow(item.commit)
    case 'turn':
      return turnRow(item.turn)
  }
}

function commitRow(commit: CommitRef) {
  return h(
    'li',
    { class: 'row commit', [ANCHOR_ATTR]: `commit:${commit.hash}` },
    h('time', { class: 't' }, clock(commit.at)),
    h('span', { class: 'dot' }),
    h(
      'div',
      { class: 'c' },
      h(
        'button',
        {
          class: 'commit-line',
          title: `${commit.hash}\nClick to copy the hash`,
          on: { click: () => void copy(commit.hash, `commit ${commit.short}`) }
        },
        h('code', null, commit.short),
        h('span', { class: 'subject' }, commit.subject)
      ),
      h(
        'div',
        { class: 'meta' },
        'commit',
        h('span', { class: 'sep' }, '·'),
        `${commit.files} file${commit.files === 1 ? '' : 's'}`
      )
    )
  )
}

function turnRow(t: Turn) {
  const level = ZOOM_LEVELS[state.zoom]!
  const key = `turn:${t.id}`
  const open = state.openTurns.has(t.id)
  const setOpen = (next: boolean) => {
    if (next) state.openTurns.add(t.id)
    else state.openTurns.delete(t.id)
    redrawAt(key)
  }
  // Only a shortened text opens; a drag that selects text to copy toggles nothing.
  const toggle = () => {
    if (isSelecting(window.getSelection())) return
    if (open || isClamped(text)) setOpen(!open)
  }
  const placeholder = t.tools.length ? `Used ${t.tools.slice(0, 3).join(', ')}${t.tools.length > 3 ? '…' : ''}` : ''
  const text = h(
    'div',
    {
      class: `turn-text ${open ? 'open' : ''} ${t.text ? '' : 'placeholder'}`,
      style: open ? '' : `-webkit-line-clamp: ${level.lines}`,
      tabIndex: 0,
      'aria-expanded': String(open),
      [FOCUS_ATTR]: key,
      on: {
        click: toggle,
        keydown: (event: KeyboardEvent) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          toggle()
        }
      }
    },
    t.text || placeholder
  )
  const tools =
    open && t.tools.length
      ? h(
          'div',
          { class: 'tools' },
          t.tools.map((name) => h('span', { class: 'chip' }, name))
        )
      : null
  return h(
    'li',
    {
      class: `row turn ${t.role} ${t.role === 'assistant' ? t.agent : ''} ${t.state ?? ''} ${open ? 'open' : ''}`,
      [ANCHOR_ATTR]: key
    },
    h('time', { class: 't' }, clock(t.at)),
    h('span', { class: 'dot' }),
    h('div', { class: 'c' }, text, turnMeta(t, open, setOpen, key), tools)
  )
}

/** The text is cut by its line clamp: there is more to read. */
function isClamped(el: HTMLElement): boolean {
  return el.scrollHeight > el.clientHeight + 1
}

/** Marks turns whose text is cut, so only they look and act openable; the scroll position stays. */
function markClamped() {
  const top = body.scrollTop
  for (const el of body.querySelectorAll<HTMLElement>('.turn-text:not(.open)'))
    el.closest('li')?.classList.toggle('clamped', isClamped(el))
  if (body.scrollTop !== top) body.scrollTop = top
}

/** A width change or showing again cuts texts anew without any redraw: measure them again then. */
const clamps = new ClampRefresh((run) => requestAnimationFrame(run), markClamped)

function filterChips(data: TimelineData) {
  return h(
    'div',
    { class: 'chips', role: 'toolbar', 'aria-label': 'Timeline filter' },
    TIMELINE_FILTERS.map((f) => {
      const n = filterCount(data.turns, data.shots, data.commits ?? [], f.id)
      return h(
        'button',
        {
          class: `chipbtn ${state.filter === f.id ? 'on' : ''}`,
          'aria-pressed': String(state.filter === f.id),
          [FOCUS_ATTR]: `filter:${f.id}`,
          on: {
            click: () => {
              state.filter = f.id
              render()
            }
          }
        },
        f.label,
        f.id === 'all' ? null : count(n)
      )
    })
  )
}

function timelineView() {
  if (!state.workspace) {
    return h('div', { class: 'empty' }, h('b', null, 'No workspace focused'), 'Open a workspace to see its sessions.')
  }
  if (!state.selectedKey) {
    return h(
      'div',
      { class: 'empty' },
      h('b', null, 'No agent sessions here yet'),
      'Start Claude Code, Codex or Antigravity in this workspace and its timeline shows up here.'
    )
  }
  const parts: (Node | null)[] = [infoCard()]
  const data = state.timeline
  if (!data) {
    parts.push(h('div', { class: 'empty' }, 'Loading the timeline…'))
    return h('div', null, parts)
  }
  if (!data.session?.hasTranscript && !data.turns.length) {
    parts.push(
      h(
        'div',
        { class: 'empty' },
        h('b', null, 'No local transcript'),
        'Orca lists this session, but its conversation is not stored on this computer.'
      )
    )
  }
  const level = ZOOM_LEVELS[state.zoom]!
  parts.push(filterChips(data))
  const items = buildTimeline(data.turns, data.shots, {
    now: Date.now(),
    gapMs: level.gapMs,
    expanded: state.expanded,
    commits: data.commits ?? [],
    filter: state.filter
  })
  if (state.filter !== 'all' && items.every((i) => i.kind === 'now' || i.kind === 'date')) {
    parts.push(h('div', { class: 'empty small' }, 'Nothing of this kind in the loaded turns.'))
  } else {
    parts.push(h('ol', { class: 'tl', 'aria-label': 'Session timeline' }, items.map(timelineItem)))
  }
  if (data.olderCursor !== null) {
    parts.push(
      h(
        'button',
        { class: 'btn more', disabled: state.loadingOlder, on: { click: () => void loadOlderTurns() } },
        state.loadingOlder ? 'Loading…' : `Show older turns (${data.olderCursor})`
      )
    )
  } else if (data.truncated) {
    parts.push(h('p', { class: 'hint' }, 'A very long session: only its most recent part is shown.'))
  }
  return h('div', null, parts)
}

// ---------- drawing: Deliverables ----------

let inlineSlider: { key: string; slider: Slider } | null = null
/** One load per before/after pair: a failed pair waits for Retry or another pick, never redraws into a new request. */
const inlineLoads = new PairLoadGate()

function inlineCompare() {
  const { before, after } = state
  if (!before || !after) return null
  const key = `${before.id}|${after.id}`
  const box = h('div', { class: 'inline-compare' })
  if (inlineSlider?.key === key) {
    box.append(inlineSlider.slider.el)
    requestAnimationFrame(() => inlineSlider?.slider.layout())
    return box
  }
  const status = inlineLoads.stateOf(key)
  if (status.kind === 'failed') {
    box.append(
      h(
        'div',
        { class: 'empty' },
        h('p', null, `Could not load the images: ${status.error}`),
        h(
          'button',
          {
            class: 'btn',
            on: {
              click: () => {
                inlineLoads.retry(key)
                render()
              }
            }
          },
          'Retry'
        )
      )
    )
    return box
  }
  box.append(h('div', { class: 'empty' }, 'Loading full-size images…'))
  if (!inlineLoads.start(key)) return box
  void Promise.all([loadImage(before.id), loadImage(after.id)])
    .then(([b, a]) => {
      if (!inlineLoads.succeed(key)) return
      if (state.before?.id !== before.id || state.after?.id !== after.id) return
      const now = Date.now()
      inlineSlider = {
        key,
        slider: createSlider({
          before: { src: b, label: before.title, time: stamp(before.at, now) },
          after: { src: a, label: after.title, time: stamp(after.at, now) },
          maxHeight: () => 420
        })
      }
      render()
    })
    .catch((error) => {
      // Shown in place with a Retry button; drawing again does not ask for the pair again.
      if (inlineLoads.fail(key, message(error))) render()
    })
  return box
}

function shotsSection() {
  const level = ZOOM_LEVELS[state.zoom]!
  const { before, after } = state
  const slot = (label: string, shot: Shot | null) =>
    h(
      'div',
      { class: 'slot' },
      h('b', null, label),
      h('span', null, shot ? `${shot.title} · ${clock(shot.at)}` : 'Pick a shot')
    )
  const pick = h(
    'div',
    { class: 'pickbox' },
    h(
      'div',
      { class: 'slots' },
      slot('Before', before),
      h(
        'button',
        {
          class: 'iconbtn',
          title: 'Swap before and after',
          disabled: !before || !after,
          on: {
            click: () => {
              ;[state.before, state.after] = [state.after, state.before]
              render()
            }
          }
        },
        icon('swap')
      ),
      slot('After', after)
    ),
    inlineCompare(),
    h(
      'div',
      { class: 'actions' },
      h(
        'button',
        { class: 'btn primary', disabled: !before || !after, on: { click: () => void openLarge() } },
        icon('expand'),
        'Open large compare'
      ),
      h(
        'button',
        {
          class: 'btn',
          disabled: !before && !after,
          on: {
            click: () => {
              state.before = null
              state.after = null
              render()
            }
          }
        },
        'Clear'
      )
    )
  )
  if (!state.shots.length) {
    return h(
      'div',
      null,
      pick,
      h(
        'div',
        { class: 'empty' },
        h('b', null, 'No screenshots yet'),
        'Save images to ',
        h(
          'code',
          null,
          state.shotsFolder ?? `<screenshotsDir>/${state.workspace?.project ?? state.workspace?.name ?? '<project>'}/`
        ),
        ' with a .json or .txt note beside them, or let an agent save one: paths it mentions are picked up.'
      )
    )
  }
  return h(
    'div',
    null,
    pick,
    h('p', { class: 'hint' }, 'Pick two shots: the older one becomes Before.'),
    h(
      'div',
      { class: 'grid', style: `--tile: ${Math.max(100, level.thumb)}px` },
      state.shots.map((shot) => {
        const img = h('img', { alt: shot.title, loading: 'lazy' })
        fillThumb(img, shot.id, Math.max(100, level.thumb))
        const tag = before?.id === shot.id ? 'Before' : after?.id === shot.id ? 'After' : null
        return h(
          'button',
          {
            class: `tile ${tag ? 'sel' : ''}`,
            title: `${shot.path}${shot.note ? `\n\n${shot.note}` : ''}`,
            on: { click: () => toggleShot(shot) }
          },
          img,
          tag ? h('span', { class: 'corner sel-tag' }, tag) : null,
          h('div', { class: 'cap' }, h('div', null, shot.title), h('time', null, stamp(shot.at, Date.now())))
        )
      })
    ),
    state.shotsNext !== null
      ? h(
          'button',
          { class: 'btn more', on: { click: () => void loadShots(true) } },
          `Show more shots (${state.shotsTotal - state.shots.length})`
        )
      : null
  )
}

function copyButton(text: string, what: string) {
  return h(
    'button',
    { class: 'iconbtn', title: `Copy ${what}`, on: { click: () => void copy(text, what) } },
    icon('copy', 13)
  )
}

function fileRow(file: FileDeliverable, now: number) {
  return h(
    'div',
    { class: 'drow' },
    h(
      'button',
      { class: 'dmain', title: `Open ${file.path} in Orca`, on: { click: () => void openFile(file) } },
      icon('file', 13),
      h('span', { class: 'dname' }, file.name),
      h('span', { class: 'dpath' }, file.path),
      h('span', { class: 'dmeta' }, `${file.kind === 'write' ? 'written' : 'edited'} · ${stamp(file.at, now)}`)
    ),
    copyButton(file.path, 'the path')
  )
}

function commitItem(commit: CommitRef, now: number) {
  return h(
    'div',
    { class: 'drow' },
    h(
      'div',
      { class: 'dmain static' },
      icon('commit', 13),
      h('code', { class: 'dname' }, commit.short),
      h('span', { class: 'dpath' }, commit.subject),
      h('span', { class: 'dmeta' }, `${commit.files} file${commit.files === 1 ? '' : 's'} · ${stamp(commit.at, now)}`)
    ),
    copyButton(commit.hash, `commit ${commit.short}`)
  )
}

function linkItem(link: LinkRef, now: number) {
  return h(
    'div',
    { class: 'drow' },
    h(
      'button',
      { class: 'dmain', title: link.url, on: { click: () => void openExternal(link.url) } },
      icon('link', 13),
      h('span', { class: 'dname' }, link.label),
      h('span', { class: 'dmeta' }, stamp(link.timestamp, now))
    ),
    copyButton(link.url, 'the link')
  )
}

/** A Deliverables section; `empty` null shows `content` even with nothing in it (it says so itself). */
function section(title: string, n: number, content: Node | Node[] | null, empty: string | null) {
  return h(
    'section',
    { class: 'dsec' },
    h('h3', null, title, count(n)),
    n || empty === null ? content : h('p', { class: 'hint' }, empty)
  )
}

const NO_DELIVERABLES: Deliverables = { files: [], commits: [], links: [], git: false }

function deliverablesView() {
  if (!state.workspace) return timelineView()
  // A workspace with no agent session yet still has its screenshots folder: Shots and compare work without one.
  const noSession = !state.selectedKey
  const loaded = noSession
    ? NO_DELIVERABLES
    : state.deliverables?.key === state.selectedKey
      ? state.deliverables.value
      : null
  const d = loaded ?? NO_DELIVERABLES
  const now = Date.now()
  const filters: { id: DeliverableFilter; label: string; n: number }[] = [
    { id: 'all', label: 'All', n: 0 },
    { id: 'shots', label: 'Shots', n: state.shotsTotal },
    { id: 'files', label: 'Files', n: d.files.length },
    { id: 'commits', label: 'Commits', n: d.commits.length },
    { id: 'links', label: 'Links', n: d.links.length }
  ].filter((x) => !noSession || x.id === 'all' || x.id === 'shots') as {
    id: DeliverableFilter
    label: string
    n: number
  }[]
  const f = noSession && state.deliverableFilter !== 'shots' ? 'all' : state.deliverableFilter
  const files = [...d.files].sort((a, b) => Number(b.markdown) - Number(a.markdown) || b.at - a.at)
  return h(
    'div',
    null,
    h(
      'div',
      { class: 'chips', role: 'toolbar', 'aria-label': 'Deliverables filter' },
      filters.map((x) =>
        h(
          'button',
          {
            class: `chipbtn ${f === x.id ? 'on' : ''}`,
            'aria-pressed': String(f === x.id),
            [FOCUS_ATTR]: `deliverables:${x.id}`,
            on: {
              click: () => {
                state.deliverableFilter = x.id
                render()
              }
            }
          },
          x.label,
          x.id === 'all' ? null : count(x.n)
        )
      )
    ),
    !loaded ? h('p', { class: 'hint' }, 'Loading files, commits and links…') : null,
    noSession
      ? h(
          'p',
          { class: 'hint' },
          'No agent session here yet: the files, commits and links of one show up once it runs.'
        )
      : null,
    f === 'all' || f === 'shots' ? section('Shots', state.shotsTotal, shotsSection(), null) : null,
    noSession
      ? null
      : f === 'all' || f === 'files'
        ? section(
            'Files',
            files.length,
            h(
              'div',
              { class: 'dlist' },
              files.map((x) => fileRow(x, now))
            ),
            'No workspace files written in this session.'
          )
        : null,
    noSession
      ? null
      : f === 'all' || f === 'commits'
        ? section(
            'Commits',
            d.commits.length,
            h(
              'div',
              { class: 'dlist' },
              d.commits.map((x) => commitItem(x, now))
            ),
            d.git ? 'No commits while this session ran.' : 'This workspace is not a Git checkout.'
          )
        : null,
    noSession
      ? null
      : f === 'all' || f === 'links'
        ? section(
            'Links',
            d.links.length,
            h(
              'div',
              { class: 'dlist' },
              d.links.map((x) => linkItem(x, now))
            ),
            'No links shared in this session.'
          )
        : null
  )
}

// ---------- drawing: All active ----------

function activeView() {
  if (!state.active.length) {
    return h(
      'div',
      { class: 'empty' },
      h('b', null, 'No agents running'),
      'Agents running in any workspace show up here.'
    )
  }
  const now = Date.now()
  return h(
    'div',
    null,
    state.active.map((ws) =>
      h(
        'section',
        { class: 'ws' },
        h(
          'button',
          { class: 'ws-head', title: 'Show this workspace', on: { click: () => void jump(ws.id, null) } },
          h('span', { class: 'name' }, ws.name),
          h('span', { class: 'meta' }, [ws.project, ws.branch].filter(Boolean).join(' · '))
        ),
        ws.agents.map((agent) => {
          const kind = /claude/i.test(agent.agent ?? '')
            ? 'claude'
            : /codex/i.test(agent.agent ?? '')
              ? 'codex'
              : 'antigravity'
          return h(
            'button',
            {
              class: 'ws-agent',
              title: agent.terminalId ? 'Focus this agent' : 'Show this workspace',
              on: { click: () => void jump(ws.id, agent.terminalId) }
            },
            /claude|codex|antigravity/i.test(agent.agent ?? '')
              ? badge(kind)
              : h('span', { class: 'badge', style: 'background: var(--orca-muted-foreground)' }, '··'),
            runDot({ running: true, state: agent.state }),
            h('span', { class: 'title' }, agent.title ?? agent.agent ?? 'Agent'),
            h('span', { class: 'meta' }, `${agent.state} · ${ago(agent.stateStartedAt, now)}`),
            icon('terminal', 12)
          )
        })
      )
    )
  )
}

// ---------- drawing: sheets ----------

function focusTerminalButton(terminalId: string | null) {
  const workspaceId = state.workspace?.id ?? null
  return h(
    'button',
    {
      class: 'btn',
      disabled: !workspaceId,
      title: terminalId ? "Focus the agent's terminal" : 'Show the workspace',
      on: { click: () => workspaceId && void jump(workspaceId, terminalId) }
    },
    icon('terminal', 13),
    terminalId ? 'Focus terminal' : 'Show workspace'
  )
}

function attentionSheet(which: AttentionItem['kind']) {
  const items = (state.timeline?.attention ?? []).filter((i) => i.kind === which)
  const now = Date.now()
  if (!items.length)
    return h('div', { class: 'empty' }, which === 'question' ? 'Nothing waits on you now.' : 'Nothing is stuck now.')
  return items.map((item) =>
    h(
      'article',
      { class: `attn-card ${which}` },
      h(
        'div',
        { class: 'attn-head' },
        icon(which === 'question' ? 'question' : 'alert', 14),
        h('span', null, item.reason === 'asked' ? 'Asked' : item.reason),
        h('time', null, `${duration(now - item.since)} ago`)
      ),
      h('div', { class: 'attn-title' }, item.title),
      item.detail ? h('p', { class: 'hint' }, item.detail) : null,
      item.options.length
        ? h(
            'ul',
            { class: 'options' },
            item.options.map((o) =>
              h(
                'li',
                null,
                h(
                  'div',
                  { class: 'opt' },
                  h('b', null, optionLabel(o)),
                  o.recommended ? h('span', { class: 'rec' }, 'Recommended') : null,
                  o.description ? h('div', { class: 'hint' }, o.description) : null
                ),
                copyButton(optionLabel(o), 'the answer')
              )
            )
          )
        : null,
      h(
        'div',
        { class: 'actions' },
        which === 'question'
          ? h(
              'button',
              { class: 'btn', on: { click: () => void copy(item.title, 'the question') } },
              icon('copy', 13),
              'Copy question'
            )
          : null,
        focusTerminalButton(item.terminalId)
      )
    )
  )
}

function turnSheet(t: Turn) {
  const files = state.deliverables?.key === state.selectedKey ? state.deliverables.value.files : []
  return h(
    'div',
    { class: 'turn-sheet' },
    h(
      'div',
      { class: 'meta' },
      h('span', { class: 'who' }, t.role === 'user' ? 'You' : agentName(t.agent)),
      h('span', { class: 'sep' }, '·'),
      stamp(t.at, Date.now()),
      t.state ? h('span', { class: 'flag' }, t.state) : null
    ),
    h('div', { class: 'full-text' }, t.text || '(no text: tools only)'),
    h(
      'div',
      { class: 'actions' },
      t.text
        ? h(
            'button',
            { class: 'btn', on: { click: () => void copy(t.text, 'the text') } },
            icon('copy', 13),
            'Copy text'
          )
        : null
    ),
    t.tools.length ? h('h3', null, 'Tools', count(t.tools.length)) : null,
    t.tools.length
      ? h(
          'div',
          { class: 'tools' },
          t.tools.map((name) => h('span', { class: 'chip' }, name))
        )
      : null,
    t.files?.length ? h('h3', null, 'Files', count(t.files.length)) : null,
    t.files?.length
      ? h(
          'div',
          { class: 'dlist' },
          t.files.map((path) => {
            const listed = files.find((f) => path.replace(/\\/g, '/').endsWith(f.path))
            return listed
              ? fileRow(listed, Date.now())
              : h(
                  'div',
                  { class: 'drow' },
                  h(
                    'div',
                    { class: 'dmain static' },
                    icon('file', 13),
                    h('span', { class: 'dname' }, baseName(path)),
                    h('span', { class: 'dpath' }, path)
                  ),
                  copyButton(path, 'the path')
                )
          })
        )
      : null
  )
}

function progressSheet() {
  const progress = state.timeline?.progress ?? state.card?.progress ?? null
  if (!progress) return h('div', { class: 'empty' }, 'This session keeps no checklist.')
  const mark: Record<string, string> = { done: '✓', in_progress: '▸', blocked: '!', pending: '○' }
  return h(
    'div',
    null,
    progressBar(progress),
    h(
      'ol',
      { class: 'steps' },
      progress.steps.map((s) =>
        h('li', { class: `step ${s.status}` }, h('span', { class: 'mark' }, mark[s.status]), h('span', null, s.text))
      )
    ),
    progress.total > progress.steps.length
      ? h('p', { class: 'hint' }, `+${progress.total - progress.steps.length} more steps`)
      : null
  )
}

/** What the person typed in the settings drawer and has not saved yet: kept when the drawer is built again. */
const settingsDraft: { folder: string | null; every: string | null } = { folder: null, every: null }

/**
 * The settings drawer's content, built once per settings value: redraws for other reasons (agent
 * events, toasts) keep the same nodes, so typing, focus and the text selection are never lost.
 */
let settingsNode: { source: Record<string, unknown>; el: HTMLElement } | null = null

function settingsSheet() {
  const s = state.settings
  if (!s) return h('div', { class: 'empty' }, 'Loading the settings…')
  if (settingsNode?.source === s) return settingsNode.el
  const enabled = s.summaryEnabled !== false
  const language = s.summaryLanguage === 'follow' ? 'follow' : 'ko'
  const saved = typeof s.summaryEveryPrompts === 'number' ? String(s.summaryEveryPrompts) : '3'
  const every = settingsDraft.every ?? saved
  const savedFolder = typeof s.screenshotsDir === 'string' ? s.screenshotsDir : '~/screenshots'
  const folder = settingsDraft.folder ?? savedFolder
  const folderInput = h('input', {
    type: 'text',
    class: 'input',
    value: folder,
    'aria-label': 'Screenshots folder',
    [FOCUS_ATTR]: 'settings:folder',
    on: { input: (e: Event) => (settingsDraft.folder = (e.target as HTMLInputElement).value) }
  })
  const rule = screenshotRule(savedFolder)
  const el = h(
    'div',
    { class: 'settings' },
    h(
      'label',
      { class: 'set-row' },
      h('input', {
        type: 'checkbox',
        checked: enabled,
        on: { change: (e: Event) => void saveSetting('summaryEnabled', (e.target as HTMLInputElement).checked) }
      }),
      h(
        'span',
        null,
        h('b', null, 'AI summary'),
        h('span', { class: 'hint' }, 'Claude Haiku writes the goal, status and next step.')
      )
    ),
    h(
      'label',
      { class: 'set-row col' },
      h('b', null, 'Summary language'),
      h(
        'select',
        {
          class: 'input',
          on: { change: (e: Event) => void saveSetting('summaryLanguage', (e.target as HTMLSelectElement).value) }
        },
        h('option', { value: 'ko', selected: language === 'ko' }, 'Korean (한국어)'),
        h('option', { value: 'follow', selected: language === 'follow' }, 'Follow the conversation')
      )
    ),
    h(
      'label',
      { class: 'set-row col' },
      h('b', null, 'Summarize every N prompts'),
      h('input', {
        type: 'number',
        class: 'input',
        min: '1',
        max: '20',
        value: every,
        [FOCUS_ATTR]: 'settings:every',
        on: {
          input: (e: Event) => (settingsDraft.every = (e.target as HTMLInputElement).value),
          change: (e: Event) => {
            const n = Math.round(Number((e.target as HTMLInputElement).value))
            if (n >= 1 && n <= 20) void saveSetting('summaryEveryPrompts', n)
            else toast('Pick a number from 1 to 20')
          }
        }
      })
    ),
    h(
      'div',
      { class: 'set-row col' },
      h('b', null, 'Screenshots folder'),
      h(
        'div',
        { class: 'inline' },
        folderInput,
        h(
          'button',
          {
            class: 'btn',
            on: {
              click: () => {
                const value = folderInput.value.trim()
                if (value) void saveSetting('screenshotsDir', value)
              }
            }
          },
          'Save'
        )
      ),
      h('span', { class: 'hint' }, 'Shots are read from <folder>/<project or workspace name>/.')
    ),
    h('h3', null, 'Screenshot rule for agents'),
    h(
      'p',
      { class: 'hint' },
      'Paste it into a project’s CLAUDE.md or AGENTS.md so agents save shots the Timeline shows.'
    ),
    h('pre', { class: 'rule' }, rule),
    h(
      'div',
      { class: 'actions' },
      h(
        'button',
        { class: 'btn primary', on: { click: () => void copy(rule, 'the rule for CLAUDE.md') } },
        icon('copy', 13),
        'Copy for CLAUDE.md'
      ),
      h(
        'button',
        { class: 'btn', on: { click: () => void copy(rule, 'the rule for AGENTS.md') } },
        icon('copy', 13),
        'Copy for AGENTS.md'
      )
    )
  )
  settingsNode = { source: s, el }
  return el
}

function sheetTitle(sheet: Sheet): string {
  if (sheet.kind === 'turn') return sheet.turn.role === 'user' ? 'Your prompt' : `${agentName(sheet.turn.agent)} turn`
  if (sheet.kind === 'attention') return sheet.which === 'question' ? 'Questions' : 'Stuck'
  if (sheet.kind === 'progress') return 'Checklist'
  return 'Settings'
}

/** The text field the person types in inside `root`, with its selection, to give back after a rebuild. */
function typingIn(root: HTMLElement): { key: string; start: number | null; end: number | null } | null {
  const el = document.activeElement
  if (!(el instanceof HTMLInputElement) || !root.contains(el)) return null
  const key = el.getAttribute(FOCUS_ATTR)
  if (!key) return null
  try {
    return { key, start: el.selectionStart, end: el.selectionEnd }
  } catch {
    return { key, start: null, end: null }
  }
}

function restoreTyping(root: HTMLElement, typing: ReturnType<typeof typingIn>) {
  if (!typing) return
  const el = [...root.querySelectorAll<HTMLInputElement>(`input[${FOCUS_ATTR}]`)].find(
    (input) => input.getAttribute(FOCUS_ATTR) === typing.key
  )
  if (!el) return
  el.focus({ preventScroll: true })
  try {
    if (typing.start !== null && typing.end !== null) el.setSelectionRange(typing.start, typing.end)
  } catch {
    // number fields have no selection
  }
}

function drawSheet() {
  const sheet = sheets.current
  sheetHost.hidden = !sheet
  if (sheet !== shownSheet) sheetBody.scrollTop = 0
  shownSheet = sheet
  if (!sheet) {
    sheetHead.replaceChildren()
    sheetBody.replaceChildren()
    return
  }
  const top = sheetBody.scrollTop
  sheetHead.replaceChildren(
    h(
      'button',
      { class: 'btn small', title: 'Back', on: { click: () => closeSheet(false) } },
      icon('back', 13),
      'Back'
    ),
    h('span', { class: 'sheet-title' }, sheetTitle(sheet)),
    h('button', { class: 'iconbtn', title: 'Close', on: { click: () => closeSheet(true) } }, icon('close', 14))
  )
  const content =
    sheet.kind === 'turn'
      ? turnSheet(sheet.turn)
      : sheet.kind === 'attention'
        ? attentionSheet(sheet.which)
        : sheet.kind === 'progress'
          ? progressSheet()
          : settingsSheet()
  const nodes = Array.isArray(content) ? content : [content]
  if (nodes.length !== sheetBody.childNodes.length || nodes.some((n, i) => sheetBody.childNodes[i] !== n)) {
    const typing = typingIn(sheetBody)
    sheetBody.replaceChildren(...nodes)
    restoreTyping(sheetBody, typing)
  }
  sheetBody.scrollTop = top
  sheetHost.setAttribute('aria-label', sheetTitle(sheet))
}

function compareBar() {
  if (state.tab === 'deliverables' || state.view === 'active' || (!state.before && !state.after)) return null
  const text = [state.before && `Before: ${state.before.title}`, state.after && `After: ${state.after.title}`]
    .filter(Boolean)
    .join('  ·  ')
  return h(
    'div',
    { class: 'compare-bar' },
    icon('compare'),
    h('span', { class: 'txt' }, text || 'Pick two shots'),
    h(
      'button',
      {
        class: 'btn',
        on: {
          click: () => {
            state.deliverableFilter = 'shots'
            showTab('deliverables')
          }
        }
      },
      'Compare here'
    ),
    h(
      'button',
      { class: 'btn primary', disabled: !state.before || !state.after, on: { click: () => void openLarge() } },
      icon('expand')
    )
  )
}

/** The control that has focus, by its `data-focus` key or else its title, to give it back after a redraw. */
function focusedControl(): { key: string } | { title: string } | null {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || !app.contains(el)) return null
  const key = el.closest(`[${FOCUS_ATTR}]`)?.getAttribute(FOCUS_ATTR)
  if (key) return { key }
  const title = el.getAttribute('title')
  return title ? { title } : null
}

/** Focuses the same control again without scrolling: a title that now names several controls is skipped. */
function refocus(control: { key: string } | { title: string } | null) {
  if (!control) return
  const [attr, value] = 'key' in control ? [FOCUS_ATTR, control.key] : ['title', control.title]
  const found = [...app.querySelectorAll<HTMLElement>(`[${attr}]`)].filter((el) => el.getAttribute(attr) === value)
  if (found.length === 1 && document.activeElement !== found[0]) found[0]!.focus({ preventScroll: true })
}

export function render(): void {
  const anchor = captureAnchor(body, pinKey)
  pinKey = null
  const focused = focusedControl()
  let content: Node
  if (state.loading) content = h('div', { class: 'empty' }, 'Loading…')
  else if (state.view === 'active') content = activeView()
  else if (state.tab === 'deliverables') content = deliverablesView()
  else content = timelineView()
  head.replaceChildren(topBar(), stripRow(), tabsRow(), attentionRow() ?? '')
  body.replaceChildren(state.error ? h('div', { class: 'notice', role: 'alert' }, state.error) : '', content)
  foot.replaceChildren(compareBar() ?? '', state.toast ? h('div', { class: 'toast', role: 'status' }, state.toast) : '')
  drawSheet()
  markClamped()
  clamps.drew(body.clientWidth)
  restoreAnchor(body, anchor)
  if (restoreAt) {
    // The item read when the sheet opened goes back where it was, even if turns arrived above meanwhile.
    restoreAnchor(body, restoreAt)
    restoreAt = null
  }
  refocus(focused)
}

export function start(): void {
  document.body.append(app)
  render()
  orca.plugin.on('sessions.changed', () => void loadSessions())
  orca.plugin.on('active.changed', () => void loadActive())
  orca.plugin.on('shots.changed', () => {
    void loadShots()
    refreshSession()
  })
  orca.plugin.on('summary.updated', (card) => {
    if (card.key !== state.selectedKey) return
    state.card = card
    render()
  })
  orca.settings.onDidChange(() => {
    if (state.settings) void loadSettings()
  })
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    if (sheets.current) {
      closeSheet(false)
      return
    }
    if (state.menuOpen) {
      state.menuOpen = false
      render()
    }
  })
  document.addEventListener('click', (event) => {
    if (!state.menuOpen) return
    const target = event.target as HTMLElement | null
    if (target?.closest('.session-row')) return
    state.menuOpen = false
    render()
  })
  // A panel kept alive while hidden has no size; showing it again resizes it.
  document.addEventListener('visibilitychange', viewChanged)
  window.addEventListener('resize', viewChanged)
  window.addEventListener('focus', viewChanged)
  const stopClamps = watchClamps(body, clamps)
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) stopClamps()
  })
  // No event comes while an agent sits silent: look again now and then, so Stuck shows in time.
  setInterval(() => {
    const listed = state.sessions.find((s) => s.key === state.selectedKey)
    if (state.view === 'session' && tickRefreshes(state.timeline?.session, listed)) refreshSession()
  }, ATTENTION_TICK_MS)
  void loadSessions()
  void loadActive()
}
