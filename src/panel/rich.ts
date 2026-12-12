// Draws a turn's text as structured blocks (headings, paragraphs, lists, code) with DOM nodes only:
// every piece of the text lands in a text node, so nothing in it is read as HTML.
import { isSensitiveUrl } from '../redact'
import { h } from '../ui/dom'
import { parseBlocks, type Block, type Inline } from './markdown'

function inline(parts: readonly Inline[]): Node[] {
  return parts.map((p) => {
    switch (p.kind) {
      case 'text':
        return document.createTextNode(p.text)
      case 'code':
        return h('code', { class: 'md-code' }, p.text)
      case 'strong':
        return h('strong', null, p.text)
      case 'em':
        return h('em', null, p.text)
      case 'link':
        return h('span', { class: 'md-link', title: isSensitiveUrl(p.href) ? null : p.href }, p.text)
    }
  })
}

function lines(rows: readonly Inline[][]): Node[] {
  return rows.flatMap((row, i) => (i ? [h('br'), ...inline(row)] : inline(row)))
}

function block(b: Block): HTMLElement {
  switch (b.kind) {
    case 'heading':
      return h('div', { class: `md-h md-h${Math.min(b.level, 3)}` }, inline(b.inline))
    case 'paragraph':
      return h('p', { class: 'md-p' }, lines(b.lines))
    case 'quote':
      return h('blockquote', { class: 'md-quote' }, lines(b.lines))
    case 'list':
      return h(
        b.ordered ? 'ol' : 'ul',
        { class: 'md-list' },
        b.items.map((item) =>
          h(
            'li',
            { class: `md-li d${item.depth}` },
            h('span', { class: 'md-marker' }, item.marker),
            h('span', { class: 'md-item' }, lines(item.lines))
          )
        )
      )
    case 'code':
      return h('pre', { class: 'md-pre' }, h('code', null, b.text))
    case 'table':
      return h(
        'div',
        { class: 'md-table' },
        b.rows.map((row) =>
          h(
            'div',
            { class: 'md-tr' },
            row.map((cell) => h('span', { class: 'md-td' }, inline(cell)))
          )
        )
      )
    case 'rule':
      return h('hr', { class: 'md-hr' })
  }
}

/** `text` drawn as blocks inside a `.md` box. */
export function richText(text: string): HTMLElement {
  return h('div', { class: 'md' }, parseBlocks(text).map(block))
}
