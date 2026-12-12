// When the panel loads a session and may let Claude Haiku run. Pure: unit-tested in Node.

export type PanelView = {
  /** The person can see the panel now. */
  visible: boolean
  view: 'session' | 'active'
  tab: 'timeline' | 'shots'
}

/** True while the person sees the Timeline tab: the only time a summary may start by itself. */
export function canSummarize(view: PanelView): boolean {
  return view.visible && view.view === 'session' && view.tab === 'timeline'
}

/**
 * A panel kept alive while hidden (`whenHidden: keep`) hears every agent event. Session loads
 * (timeline and Info Card) run only while the Timeline shows; changes heard while it is hidden,
 * or while Shots or All active shows, are kept and load once when the Timeline shows again.
 */
export class TimelineRefreshGate {
  private pending = false

  /** A change arrived: true to load now; otherwise it is kept for `resume`. */
  request(view: PanelView): boolean {
    if (canSummarize(view)) {
      this.pending = false
      return true
    }
    this.pending = true
    return false
  }

  /** The view changed (tab, visibility): true when kept changes should load now. */
  resume(view: PanelView): boolean {
    if (!this.pending || !canSummarize(view)) return false
    this.pending = false
    return true
  }

  get hasPending(): boolean {
    return this.pending
  }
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
