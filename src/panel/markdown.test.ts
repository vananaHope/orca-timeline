import { assert, test } from 'orca/testing'
import { foldedPreview, linkLabel, parseBlocks, parseInline, previewText } from './markdown'

test('markdown: headings, paragraphs, lists, code and quotes become separate blocks', () => {
  const blocks = parseBlocks(
    [
      '## Done',
      'The panel now folds.',
      'It keeps its place.',
      '',
      '- one',
      '  - nested',
      '* two',
      '',
      '1. first',
      '2) second',
      '',
      '```ts',
      'const a = 1',
      '',
      'const b = 2',
      '```',
      '> quoted',
      '---',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |'
    ].join('\n')
  )
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ['heading', 'paragraph', 'list', 'list', 'code', 'quote', 'rule', 'table']
  )
  const [heading, paragraph, bullets, numbers, code, , , table] = blocks
  assert.deepEqual(heading, { kind: 'heading', level: 2, inline: [{ kind: 'text', text: 'Done' }] })
  assert.equal(paragraph?.kind === 'paragraph' && paragraph.lines.length, 2, 'a line break stays a line break')
  assert.deepEqual(bullets?.kind === 'list' && bullets.items.map((i) => [i.depth, i.marker]), [
    [0, '•'],
    [1, '•'],
    [0, '•']
  ])
  assert.deepEqual(numbers?.kind === 'list' && [numbers.ordered, numbers.items.map((i) => i.marker)], [
    true,
    ['1.', '2.']
  ])
  assert.deepEqual(code, { kind: 'code', lang: 'ts', text: 'const a = 1\n\nconst b = 2' })
  assert.equal(table?.kind === 'table' && table.rows.length, 2, 'the separator row is dropped')
})

test('markdown: an unclosed fence runs to the end; a heading or list ends a paragraph', () => {
  assert.deepEqual(
    parseBlocks('text\n```\ncode').map((b) => b.kind),
    ['paragraph', 'code']
  )
  assert.deepEqual(
    parseBlocks('intro\n## Next\n- a').map((b) => b.kind),
    ['paragraph', 'heading', 'list']
  )
  assert.deepEqual(
    parseBlocks('- a\n  1. nested\n1. one\n2. two\n- b').map((b) => b.kind === 'list' && [b.ordered, b.items.length]),
    [
      [false, 2],
      [true, 2],
      [false, 1]
    ],
    'a bulleted and a numbered list side by side stay two lists; a nested one stays inside'
  )
  assert.deepEqual(parseBlocks(''), [])
  assert.deepEqual(parseBlocks('\n\n  \n'), [])
})

test('markdown inline: code, bold, italics and links; snake_case and 2*3*4 stay text', () => {
  assert.deepEqual(parseInline('Run `npm test` **now**, *then* [docs](https://x.dev/a)'), [
    { kind: 'text', text: 'Run ' },
    { kind: 'code', text: 'npm test' },
    { kind: 'text', text: ' ' },
    { kind: 'strong', text: 'now' },
    { kind: 'text', text: ', ' },
    { kind: 'em', text: 'then' },
    { kind: 'text', text: ' ' },
    { kind: 'link', text: 'docs', href: 'https://x.dev/a' }
  ])
  assert.deepEqual(parseInline('snake_case_name and 2*3*4'), [{ kind: 'text', text: 'snake_case_name and 2*3*4' }])
  assert.deepEqual(parseInline('**a `b` c**'), [{ kind: 'strong', text: 'a b c' }])
})

test('markdown inline: a file link shows its label or the file name, not the long path', () => {
  assert.deepEqual(parseInline('see [app.ts](file:///C:/Users/me/repo/src/app.ts#L10)'), [
    { kind: 'text', text: 'see ' },
    { kind: 'link', text: 'app.ts', href: 'file:///C:/Users/me/repo/src/app.ts#L10' }
  ])
  assert.equal(linkLabel('', 'file:///home/me/my%20repo/notes.md'), 'notes.md')
  assert.equal(linkLabel('', 'https://github.com/acme/app/pull/3'), 'github.com/acme/app/pull/3')
  assert.equal(linkLabel('**Bold** label', 'https://x.dev'), 'Bold label')
  assert.deepEqual(parseInline('open file:///tmp/a/b.png now'), [
    { kind: 'text', text: 'open ' },
    { kind: 'link', text: 'b.png', href: 'file:///tmp/a/b.png' },
    { kind: 'text', text: ' now' }
  ])
})

test('markdown: HTML in the text stays text', () => {
  const blocks = parseBlocks('<script>alert(1)</script> <img src=x onerror=alert(1)>')
  assert.deepEqual(blocks, [
    {
      kind: 'paragraph',
      lines: [[{ kind: 'text', text: '<script>alert(1)</script> <img src=x onerror=alert(1)>' }]]
    }
  ])
})

test('preview: the marks are gone, one line per paragraph line or item, blank lines and code dropped', () => {
  assert.equal(
    previewText(
      [
        '### Summary',
        '',
        'Fixed **the scroll** in [scroll.ts](file:///C:/r/src/panel/scroll.ts).',
        '',
        '```ts',
        'restoreAnchor(body)',
        '```',
        '',
        '- kept `data-focus`',
        '  1. nested'
      ].join('\n')
    ),
    ['Summary', 'Fixed the scroll in scroll.ts.', '• kept data-focus', '  1. nested'].join('\n')
  )
  assert.equal(previewText('```\nonly code\n```'), 'only code', 'only code: the code is the preview')
  assert.equal(previewText('plain words'), 'plain words')
  assert.equal(previewText('| a | b |\n|--|--|\n| 1 | 2 |'), 'a · b\n1 · 2')
})

test('markdown: ```code``` on one line is inline code, not the start of a code block', () => {
  assert.deepEqual(
    parseBlocks('Run ```npm test``` first.\nThen ship.').map((b) => b.kind),
    ['paragraph']
  )
  assert.deepEqual(parseBlocks('```npm run check```'), [
    { kind: 'paragraph', lines: [[{ kind: 'code', text: 'npm run check' }]] }
  ])
  assert.deepEqual(
    parseBlocks('```ts\nconst a = 1\n```\nafter').map((b) => b.kind),
    ['code', 'paragraph'],
    'a real fence still opens a block'
  )
  assert.deepEqual(
    parseBlocks('````\n```inner```\n````').map((b) => b.kind === 'code' && b.text),
    ['```inner```'],
    'a longer fence holds inline backticks'
  )
  assert.equal(foldedPreview('```npm test``` passes').text, 'npm test passes')
})

test('preview: a link inside bold or italics keeps the turn openable', () => {
  const bold = foldedPreview('See **the [guide](https://docs.example/guide)** now')
  assert.deepEqual(bold, { text: 'See the guide now', more: true })
  const italic = foldedPreview('*read [notes](file:///C:/r/notes.md)*')
  assert.deepEqual(italic, { text: 'read notes', more: true })
  assert.deepEqual(foldedPreview('**plain bold**'), { text: 'plain bold', more: false })
  assert.deepEqual(parseInline('**[a](https://x.dev)**'), [{ kind: 'strong', text: 'a', linked: true }])
})
