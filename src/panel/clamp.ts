// Measures again which turn texts are cut when the panel changes width or shows again. Pure core: unit-tested in Node.

/**
 * Decides when to measure the cut texts again: once per frame after the box's width really
 * changed, or after the panel shows again. A box without a width (a hidden panel) measures
 * nothing; it is measured as soon as it has one again.
 */
export class ClampRefresh {
  private width = -1
  private queued = false

  constructor(
    private readonly schedule: (run: () => void) => void,
    private readonly measure: () => void
  ) {}

  /** The panel drew and measured at `width` (0 while hidden, which measures nothing that holds). */
  drew(width: number): void {
    this.width = width
  }

  /** The box now has `width`. */
  resized(width: number): void {
    if (width === this.width) return
    this.width = width
    if (width > 0) this.queue()
  }

  /** The panel shows again after being hidden. */
  shown(width: number): void {
    this.width = width
    if (width > 0) this.queue()
  }

  private queue() {
    if (this.queued) return
    this.queued = true
    this.schedule(() => {
      this.queued = false
      this.measure()
    })
  }
}

type Box = Element & { clientWidth: number }

/**
 * Measures again when `box` changes width (`ResizeObserver`, else window `resize`) or the page
 * shows again; returns the function that stops listening.
 */
export function watchClamps(box: Box, refresh: ClampRefresh): () => void {
  const resized = () => refresh.resized(box.clientWidth)
  const visibility = () => {
    if (document.visibilityState === 'visible') refresh.shown(box.clientWidth)
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resized) : null
  if (observer) observer.observe(box)
  else window.addEventListener('resize', resized)
  document.addEventListener('visibilitychange', visibility)
  return () => {
    observer?.disconnect()
    window.removeEventListener('resize', resized)
    document.removeEventListener('visibilitychange', visibility)
  }
}
