// The single view's zoom: fit the window, actual pixels, and the steps + and − go through. Pure: unit-tested in Node.

export const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8] as const

/** The scale that shows the whole image in `box`, never above actual size. */
export function fitScale(image: { width: number; height: number }, box: { width: number; height: number }): number {
  if (!(image.width > 0) || !(image.height > 0) || !(box.width > 0) || !(box.height > 0)) return 1
  return Math.min(1, box.width / image.width, box.height / image.height)
}

/**
 * The next step above (`1`) or below (`-1`) `scale`. Past either end the scale stays: − never
 * enlarges a fit smaller than the smallest step, and + never shrinks one larger than the largest.
 */
export function nextZoom(scale: number, direction: 1 | -1): number {
  const eps = 1e-6
  if (direction > 0) return ZOOM_STEPS.find((z) => z > scale + eps) ?? Math.max(scale, ZOOM_STEPS.at(-1)!)
  return [...ZOOM_STEPS].reverse().find((z) => z < scale - eps) ?? Math.min(scale, ZOOM_STEPS[0])
}

/** `75%`. */
export function zoomLabel(scale: number): string {
  return `${Math.round(scale * 100)}%`
}
