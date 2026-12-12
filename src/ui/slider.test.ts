import { assert, test } from 'orca/testing'

/** Just enough of a DOM, a ResizeObserver and frames for `createSlider`, all under the test's control. */
class FakeElement {
  readonly children: FakeElement[] = []
  readonly attrs: Record<string, string> = {}
  readonly style: Record<string, string> = {}
  readonly listeners = new Map<string, () => void>()
  className = ''
  src = ''
  naturalWidth = 1100
  naturalHeight = 800
  clientWidth = 320
  constructor(readonly tagName: string) {}
  appendChild(child: FakeElement) {
    this.children.push(child)
    return child
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value
  }
  addEventListener(type: string, fn: () => void) {
    this.listeners.set(type, fn)
  }
  removeEventListener(type: string, fn: () => void) {
    if (this.listeners.get(type) === fn) this.listeners.delete(type)
  }
}

type Observer = { callback: (entries: { contentRect: { width: number } }[]) => void; observed: number; off: boolean }

function fakeWorld() {
  const observers: Observer[] = []
  const frames = new Map<number, () => void>()
  let next = 1
  const g = globalThis as Record<string, unknown>
  const saved = {
    document: g.document,
    ResizeObserver: g.ResizeObserver,
    raf: g.requestAnimationFrame,
    caf: g.cancelAnimationFrame
  }
  g.document = {
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    createTextNode: (text: string) => Object.assign(new FakeElement('#text'), { data: text })
  }
  g.ResizeObserver = class {
    private readonly o: Observer
    constructor(callback: Observer['callback']) {
      this.o = { callback, observed: 0, off: false }
      observers.push(this.o)
    }
    observe() {
      this.o.observed += 1
    }
    disconnect() {
      this.o.off = true
    }
  }
  g.requestAnimationFrame = (fn: () => void) => {
    frames.set(next, fn)
    return next++
  }
  g.cancelAnimationFrame = (id: number) => frames.delete(id)
  return {
    observers,
    frames,
    resize(width: number) {
      for (const o of observers) if (!o.off) o.callback([{ contentRect: { width } }])
    },
    runFrames() {
      const queued = [...frames.values()]
      frames.clear()
      for (const fn of queued) fn()
    },
    restore() {
      g.document = saved.document
      g.ResizeObserver = saved.ResizeObserver
      g.requestAnimationFrame = saved.raf
      g.cancelAnimationFrame = saved.caf
    }
  }
}

test('slider: a resize is laid out in the next frame, never inside the ResizeObserver callback', async () => {
  const world = fakeWorld()
  try {
    const { createSlider } = await import('./slider')
    const side = { src: 'data:image/png;base64,', label: 'x', time: '' }
    const slider = createSlider({ before: side, after: side, maxHeight: () => 420 })
    const el = slider.el as unknown as FakeElement
    const stage = (el.children[0] as FakeElement).children[0] as FakeElement
    assert.equal(world.observers.length, 1)
    assert.equal(world.observers[0]!.observed, 1)

    world.resize(320)
    assert.equal(stage.style.width, undefined, 'no layout write inside the observer callback')
    assert.equal(world.frames.size, 1, 'one layout waits for the next frame')
    world.resize(320)
    world.resize(321)
    assert.equal(world.frames.size, 1, 'resizes before that frame share it')
    world.runFrames()
    assert.equal(stage.style.width, '320px')
    assert.equal(stage.style.height, '233px')

    // The stage's own growth changes only the box's height: the same width asks for no new layout.
    world.resize(321)
    assert.equal(world.frames.size, 0)

    // Dropped: it stops watching, and a layout still waiting for its frame is cancelled.
    world.resize(500)
    assert.equal(world.frames.size, 1)
    slider.dispose()
    assert.equal(world.frames.size, 0, 'the waiting frame is cancelled')
    assert.equal(world.observers[0]!.off, true, 'the observer is disconnected')
    world.resize(600)
    assert.equal(world.frames.size, 0)
  } finally {
    world.restore()
  }
})
