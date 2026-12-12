// The small Markdown subset agents write, read into plain data: headings, paragraphs, lists, code,
// quotes and tables, with code spans, bold, italics and links inside. A turn's folded preview is
// its plain text without the marks; an opened turn draws these blocks. Pure: unit-tested in Node.

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  /** `linked`: the bold or italic text held a link, whose address the text no longer shows. */
  | { kind: 'strong'; text: string; linked?: true }
  | { kind: 'em'; text: string; linked?: true }
  | { kind: 'link'; text: string; href: string }

export type ListItem = { depth: number; marker: string; lines: Inline[][] }

export type Block =
  | { kind: 'heading'; level: number; inline: Inline[] }
  | { kind: 'paragraph'; lines: Inline[][] }
  | { kind: 'quote'; lines: Inline[][] }
  | { kind: 'list'; ordered: boolean; items: ListItem[] }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'table'; rows: Inline[][][] }
  | { kind: 'rule' }

/**
 * A fence opens a code block: three or more backticks (or tildes) at the start of a line. A line
 * that closes its own backticks again (```npm test```) is inline code, not a fence: a backtick
 * fence's info string never holds a backtick.
 */
const FENCE = /^\s{0,3}(`{3,}(?!.*`)|~{3,})\s*([\w+#.-]*)/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const ITEM = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const TABLE = /^\s*\|.*\|\s*$/
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

/** The blocks of `text`, in order. */
export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) {
      i++
      continue
    }
    const fence = FENCE.exec(line)
    if (fence) {
      const close = fence[1]!
      const code: string[] = []
      i++
      while (i < lines.length && !lines[i]!.trim().startsWith(close)) code.push(lines[i++]!)
      i++
      blocks.push({ kind: 'code', lang: fence[2] ?? '', text: code.join('\n') })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1]!.length, inline: parseInline(heading[2]!) })
      i++
      continue
    }
    if (RULE.test(line)) {
      blocks.push({ kind: 'rule' })
      i++
      continue
    }
    if (TABLE.test(line)) {
      const rows: Inline[][][] = []
      while (i < lines.length && TABLE.test(lines[i]!)) {
        const row = lines[i++]!
        if (TABLE_RULE.test(row)) continue
        rows.push(
          row
            .trim()
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((cell) => parseInline(cell.trim()))
        )
      }
      blocks.push({ kind: 'table', rows })
      continue
    }
    if (ITEM.test(line)) {
      const first = ITEM.exec(line)!
      const ordered = /\d/.test(first[2]!)
      const base = first[1]!.length
      const items: ListItem[] = []
      while (i < lines.length && lines[i]!.trim()) {
        const item = ITEM.exec(lines[i]!)
        // A numbered list right after a bulleted one (or the other way round) at the same depth starts its own.
        if (item && item[1]!.length <= base && /\d/.test(item[2]!) !== ordered) break
        if (item) {
          const depth = Math.min(3, Math.max(0, Math.floor((item[1]!.length - base) / 2)))
          const marker = /\d/.test(item[2]!) ? item[2]!.replace(')', '.') : '•'
          items.push({ depth, marker, lines: [parseInline(item[3]!)] })
        } else if (/^\s/.test(lines[i]!) || !startsBlock(lines[i]!)) {
          items.at(-1)!.lines.push(parseInline(lines[i]!.trim()))
        } else break
        i++
      }
      blocks.push({ kind: 'list', ordered, items })
      continue
    }
    if (QUOTE.test(line)) {
      const quoted: Inline[][] = []
      while (i < lines.length && QUOTE.test(lines[i]!)) quoted.push(parseInline(QUOTE.exec(lines[i++]!)![1]!))
      blocks.push({ kind: 'quote', lines: quoted })
      continue
    }
    const paragraph: Inline[][] = []
    while (i < lines.length && lines[i]!.trim() && (!paragraph.length || !startsBlock(lines[i]!)))
      paragraph.push(parseInline(lines[i++]!.trim()))
    blocks.push({ kind: 'paragraph', lines: paragraph })
  }
  return blocks
}

function startsBlock(line: string): boolean {
  return (
    FENCE.test(line) || HEADING.test(line) || RULE.test(line) || ITEM.test(line) || QUOTE.test(line) || TABLE.test(line)
  )
}

const INLINE =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|<((?:https?|file):\/\/[^>\s]+)>|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(?<![\w/])(file:\/\/\/?[^\s)\]>"'`]+)/g

/** The code spans, bold, italics and links of one line; the rest is text. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  const push = (part: Inline) => {
    const last = out.at(-1)
    if (part.kind === 'text' && last?.kind === 'text') last.text += part.text
    else if (part.text || part.kind !== 'text') out.push(part)
  }
  let at = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) push({ kind: 'text', text: text.slice(at, m.index) })
    at = m.index + m[0].length
    if (m[1]) push({ kind: 'code', text: m[2]!.trim() || m[2]! })
    else if (m[4] !== undefined) push({ kind: 'link', text: linkLabel(m[3]!, m[4]), href: m[4] })
    else if (m[5]) push({ kind: 'link', text: linkLabel('', m[5]), href: m[5] })
    else if (m[6] !== undefined || m[7] !== undefined) push(emphasis('strong', m[6] ?? m[7]!))
    else if (m[8] !== undefined) push(emphasis('em', m[8]))
    else if (m[9]) push({ kind: 'link', text: linkLabel('', m[9]), href: m[9] })
  }
  if (at < text.length) push({ kind: 'text', text: text.slice(at) })
  return out
}

/** Bold or italic text without its inner marks, flagged when a link inside lost its address. */
function emphasis(kind: 'strong' | 'em', inner: string): Inline {
  const parts = parseInline(inner)
  const linked = parts.some((p) => p.kind === 'link' || ((p.kind === 'strong' || p.kind === 'em') && p.linked))
  return linked ? { kind, text: plainInline(parts), linked: true } : { kind, text: plainInline(parts) }
}

/** The marks inside bold or italics dropped: `**a `b`**` reads `a b`. */
function plainOf(text: string): string {
  return plainInline(parseInline(text))
}

/** What a link shows: its label, else a file's name, else the address without its scheme. */
export function linkLabel(label: string, href: string): string {
  const shown = plainOf(label.trim())
  if (shown) return shown
  if (/^file:/i.test(href)) {
    const path = safeDecode(href.replace(/^file:\/*/i, '/')).replace(/[#?].*$/, '')
    return path.split(/[\\/]/).filter(Boolean).pop() ?? path
  }
  return href.replace(/^[a-z]+:\/\//i, '')
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

export function plainInline(parts: readonly Inline[]): string {
  return parts.map((p) => p.text).join('')
}

/** A turn's folded preview, and whether opening the turn shows more than the preview can. */
export type FoldedPreview = { text: string; more: boolean }

/**
 * A turn's folded preview: its text without Markdown marks, one line per paragraph line, heading
 * or list item, blank lines and code dropped (code stays only when there is nothing else).
 * `more` is set when the preview leaves something out or flattens it (a code block, paragraphs run
 * together, a quote, table or rule, a link's address), so the turn stays openable even when the
 * shortened preview fits on screen.
 */
export function foldedPreview(text: string): FoldedPreview {
  const blocks = parseBlocks(text)
  const lines: string[] = []
  let linked = false
  const plain = (parts: readonly Inline[]) => {
    if (parts.some((p) => p.kind === 'link' || ((p.kind === 'strong' || p.kind === 'em') && p.linked))) linked = true
    return plainInline(parts)
  }
  for (const block of blocks) {
    switch (block.kind) {
      case 'heading':
        lines.push(plain(block.inline))
        break
      case 'paragraph':
      case 'quote':
        for (const line of block.lines) lines.push(plain(line))
        break
      case 'list':
        for (const item of block.items) {
          const [first = [], ...rest] = item.lines
          lines.push(`${'  '.repeat(item.depth)}${item.marker} ${plain(first)}`)
          for (const line of rest) lines.push(`${'  '.repeat(item.depth)}  ${plain(line)}`)
        }
        break
      case 'table':
        for (const row of block.rows) lines.push(row.map(plain).join(' · '))
        break
      case 'code':
      case 'rule':
        break
    }
  }
  const more =
    linked ||
    blocks.length > 1 ||
    blocks.some((b) => b.kind === 'code' || b.kind === 'quote' || b.kind === 'table' || b.kind === 'rule')
  const shown = lines.map((l) => l.replace(/[ \t]+$/, '')).filter((l) => l.trim())
  if (shown.length) return { text: shown.join('\n'), more }
  const code = blocks.flatMap((b) => (b.kind === 'code' ? b.text.split('\n') : [])).filter((l) => l.trim())
  return { text: code.length ? code.join('\n') : text.trim(), more }
}

/** The folded preview's text alone. */
export function previewText(text: string): string {
  return foldedPreview(text).text
}
