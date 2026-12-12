import { assert, test } from 'orca/testing'
import { ANCHOR_ATTR, captureAnchor, isSelecting, restoreAnchor, type AnchorElement, type ScrollBox } from './scroll'
import { SheetStack } from './view'

/** A scroll box 300px tall whose top sits 100px down the page, holding items stacked top to bottom. */
class FakeBox implements ScrollBox {
  private top = 0
  constructor(private items: { key: string; height: number }[]) {}

  get scrollTop(): number {
    return this.top
  }
  set scrollTop(value: number) {
    const max = Math.max(0, this.items.reduce((n, i) => n + i.height, 0) - 300)
    this.top = Math.min(max, Math.max(0, value))
  }
  getBoundingClientRect() {
    return { top: 100, bottom: 400 }
  }
  querySelectorAll(): AnchorElement[] {
    let y = 0
    return this.items.map((item) => {
      const top = 100 + y - this.top
      y += item.height
      return {
        getAttribute: (name: string) => (name === ANCHOR_ATTR ? item.key : null),
        getBoundingClientRect: () => ({ top, bottom: top + item.height })
      }
    })
  }
  /** A redraw: new content in the same box, which keeps its scrollTop (clamped). */
  redraw(items: { key: string; height: number }[]) {
    this.items = items
    this.scrollTop = this.top
  }
  topOf(key: string): number {
    return this.querySelectorAll()
      .find((el) => el.getAttribute(ANCHOR_ATTR) === key)!
      .getBoundingClientRect().top
  }
}

const rows = (n: number, height = 40) => Array.from({ length: n }, (_, i) => ({ key: `turn:t${i}`, height }))

test('scroll: opening a clamped turn keeps it in place and the scroll position unchanged', () => {
  const box = new FakeBox(rows(30))
  box.scrollTop = 400
  const before = box.topOf('turn:t12')
  const anchor = captureAnchor(box, 'turn:t12')
  box.redraw(rows(30).map((r) => (r.key === 'turn:t12' ? { ...r, height: 400 } : r)))
  restoreAnchor(box, anchor)
  assert.equal(box.scrollTop, 400)
  assert.equal(box.topOf('turn:t12'), before)
})

test('scroll: folding an opened +N run keeps its button where it was', () => {
  const fold = { key: 'fold:fold-t20', height: 20 }
  const run = rows(20).map((r) => ({ ...r, key: `${r.key}-run` }))
  const after = rows(10).map((r) => ({ ...r, key: `${r.key}-after` }))
  const box = new FakeBox([...rows(10), fold, ...run, ...after])
  box.scrollTop = 350
  const before = box.topOf(fold.key)
  const anchor = captureAnchor(box, fold.key)
  box.redraw([...rows(10), fold, ...after])
  restoreAnchor(box, anchor)
  assert.equal(box.topOf(fold.key), before)
  assert.equal(box.scrollTop, 350)
})

test('scroll: turns arriving above do not push what the person reads out of place', () => {
  const box = new FakeBox(rows(30))
  box.scrollTop = 410
  const anchor = captureAnchor(box)
  assert.equal(anchor.key, 'turn:t10', 'the first item showing at the top')
  const reading = box.topOf('turn:t10')
  box.redraw([{ key: 'turn:new1', height: 40 }, { key: 'turn:new2', height: 90 }, ...rows(30)])
  restoreAnchor(box, anchor)
  assert.equal(box.topOf('turn:t10'), reading)
  assert.equal(box.scrollTop, 540)
})

test('scroll: at the very top the panel stays at the top, so new turns show', () => {
  const box = new FakeBox(rows(30))
  const anchor = captureAnchor(box)
  assert.equal(anchor.atTop, true)
  box.redraw([{ key: 'turn:new', height: 40 }, ...rows(30)])
  restoreAnchor(box, anchor)
  assert.equal(box.scrollTop, 0)
})

test('scroll: a pressed item at the top is kept in place too', () => {
  const box = new FakeBox(rows(30))
  const anchor = captureAnchor(box, 'turn:t2')
  assert.equal(anchor.pinned, true)
  box.redraw(rows(30).map((r) => (r.key === 'turn:t2' ? { ...r, height: 300 } : r)))
  restoreAnchor(box, anchor)
  assert.equal(box.scrollTop, 0)
  assert.equal(box.topOf('turn:t2'), 180)
})

test('scroll: when the noted item is gone the old scroll position is kept', () => {
  const box = new FakeBox(rows(30))
  box.scrollTop = 200
  const anchor = captureAnchor(box)
  box.redraw(rows(30).map((r) => ({ ...r, key: `${r.key}-other` })))
  restoreAnchor(box, anchor)
  assert.equal(box.scrollTop, 200)
})

test('toggle: a drag that selects text is not a press', () => {
  assert.equal(isSelecting(null), false)
  assert.equal(isSelecting({ isCollapsed: true, toString: () => '' }), false)
  assert.equal(isSelecting({ isCollapsed: false, toString: () => '  ' }), false)
  assert.equal(isSelecting({ isCollapsed: false, toString: () => 'copy me' }), true)
})

test('scroll: a drill-down sheet opens over the panel and closes back to the same reading position', () => {
  const box = new FakeBox(rows(30))
  box.scrollTop = 410
  const reading = box.topOf('turn:t10')
  const sheets = new SheetStack<string, ReturnType<typeof captureAnchor>>()
  sheets.open('turn', captureAnchor(box), 'sheet:turn:t10')
  // Redraws while the sheet is open: new turns arrive above, each redraw keeps the reading item.
  const redrawAnchor = captureAnchor(box)
  box.redraw([{ key: 'turn:new', height: 120 }, ...rows(30)])
  restoreAnchor(box, redrawAnchor)
  const entry = sheets.close()!
  assert.equal(entry.opener, 'sheet:turn:t10')
  const closeAnchor = captureAnchor(box)
  box.redraw([{ key: 'turn:new', height: 120 }, ...rows(30)])
  restoreAnchor(box, closeAnchor)
  restoreAnchor(box, entry.position)
  assert.equal(box.topOf('turn:t10'), reading, 'the item read before the sheet is where it was')
  assert.equal(box.scrollTop, 530)
})

test('scroll: a sheet opened at the very top closes back to the top, showing what arrived', () => {
  const box = new FakeBox(rows(30))
  const sheets = new SheetStack<string, ReturnType<typeof captureAnchor>>()
  sheets.open('settings', captureAnchor(box))
  box.redraw([{ key: 'turn:new', height: 40 }, ...rows(30)])
  restoreAnchor(box, sheets.back()!.position)
  assert.equal(box.scrollTop, 0)
})
