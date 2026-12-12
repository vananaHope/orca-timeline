// When the panel loads a session and may let Claude Haiku run. Pure: unit-tested in Node.

export type PanelView = {
  /** The person can see the panel now. */
  visible: boolean
  view: 'session' | 'active'
  tab: 'timeline' | 'deliverables'
}

/** True while the person sees the Timeline tab: the only time a summary may start by itself. */
export function canSummarize(view: PanelView): boolean {
  return view.visible && view.view === 'session' && view.tab === 'timeline'
}

/**
 * A panel kept alive while hidden (`whenHidden: keep`) hears every agent event. Session loads
 * (timeline and Info Card) run only while the Timeline shows; changes heard while it is hidden,
 * or while Deliverables or All active shows, are kept and load once when the Timeline shows again.
 * Deliverables keeps its Questions and Stuck live: a change heard while the panel was hidden or on
 * All active loads the timeline once when Deliverables shows, the summary still waiting for the Timeline.
 */
export class TimelineRefreshGate {
  /** A change not yet loaded with the summary allowed. */
  private pending = false
  /** A change not yet loaded at all: the timeline (Questions, Stuck) is out of date. */
  private stale = false

  /** A change arrived: true to load now; otherwise it is kept for `resume`. */
  request(view: PanelView): boolean {
    if (canSummarize(view)) {
      this.pending = false
      this.stale = false
      return true
    }
    this.pending = true
    // Shown on Deliverables, the caller loads the timeline quietly at once (`refreshesQuietly`).
    this.stale = !refreshesQuietly(view)
    return false
  }

  /** The view changed (tab, visibility): true when kept changes should load now. */
  resume(view: PanelView): boolean {
    if (canSummarize(view)) {
      if (!this.pending) return false
      this.pending = false
      this.stale = false
      return true
    }
    // Deliverables shows again: its timeline loads, and the summary stays kept for the Timeline.
    if (this.stale && refreshesQuietly(view)) {
      this.stale = false
      return true
    }
    return false
  }

  get hasPending(): boolean {
    return this.pending
  }
}

/**
 * True when a change should still reload the session's timeline (Questions, Stuck, progress) though
 * the summary waits: the person sees the Deliverables tab, whose Questions and Stuck pills stay live.
 */
export function refreshesQuietly(view: PanelView): boolean {
  return view.visible && view.view === 'session' && view.tab === 'deliverables'
}

/** How often the panel looks again at a running session with no event: a silent agent turns Stuck in time. */
export const ATTENTION_TICK_MS = 60 * 1000

/**
 * A tick reloads only a running session: a finished one cannot turn Stuck. `listed` is the selected
 * session as the session list has it, for when no timeline is loaded yet (another session was just
 * picked while the panel was hidden): the tick still runs then.
 */
export function tickRefreshes(
  session: { running: boolean } | null | undefined,
  listed?: { running: boolean } | null
): boolean {
  return (session ?? listed)?.running === true
}

/** What loading a session gave: each part on its own, so one failing does not hide the other. */
export type SessionLoad<T, C> = { timeline: T | null; card: C | null; timelineError: unknown; cardError: unknown }

/**
 * Asks for the timeline and the Info Card together and settles both: a summary that fails or
 * times out never keeps the timeline and its shots from showing, and the other way round.
 */
export async function loadSessionParts<T, C>(
  timeline: () => Promise<T>,
  card: () => Promise<C>
): Promise<SessionLoad<T, C>> {
  const [t, c] = await Promise.allSettled([timeline(), card()])
  return {
    timeline: t.status === 'fulfilled' ? t.value : null,
    card: c.status === 'fulfilled' ? c.value : null,
    timelineError: t.status === 'rejected' ? t.reason : null,
    cardError: c.status === 'rejected' ? c.reason : null
  }
}

/** The frame is shown: its document is visible and its viewport has a size (a hidden panel has none). */
export function isFrameVisible(
  doc: { visibilityState: string },
  win: { innerWidth: number; innerHeight: number }
): boolean {
  return doc.visibilityState === 'visible' && win.innerWidth > 0 && win.innerHeight > 0
}

/** The shots part of the panel state: the list, its folder and paging, and the pair picked from it. */
export type ShotsState<S> = {
  shots: S[]
  shotsFolder: string | null
  shotsNext: number | null
  shotsTotal: number
  before: S | null
  after: S | null
}

/**
 * Another workspace took the focus: its shots are not known yet, so none show until they load,
 * and the pair picked from the previous workspace's shots is dropped with them.
 */
export function clearShots<S>(state: ShotsState<S>): void {
  state.shots = []
  state.shotsFolder = null
  state.shotsNext = null
  state.shotsTotal = 0
  state.before = null
  state.after = null
}

export type PairLoadState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'failed'; error: string }

/**
 * Loads for one pair of shots (the inline comparison's before and after) at a time. A pair is
 * asked for once: while it loads, and after it failed, drawing again asks for nothing; only
 * `retry` (the person's button) or another pair asks again. Without it, a failing image would be
 * asked for again on every redraw, and the failure notice itself redraws.
 */
export class PairLoadGate {
  private key: string | null = null
  private status: PairLoadState = { kind: 'idle' }

  /** The state of the pair `key`: idle for any pair other than the last one asked for. */
  stateOf(key: string): PairLoadState {
    return this.key === key ? this.status : { kind: 'idle' }
  }

  /** True when the pair should be asked for now; it is then loading. */
  start(key: string): boolean {
    if (this.key === key && this.status.kind !== 'idle') return false
    this.key = key
    this.status = { kind: 'loading' }
    return true
  }

  /** The load of `key` ended well; false when another pair was asked for meanwhile. */
  succeed(key: string): boolean {
    if (this.key !== key) return false
    this.status = { kind: 'idle' }
    return true
  }

  /** The load of `key` failed; false when another pair was asked for meanwhile. */
  fail(key: string, error: string): boolean {
    if (this.key !== key) return false
    this.status = { kind: 'failed', error }
    return true
  }

  /** The person asked to try the failed pair again. */
  retry(key: string): void {
    if (this.key === key && this.status.kind === 'failed') this.status = { kind: 'idle' }
  }
}
