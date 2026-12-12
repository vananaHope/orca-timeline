// A before/after comparison slider: drag the handle, or ←/→ (Shift for bigger steps) when focused.
import { h } from './dom'

export type SliderSide = { src: string; label: string; time: string }

export type SliderOptions = {
  before: SliderSide
  after: SliderSide
  /** `fit`: scale both images to the available box; `original`: natural pixels, scrollable. */
  mode?: 'fit' | 'original'
  /** Height available in fit mode; unset fits the width only. */
  maxHeight?: () => number
}

export type Slider = {
  el: HTMLElement
  setMode(mode: 'fit' | 'original'): void
  setPosition(percent: number): void
  position(): number
  layout(): void
  /** Stops watching the box's size and drops a layout still waiting for its frame. */
  dispose(): void
}

/** Clamps a slider position to 0–100. */
export function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, Number.isFinite(value) ? value : 50))
}

/** The next position for a key press, or null when the key does not move the handle. */
export function keyStep(key: string, shift: boolean, current: number): number | null {
  const step = shift ? 10 : 2
  if (key === 'ArrowLeft') return clampPercent(current - step)
  if (key === 'ArrowRight') return clampPercent(current + step)
  if (key === 'Home') return 0
  if (key === 'End') return 100
  return null
}

export function createSlider(options: SliderOptions): Slider {
  let mode = options.mode ?? 'fit'
  let percent = 50
  const beforeImg = h('img', { class: 'cmp-img', alt: options.before.label, draggable: false })
  const afterImg = h('img', { class: 'cmp-img', alt: options.after.label, draggable: false })
  beforeImg.src = options.before.src
  afterImg.src = options.after.src
  const beforeClip = h('div', { class: 'cmp-clip' }, beforeImg)
  const handle = h('div', { class: 'cmp-handle' }, h('div', { class: 'cmp-knob' }, '‹ ›'))
  const stage = h('div', { class: 'cmp-stage' }, afterImg, beforeClip, handle)
  const badges = h(
    'div',
    { class: 'cmp-badges' },
    h('span', { class: 'cmp-badge before' }, `Before · ${options.before.time}`),
    h('span', { class: 'cmp-badge after' }, `After · ${options.after.time}`)
  )
  const el = h(
    'div',
    {
      class: `cmp ${mode}`,
      tabIndex: 0,
      role: 'slider',
      'aria-label': 'Before and after comparison',
      'aria-valuemin': '0',
      'aria-valuemax': '100'
    },
    h('div', { class: 'cmp-scroll' }, stage),
    badges
  )

  const apply = () => {
    beforeClip.style.width = `${percent}%`
    handle.style.left = `${percent}%`
    el.setAttribute('aria-valuenow', String(Math.round(percent)))
  }

  const layout = () => {
    const w = Math.max(beforeImg.naturalWidth, afterImg.naturalWidth)
    const hgt = Math.max(beforeImg.naturalHeight, afterImg.naturalHeight)
    if (!w || !hgt) return
    let scale = 1
    if (mode === 'fit') {
      const availW = el.clientWidth || w
      const availH = options.maxHeight?.() ?? Infinity
      scale = Math.min(availW / w, availH / hgt, 1)
    }
    // Unchanged sizes are not written again: a write that changes nothing still costs a layout.
    const set = (img: HTMLElement, prop: 'width' | 'height', px: number) => {
      const value = `${Math.round(px)}px`
      if (img.style[prop] !== value) img.style[prop] = value
    }
    set(stage, 'width', w * scale)
    set(stage, 'height', hgt * scale)
    set(beforeImg, 'width', beforeImg.naturalWidth * scale)
    set(afterImg, 'width', afterImg.naturalWidth * scale)
  }

  beforeImg.addEventListener('load', layout)
  afterImg.addEventListener('load', layout)

  // The box's size is watched, but laid out in the next frame, never inside the observer: resizing
  // the stage there changes the box's own height (and can bring a scrollbar that changes its width)
  // while the observer still runs, which the browser reports as a ResizeObserver loop.
  // Only a new width needs a new layout; the height follows from the stage.
  let frame: number | null = null
  let observedWidth = -1
  const observer =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          const width = Math.round(entries.at(-1)?.contentRect.width ?? el.clientWidth)
          if (width === observedWidth) return
          observedWidth = width
          if (frame !== null) return
          frame = requestAnimationFrame(() => {
            frame = null
            layout()
          })
        })
      : null
  observer?.observe(el)

  const fromPointer = (event: PointerEvent) => {
    const rect = stage.getBoundingClientRect()
    if (!rect.width) return
    percent = clampPercent(((event.clientX - rect.left) / rect.width) * 100)
    apply()
  }
  let dragging = false
  stage.addEventListener('pointerdown', (event) => {
    dragging = true
    stage.setPointerCapture(event.pointerId)
    fromPointer(event)
    el.focus({ preventScroll: true })
  })
  stage.addEventListener('pointermove', (event) => {
    if (dragging) fromPointer(event)
  })
  const stop = (event: PointerEvent) => {
    dragging = false
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId)
  }
  stage.addEventListener('pointerup', stop)
  stage.addEventListener('pointercancel', stop)
  el.addEventListener('keydown', (event) => {
    const next = keyStep(event.key, event.shiftKey, percent)
    if (next === null) return
    event.preventDefault()
    percent = next
    apply()
  })

  apply()
  return {
    el,
    setMode(next) {
      mode = next
      el.classList.toggle('fit', next === 'fit')
      el.classList.toggle('original', next === 'original')
      layout()
    },
    setPosition(next) {
      percent = clampPercent(next)
      apply()
    },
    position: () => percent,
    layout,
    dispose() {
      observer?.disconnect()
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      beforeImg.removeEventListener('load', layout)
      afterImg.removeEventListener('load', layout)
    }
  }
}

export const SLIDER_CSS = `
.cmp { position: relative; outline: none; border-radius: var(--orca-radius, 6px); background: var(--orca-muted); overflow: hidden; }
.cmp:focus-visible { box-shadow: 0 0 0 2px var(--orca-ring); }
.cmp-scroll { overflow: auto; max-height: inherit; display: flex; justify-content: center; }
.cmp.fit .cmp-scroll { overflow: hidden; }
.cmp-stage { position: relative; touch-action: none; cursor: ew-resize; user-select: none; flex: none; }
.cmp-img { position: absolute; left: 0; top: 0; max-width: none; display: block; pointer-events: none; }
.cmp-clip { position: absolute; left: 0; top: 0; bottom: 0; overflow: hidden; z-index: 1; border-right: 0; }
.cmp-handle { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--orca-primary); z-index: 2; box-shadow: 0 0 0 1px color-mix(in srgb, var(--orca-background) 60%, transparent); }
.cmp-knob { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); padding: 2px 6px; border-radius: 999px; font: 600 11px/1.4 var(--orca-font-sans); background: var(--orca-primary); color: var(--orca-primary-foreground); white-space: nowrap; }
.cmp-badges { position: absolute; left: 6px; right: 6px; top: 6px; display: flex; justify-content: space-between; pointer-events: none; z-index: 3; }
.cmp-badge { font: 600 10.5px/1.5 var(--orca-font-sans); padding: 1px 6px; border-radius: 4px; background: color-mix(in srgb, var(--orca-popover) 88%, transparent); color: var(--orca-popover-foreground); border: 1px solid var(--orca-border); }
`
