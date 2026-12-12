// The Timeline panel: state, data loading and drawing. Plain DOM; the worker does all file work.
import type { ActiveWorkspace, AgentKind, InfoCard, SessionInfo, Shot, TimelineData, WorkspaceRef } from '../protocol'
import { h, icon, openExternal } from '../ui/dom'
import { ago, clock, stamp } from '../ui/format'
import { fillThumb, loadImage } from '../ui/images'
import { createSlider, type Slider } from '../ui/slider'
import {
  canSummarize,
  isFrameVisible,
  loadSessionParts,
  PairLoadGate,
  TimelineRefreshGate,
  type PanelView
} from './refresh'
import { ClampRefresh, watchClamps } from './clamp'
import { ANCHOR_ATTR, captureAnchor, isSelecting, restoreAnchor } from './scroll'
import {
  agentName,
  buildTimeline,
  joinOlderPage,
  refreshTimeline,
  toggleFold,
  ZOOM_LEVELS,
  type TimelineItem
} from './timeline'

type State = {
  tab: 'timeline' | 'shots'
  view: 'session' | 'active'
  workspace: WorkspaceRef | null
  sessions: SessionInfo[]
  selectedKey: string | null
  /** The person picked the session: keep it while it exists instead of following the newest. */
  pinned: boolean
  menuOpen: boolean
  timeline: TimelineData | null
  card: InfoCard | null
  shots: Shot[]
  shotsFolder: string | null
  /** Cursor for the next page of shots, or null when all are loaded. */
  shotsNext: number | null
  shotsTotal: number
  loadingOlder: boolean
  active: ActiveWorkspace[]
  zoom: number
  expanded: Set<string>
  openTurns: Set<string>
  before: Shot | null
  after: Shot | null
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
  shots: [],
  shotsFolder: null,
  shotsNext: null,
  shotsTotal: 0,
  loadingOlder: false,
  active: [],
  zoom: 1,
  expanded: new Set(),
  openTurns: new Set(),
  before: null,
  after: null,
  loading: true,
  error: null,
  toast: null
}

// The scroll box stays in the page across redraws: taking it out would reset its scroll position.
const head = h('div', { class: 'chrome' })
const body = h('div', { class: 'body' })
const foot = h('div', { class: 'chrome' })
const app = h('div', { id: 'app' }, head, body, foot)
/** The attribute naming a control across redraws, to give its focus back. */
const FOCUS_ATTR = 'data-focus'
/** The timeline item the person just pressed: the next redraw keeps it where it was on screen. */
let pinKey: string | null = null
let toastTimer: ReturnType<typeof setTimeout> | undefined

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

function badge(agent: AgentKind) {
  const short = agent === 'claude' ? 'CC' : agent === 'codex' ? 'CX' : 'AG'
  return h('span', { class: `badge ${agent}`, title: agentName(agent) }, short)
}

function runDot(session: { running: boolean; state: string | null }) {
  const cls = session.running ? (session.state ?? 'working') : 'idle'
  const label = session.running ? `Running (${session.state ?? 'working'})` : 'Not running'
  return h('span', { class: `run-dot ${cls}`, title: label, 'aria-label': label })
}

// ---------- loading ----------

const gate = new TimelineRefreshGate()

function panelView(): PanelView {
  return { visible: isFrameVisible(document, window), view: state.view, tab: state.tab }
}

/** Loads the session when the Timeline shows; otherwise keeps the change for when it does. */
function refreshSession(): void {
  if (gate.request(panelView())) void loadSession()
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
      state.before = null
      state.after = null
    }
    const stillThere = state.selectedKey && result.sessions.some((s) => s.key === state.selectedKey)
    if (!state.pinned || !stillThere) state.selectedKey = result.selectedKey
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
  if (seq !== sessionSeq) return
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
async function loadShots(more = false) {
  const cursor = more ? state.shotsNext : null
  if (more && cursor === null) return
  const seq = ++shotsSeq
  try {
    const result = await orca.plugin.request('shots.list', { key: state.selectedKey, cursor })
    if (seq !== shotsSeq) return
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

// ---------- actions ----------

function selectSession(key: string) {
  state.selectedKey = key
  state.pinned = true
  state.menuOpen = false
  state.expanded.clear()
  state.openTurns.clear()
  state.timeline = null
  state.card = null
  render()
  refreshSession()
  void loadShots()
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

// ---------- drawing ----------

function topBar() {
  const activeCount = state.active.reduce((n, w) => n + w.agents.length, 0)
  const zoom = state.zoom
  return h(
    'div',
    { class: 'top' },
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      (['timeline', 'shots'] as const).map((tab) =>
        h(
          'button',
          {
            class: `tab ${state.tab === tab && state.view === 'session' ? 'on' : ''}`,
            role: 'tab',
            'aria-selected': String(state.tab === tab),
            on: {
              click: () => {
                state.tab = tab
                state.view = 'session'
                render()
                viewChanged()
              }
            }
          },
          tab === 'timeline' ? 'Timeline' : `Shots${state.shotsTotal ? ` ${state.shotsTotal}` : ''}`
        )
      )
    ),
    h(
      'button',
      {
        class: `pill ${state.view === 'active' ? 'on' : ''}`,
        title: 'Agents running in every workspace',
        on: {
          click: () => {
            state.view = state.view === 'active' ? 'session' : 'active'
            render()
            if (state.view === 'active') void loadActive()
            else viewChanged()
          }
        }
      },
      `All active (${activeCount})`
    ),
    h('span', { class: 'spacer' }),
    h(
      'div',
      { class: 'zoom', role: 'group', 'aria-label': 'Timeline zoom' },
      h(
        'button',
        {
          class: 'iconbtn',
          title: 'Zoom out',
          disabled: zoom <= 0,
          on: {
            click: () => {
              state.zoom = Math.max(0, zoom - 1)
              render()
            }
          }
        },
        icon('minus')
      ),
      h(
        'button',
        {
          class: 'iconbtn',
          title: 'Zoom in',
          disabled: zoom >= ZOOM_LEVELS.length - 1,
          on: {
            click: () => {
              state.zoom = Math.min(ZOOM_LEVELS.length - 1, zoom + 1)
              render()
            }
          }
        },
        icon('plus')
      )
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

function infoCard() {
  const card = state.card
  if (!card) return null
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
  const goal = card.goal ?? card.title
  const now = Date.now()
  return h(
    'section',
    { class: 'card', 'aria-label': 'Info card' },
    h(
      'div',
      { class: 'card-head' },
      h('span', { class: 'card-icon' }, icon('target', 16)),
      h('div', { class: 'goal' }, h('span', { class: 'label' }, card.goal ? 'Goal' : 'Session'), goal),
      refresh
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
    card.references.length
      ? h(
          'div',
          { class: 'refs' },
          card.references.map((ref) =>
            h(
              'button',
              {
                class: `ref ${ref.kind}`,
                title: ref.url ?? `${ref.kind === 'pr' ? 'Pull request' : 'Issue'} #${ref.number}`,
                disabled: !ref.url,
                on: { click: () => ref.url && void openExternal(ref.url) }
              },
              icon(ref.kind === 'pr' ? 'pr' : 'issue', 12),
              `${ref.kind === 'pr' ? 'PR' : 'Issue'} #${ref.number}`
            )
          )
        )
      : null,
    card.links.length
      ? h(
          'div',
          { class: 'links' },
          card.links
            .slice(0, 12)
            .map((link) =>
              h(
                'button',
                { class: 'link', title: link.url, on: { click: () => void openExternal(link.url) } },
                icon('link', 12),
                h('span', { class: 't' }, link.label),
                h('time', null, stamp(link.timestamp, now))
              )
            )
        )
      : null,
    card.notice ? h('div', { class: 'notice' }, card.notice) : null
  )
}

function wave() {
  const svg = icon('minus', 22)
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
      h(
        'div',
        { class: 'shot-title' },
        icon('image', 12),
        ' ',
        shot.title,
        tag ? h('span', { class: 'sel-tag' }, tag) : null
      ),
      h('time', null, clock(shot.at)),
      h('span', { class: 'src' }, shot.source === 'folder' ? 'folder' : 'detected'),
      shot.note ? h('div', { class: 'shot-note' }, shot.note) : null
    )
  )
}

function timelineItem(item: TimelineItem) {
  const level = ZOOM_LEVELS[state.zoom]!
  switch (item.kind) {
    case 'now':
      return h('li', { class: 'now', [ANCHOR_ATTR]: 'now' }, h('span', { class: 'dot' }), 'Now')
    case 'date':
      return h('li', { class: 'date' }, item.label)
    case 'gap':
      return h('li', { class: 'gap', title: 'No activity' }, wave(), item.label)
    case 'fold': {
      const key = `fold:${item.id}`
      return h(
        'li',
        { class: 'fold-row', [ANCHOR_ATTR]: key },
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
          item.open ? `Hide ${item.count}` : `+${item.count}`
        )
      )
    }
    case 'shot':
      return h(
        'li',
        { class: 'shot', [ANCHOR_ATTR]: `shot:${item.shot.id}` },
        h('span', { class: 'dot' }),
        shotCard(item.shot, level.thumb)
      )
    case 'turn': {
      const t = item.turn
      const key = `turn:${t.id}`
      const who = t.role === 'user' ? 'You' : agentName(t.agent)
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
      const text = h(
        'div',
        {
          class: `turn-text ${open ? 'open' : ''}`,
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
        t.text || (t.tools.length ? 'Working…' : '')
      )
      const hidden = open ? 0 : t.tools.length - 5
      const tools = t.tools.length
        ? h(
            'div',
            { class: 'tools' },
            (open ? t.tools : t.tools.slice(0, 5)).map((name) => h('span', { class: 'chip' }, name)),
            hidden > 0
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'chip more-tools',
                    title: 'Show every tool',
                    on: { click: () => setOpen(true) }
                  },
                  `+${hidden}`
                )
              : null
          )
        : null
      return h(
        'li',
        {
          class: `turn ${t.role} ${t.role === 'assistant' ? t.agent : ''} ${t.state ?? ''} ${open ? 'open' : ''}`,
          [ANCHOR_ATTR]: key
        },
        h('span', { class: 'dot' }),
        h(
          'div',
          { class: 'turn-head' },
          h('span', { class: 'who' }, who),
          h('time', null, clock(t.at)),
          t.state ? h('span', { class: 'flag' }, t.state) : null,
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
            icon('chevron', 12)
          )
        ),
        text,
        state.zoom > 0 ? tools : null
      )
    }
  }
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
  const items = buildTimeline(data.turns, data.shots, { now: Date.now(), gapMs: level.gapMs, expanded: state.expanded })
  parts.push(h('ol', { class: 'tl', 'aria-label': 'Session timeline' }, items.map(timelineItem)))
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

function shotsView() {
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

function compareBar() {
  if (state.tab === 'shots' || state.view === 'active' || (!state.before && !state.after)) return null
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
            state.tab = 'shots'
            render()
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
  else if (state.tab === 'shots') content = shotsView()
  else content = timelineView()
  head.replaceChildren(topBar(), state.view === 'session' ? sessionPicker() : '')
  body.replaceChildren(state.error ? h('div', { class: 'notice', role: 'alert' }, state.error) : '', content)
  foot.replaceChildren(compareBar() ?? '', state.toast ? h('div', { class: 'toast', role: 'status' }, state.toast) : '')
  markClamped()
  clamps.drew(body.clientWidth)
  restoreAnchor(body, anchor)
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
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.menuOpen) {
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
  void loadSessions()
  void loadActive()
}
