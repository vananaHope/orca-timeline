// Keeps what the person reads in place while the panel redraws. Typed against a few DOM members, so it runs in Node tests.

export type Rect = { top: number; bottom: number }
export type AnchorElement = { getAttribute(name: string): string | null; getBoundingClientRect(): Rect }
export type ScrollBox = {
  scrollTop: number
  getBoundingClientRect(): Rect
  querySelectorAll(selectors: string): Iterable<AnchorElement>
}

/** The attribute naming a timeline item across redraws (`turn:<id>`, `fold:<id>`, `shot:<id>`, `now`). */
export const ANCHOR_ATTR = 'data-anchor'

export type ScrollAnchor = {
  /** The item kept in place, or null to keep `scrollTop` alone. */
  key: string | null
  /** Its top, from the top of the scroll box, before the redraw. */
  offset: number
  scrollTop: number
  /** At the very top before the redraw: stay there, so newer turns show as they arrive. */
  atTop: boolean
  /** The item the person just pressed: kept in place even at the top. */
  pinned: boolean
}

function find(box: ScrollBox, key: string): AnchorElement | null {
  for (const el of box.querySelectorAll(`[${ANCHOR_ATTR}]`)) if (el.getAttribute(ANCHOR_ATTR) === key) return el
  return null
}

/**
 * Notes where the reading position is before a redraw: the item the person pressed (`pinKey`)
 * when given, otherwise the first item showing at the top of the box.
 */
export function captureAnchor(box: ScrollBox, pinKey: string | null = null): ScrollAnchor {
  const top = box.getBoundingClientRect().top
  const scrollTop = box.scrollTop
  const pinned = pinKey ? find(box, pinKey) : null
  if (pinned && pinKey) {
    return { key: pinKey, offset: pinned.getBoundingClientRect().top - top, scrollTop, atTop: false, pinned: true }
  }
  if (scrollTop <= 0) return { key: null, offset: 0, scrollTop: 0, atTop: true, pinned: false }
  for (const el of box.querySelectorAll(`[${ANCHOR_ATTR}]`)) {
    const rect = el.getBoundingClientRect()
    if (rect.bottom > top) {
      return { key: el.getAttribute(ANCHOR_ATTR), offset: rect.top - top, scrollTop, atTop: false, pinned: false }
    }
  }
  return { key: null, offset: 0, scrollTop, atTop: false, pinned: false }
}

/** After a redraw: scrolls so the noted item sits where it was, or back to the old `scrollTop` when it is gone. */
export function restoreAnchor(box: ScrollBox, anchor: ScrollAnchor): void {
  if (anchor.atTop) {
    box.scrollTop = 0
    return
  }
  box.scrollTop = anchor.scrollTop
  const el = anchor.key ? find(box, anchor.key) : null
  if (!el) return
  const moved = el.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offset
  if (moved) box.scrollTop = box.scrollTop + moved
}

/** A press that ends a text selection (a drag to copy) is not a toggle. */
export function isSelecting(selection: { isCollapsed: boolean; toString(): string } | null): boolean {
  return !!selection && !selection.isCollapsed && selection.toString().trim().length > 0
}
