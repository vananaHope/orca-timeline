import { assert, test } from 'orca/testing'
import { ClampRefresh } from './clamp'

function setup() {
  const frames: (() => void)[] = []
  let measured = 0
  const refresh = new ClampRefresh(
    (run) => frames.push(run),
    () => (measured += 1)
  )
  const flush = () => {
    for (const run of frames.splice(0)) run()
  }
  return { refresh, frames, flush, measured: () => measured }
}

test('clamps: narrowing or widening the panel measures the cut texts again, once per frame', () => {
  const { refresh, frames, flush, measured } = setup()
  refresh.drew(360)
  refresh.resized(360)
  assert.equal(frames.length, 0, 'the same width measures nothing')
  refresh.resized(300)
  refresh.resized(280)
  assert.equal(frames.length, 1, 'many resizes in one frame measure once')
  flush()
  assert.equal(measured(), 1)
  refresh.resized(520)
  flush()
  assert.equal(measured(), 2, 'widening measures again')
})

test('clamps: a hidden panel measures nothing and measures as soon as it shows again', () => {
  const { refresh, frames, flush, measured } = setup()
  refresh.drew(360)
  refresh.resized(0)
  assert.equal(frames.length, 0, 'hidden: no size, nothing to measure')
  refresh.drew(0)
  refresh.resized(360)
  flush()
  assert.equal(measured(), 1, 'back at the old width after a redraw while hidden: measured again')
  refresh.shown(360)
  flush()
  assert.equal(measured(), 2, 'showing again measures again')
  refresh.shown(0)
  assert.equal(frames.length, 0)
})
