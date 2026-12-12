// The Shot Compare editor: opens a temporary `.shotcompare.json` and compares its two shots full size.
import type { CompareSide } from '../protocol'
import { addStyle, followTheme, h, icon } from '../ui/dom'
import { stamp } from '../ui/format'
import { compareReader, loadImage } from '../ui/images'
import { createSlider, SLIDER_CSS, type Slider } from '../ui/slider'
import { parseCompareText, snapshotName } from './descriptor'

addStyle(`
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { font: 13px/1.45 var(--orca-font-sans, system-ui, sans-serif); color: var(--orca-foreground); background: var(--orca-background); overflow: hidden; }
button { font: inherit; color: inherit; cursor: pointer; }
.icon { flex: none; vertical-align: -2px; }
#root { display: flex; flex-direction: column; height: 100%; }
header { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--orca-border); background: var(--orca-card); color: var(--orca-card-foreground); flex-wrap: wrap; }
.side { min-width: 0; flex: 1; }
.side.after { text-align: right; }
.side b { display: block; font-size: 10.5px; text-transform: uppercase; letter-spacing: .06em; color: var(--orca-muted-foreground); }
.side .t { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side .n { font-size: 11.5px; color: var(--orca-muted-foreground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tools { display: flex; gap: 4px; align-items: center; }
.btn { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 6px; border: 1px solid var(--orca-border); background: var(--orca-secondary); color: var(--orca-secondary-foreground); }
.btn:hover { background: var(--orca-accent); color: var(--orca-accent-foreground); }
.btn.on { background: var(--orca-primary); color: var(--orca-primary-foreground); border-color: transparent; }
main { flex: 1; min-height: 0; padding: 12px; display: flex; flex-direction: column; }
main .cmp { flex: 1; min-height: 0; display: flex; flex-direction: column; }
main .cmp-scroll { flex: 1; min-height: 0; align-items: flex-start; }
.msg { margin: auto; color: var(--orca-muted-foreground); text-align: center; max-width: 420px; }
.msg b { display: block; color: var(--orca-foreground); margin-bottom: 4px; }
footer { padding: 4px 12px 8px; font-size: 11px; color: var(--orca-muted-foreground); }
${SLIDER_CSS}
`)
followTheme()

const root = h('div', { id: 'root' })
document.body.append(root)

/** The two shots, as the worker resolved the file's token. */
let descriptor: { before: CompareSide; after: CompareSide } | null = null
let slider: Slider | null = null
let mode: 'fit' | 'original' = 'fit'
let swapped = false
const images = new Map<string, string>()

function sides(): [CompareSide, CompareSide] {
  const d = descriptor!
  return swapped ? [d.after, d.before] : [d.before, d.after]
}

function message(title: string, text: string) {
  root.replaceChildren(h('main', null, h('div', { class: 'msg', role: 'status' }, h('b', null, title), text)))
}

async function exportSnapshot() {
  if (!descriptor) return
  const [before, after] = sides()
  const [b, a] = await Promise.all([decode(images.get(before.shotId)!), decode(images.get(after.shotId)!)])
  const label = 28
  const width = b.width + a.width
  const height = Math.max(b.height, a.height) + label
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  const css = getComputedStyle(document.documentElement)
  ctx.fillStyle = css.getPropertyValue('--orca-background').trim() || '#111'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(b, 0, label)
  ctx.drawImage(a, b.width, label)
  ctx.fillStyle = css.getPropertyValue('--orca-foreground').trim() || '#eee'
  ctx.font = '600 14px system-ui, sans-serif'
  const now = Date.now()
  ctx.fillText(`Before · ${before.title} · ${stamp(before.at, now)}`, 8, 19)
  ctx.fillText(`After · ${after.title} · ${stamp(after.at, now)}`, b.width + 8, 19)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) return
  await orca.files?.saveAs({
    suggestedName: snapshotName(before, after),
    mimeType: 'image/png',
    data: await blob.arrayBuffer()
  })
}

function decode(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('image failed to decode'))
    img.src = src
  })
}

function draw() {
  if (!descriptor) return
  const [before, after] = sides()
  const now = Date.now()
  const position = slider?.position() ?? 50
  slider = createSlider({
    before: { src: images.get(before.shotId)!, label: before.title, time: stamp(before.at, now) },
    after: { src: images.get(after.shotId)!, label: after.title, time: stamp(after.at, now) },
    mode,
    maxHeight: () => (main.clientHeight || 600) - 28
  })
  slider.setPosition(position)
  const side = (label: string, s: CompareSide, cls: string) =>
    h(
      'div',
      { class: `side ${cls}` },
      h('b', null, `${label} · ${stamp(s.at, now)}`),
      h('div', { class: 't', title: s.fileName }, s.title),
      s.note ? h('div', { class: 'n', title: s.note }, s.note) : null
    )
  const modeBtn = (value: 'fit' | 'original', text: string, glyph: string) =>
    h(
      'button',
      {
        class: `btn ${mode === value ? 'on' : ''}`,
        title: value === 'fit' ? 'Fit to the window' : 'Actual pixels',
        on: {
          click: () => {
            mode = value
            draw()
          }
        }
      },
      icon(glyph),
      text
    )
  const main = h('main', null, slider.el)
  root.replaceChildren(
    h(
      'header',
      null,
      side('Before', before, 'before'),
      h(
        'div',
        { class: 'tools' },
        h(
          'button',
          {
            class: 'btn',
            title: 'Swap left and right',
            on: {
              click: () => {
                swapped = !swapped
                draw()
              }
            }
          },
          icon('swap'),
          'Swap'
        ),
        modeBtn('fit', 'Fit', 'fit'),
        modeBtn('original', '1:1', 'actual'),
        h(
          'button',
          {
            class: 'btn',
            title: 'Save a side-by-side PNG',
            on: { click: () => void exportSnapshot().catch(() => undefined) }
          },
          icon('download'),
          'Export'
        )
      ),
      side('After', after, 'after')
    ),
    main,
    h('footer', null, 'Drag the handle, or focus the image and use ← / → (Shift for bigger steps).')
  )
  requestAnimationFrame(() => {
    slider?.layout()
    slider?.el.focus({ preventScroll: true })
  })
}

let showSeq = 0
async function show(text: string) {
  const seq = ++showSeq
  const parsed = parseCompareText(text)
  if (!parsed) {
    descriptor = null
    message('Not a Session Timeline comparison', 'Open two shots from the Timeline panel with “Open large compare”.')
    return
  }
  message('Loading images…', 'Full-size images come from the plugin worker in small chunks.')
  try {
    // The file names no image: the worker says which two shots its token stands for.
    const resolved = await orca.plugin.request('compare.resolve', { token: parsed.token })
    if (seq !== showSeq) return
    const reader = compareReader(parsed.token)
    const [b, a] = await Promise.all([
      loadImage(resolved.before.shotId, reader),
      loadImage(resolved.after.shotId, reader)
    ])
    if (seq !== showSeq) return
    descriptor = resolved
    images.set(resolved.before.shotId, b)
    images.set(resolved.after.shotId, a)
    draw()
  } catch (error) {
    if (seq !== showSeq) return
    descriptor = null
    message('Could not open this comparison', error instanceof Error ? error.message : String(error))
  }
}

document.addEventListener('keydown', (event) => {
  if (!slider || document.activeElement === slider.el) return
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    slider.el.focus()
    slider.el.dispatchEvent(new KeyboardEvent('keydown', { key: event.key, shiftKey: event.shiftKey }))
    event.preventDefault()
  }
})
window.addEventListener('resize', () => slider?.layout())

const docApi = orca.document
if (!docApi) message('Shot Compare', 'This page runs as a custom editor.')
else {
  docApi.onDidChange((doc) => {
    if (doc.content.kind === 'text') void show(doc.content.text)
  })
}
