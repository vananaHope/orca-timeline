// A tiny DOM builder for the panel and the compare editor (no framework, no network).

type Child = Node | string | number | null | undefined | false | readonly Child[]
type Props = Record<string, unknown> & {
  class?: string
  style?: string
  on?: Partial<Record<keyof HTMLElementEventMap, (event: never) => void>>
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...children: Child[]) {
  const el = document.createElement(tag)
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'on') {
        for (const [event, handler] of Object.entries(value as Record<string, EventListener>))
          el.addEventListener(event, handler)
      } else if (key === 'class') el.className = String(value)
      else if (key === 'style') el.setAttribute('style', String(value))
      else if (key in el && typeof value !== 'string') (el as unknown as Record<string, unknown>)[key] = value
      else el.setAttribute(key, value === true ? '' : String(value))
    }
  }
  append(el, children)
  return el
}

export function append(parent: Node, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    if (Array.isArray(child)) append(parent, child)
    else parent.appendChild(typeof child === 'object' ? (child as Node) : document.createTextNode(String(child)))
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** Lucide-style stroke icons, drawn inline. */
const ICONS: Record<string, string> = {
  target:
    'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 6a6 6 0 1 0 0 12a6 6 0 1 0 0-12M12 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4',
  refresh: 'M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M3 21v-5h5',
  pr: 'M6 3a3 3 0 1 0 0 6a3 3 0 1 0 0-6M6 9v12M18 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6M18 15V8a2 2 0 0 0-2-2h-5M13 3l-2 3l2 3',
  issue: 'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  image: 'M3 3h18v18H3zM8.5 7a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M21 15l-5-5L5 21',
  compare: 'M12 3v18M3 5h6v14H3zM15 5h6v14h-6z',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  swap: 'M7 4L3 8l4 4M3 8h14M17 20l4-4l-4-4M21 16H7',
  download: 'M12 3v12M7 10l5 5l5-5M5 21h14',
  minus: 'M5 12h14',
  plus: 'M12 5v14M5 12h14',
  chevron: 'M6 9l6 6l6-6',
  flag: 'M4 22V4M4 4h13l-2 4l2 4H4',
  next: 'M5 12h14M13 6l6 6l-6 6',
  status: 'M3 12h4l3-8l4 16l3-8h4',
  fit: 'M3 9V3h6M21 9V3h-6M3 15v6h6M21 15v6h-6',
  actual: 'M4 4h16v16H4zM9 9h6v6H9z',
  terminal: 'M4 17l6-6l-6-6M12 19h8',
  close: 'M18 6L6 18M6 6l12 12',
  back: 'M19 12H5M12 19l-7-7l7-7',
  settings:
    'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3a1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5a1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8a1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1a1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5a1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  file: 'M14 3H6v18h12V7zM14 3v4h4M9 13h6M9 17h6',
  commit: 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6M3 12h6M15 12h6',
  question: 'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01',
  alert: 'M12 3l10 18H2zM12 10v4M12 18h.01',
  open: 'M14 3h7v7M21 3l-9 9M19 14v7H3V5h7',
  steps: 'M9 6h11M9 12h11M9 18h11M4 6l1 1l2-2M4 12l1 1l2-2M4 18h2'
}

export function icon(name: keyof typeof ICONS | string, size = 14): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.classList.add('icon')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', ICONS[name] ?? ICONS.image!)
  svg.appendChild(path)
  return svg
}

/** Follows Orca's theme: the `--orca-*` variables update themselves; the `light`/`dark` class drives the rest. */
export function followTheme(): void {
  orca.on('theme', ({ colorScheme }) => {
    document.documentElement.classList.toggle('light', colorScheme === 'light')
    document.documentElement.classList.toggle('dark', colorScheme === 'dark')
  })
}

export function addStyle(css: string): void {
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
}

/**
 * Puts text on the clipboard: the Clipboard API when the frame may use it, else a hidden text area
 * and `copy`. Call it from a click or key press. Resolves false when neither works.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // blocked in this frame: fall back below
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;top:-1000px;left:-1000px;opacity:0'
  const active = document.activeElement as HTMLElement | null
  document.body.append(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  area.remove()
  active?.focus?.({ preventScroll: true })
  return ok
}

/** Opens an http(s) link through Orca after a press; Orca asks the person for new hosts. */
export async function openExternal(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return
  try {
    await orca.shell?.openExternal(url)
  } catch {
    // cancelled or unavailable: nothing to do
  }
}
