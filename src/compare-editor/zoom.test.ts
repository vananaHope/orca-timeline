import { assert, test } from 'orca/testing'
import { fitScale, nextZoom, ZOOM_STEPS, zoomLabel } from './zoom'

test('single view: fit shows the whole image, never above actual size', () => {
  assert.equal(fitScale({ width: 2000, height: 1000 }, { width: 1000, height: 1000 }), 0.5)
  assert.equal(fitScale({ width: 1000, height: 2000 }, { width: 1000, height: 500 }), 0.25)
  assert.equal(fitScale({ width: 200, height: 100 }, { width: 1000, height: 1000 }), 1, 'a small image stays 100%')
  assert.equal(fitScale({ width: 0, height: 0 }, { width: 100, height: 100 }), 1)
  assert.equal(fitScale({ width: 100, height: 100 }, { width: 0, height: 0 }), 1, 'a hidden tab measures nothing')
})

test('single view: + and − step from the current scale and stop at the ends', () => {
  assert.equal(nextZoom(1, 1), 1.5)
  assert.equal(nextZoom(1, -1), 0.75)
  assert.equal(nextZoom(0.6, 1), 0.75, 'from a fit scale, the next step above')
  assert.equal(nextZoom(0.6, -1), 0.5)
  assert.equal(nextZoom(ZOOM_STEPS.at(-1)!, 1), ZOOM_STEPS.at(-1))
  assert.equal(nextZoom(ZOOM_STEPS[0], -1), ZOOM_STEPS[0])
  assert.equal(nextZoom(0.05, -1), 0.05, 'a fit below the smallest step: − does not enlarge it')
  assert.equal(nextZoom(0.05, 1), 0.1)
  assert.equal(nextZoom(12, 1), 12, 'past the largest step: + does not shrink it')
  assert.equal(nextZoom(12, -1), 8)
  assert.equal(zoomLabel(0.754), '75%')
})
