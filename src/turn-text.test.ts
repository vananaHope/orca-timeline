// End to end: a raw transcript's message keeps its shape through the parser to what the panel draws.
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { keepLines } from './extract.ts'
import { parseClaudeFile } from './parsers/claude.ts'
import { foldedPreview, parseBlocks } from './panel/markdown.ts'
import { iso, jsonl, sandbox, write } from './test-fixtures.ts'

/** Just enough of a DOM for `richText`: elements, text nodes and their text. */
class FakeNode {
  readonly children: FakeNode[] = []
  readonly attrs: Record<string, string> = {}
  className = ''
  constructor(
    readonly tagName: string,
    readonly data = ''
  ) {}
  appendChild(child: FakeNode) {
    this.children.push(child)
    return child
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value
  }
  addEventListener() {}
  get textContent(): string {
    return this.tagName === '#text' ? this.data : this.children.map((c) => c.textContent).join('')
  }
  get innerHTML(): string {
    throw new Error('richText must not read or write HTML')
  }
  all(match: (n: FakeNode) => boolean): FakeNode[] {
    return [...(match(this) ? [this] : []), ...this.children.flatMap((c) => c.all(match))]
  }
}

const fakeDocument = {
  createElement: (tag: string) => new FakeNode(tag.toUpperCase()),
  createTextNode: (text: string) => new FakeNode('#text', text)
}

const ANSWER = [
  '## Dark mode done',
  '',
  'The theme tokens moved into one file.',
  'Every panel reads them now.',
  '',
  '- `tokens.ts`: the colours',
  '- `panel.ts`: reads them',
  '',
  '```ts',
  'export const dark = {',
  "  background: '#111'",
  '}',
  '```',
  '',
  'Ask me before I ship it?'
].join('\n')

const CODE_ONLY = ['```bash', 'npm test', 'npm run check', '```'].join('\n')

function transcript(cwd: string, sessionId: string): unknown[] {
  const base = { cwd, sessionId, isSidechain: false, userType: 'external' }
  const assistant = (minutes: number, text: string) => ({
    ...base,
    type: 'assistant',
    timestamp: iso(minutes),
    message: { role: 'assistant', content: [{ type: 'text', text }] }
  })
  return [
    {
      ...base,
      type: 'user',
      timestamp: iso(0),
      message: { role: 'user', content: 'Make the panel dark.\r\n\r\n\r\nKeep the tokens in one file.   ' }
    },
    assistant(1, ANSWER),
    { ...base, type: 'user', timestamp: iso(2), message: { role: 'user', content: 'Show me the commands.' } },
    assistant(3, CODE_ONLY)
  ]
}

test('turn text end to end: headings, paragraphs, lists and code blocks survive the parser and are drawn', async () => {
  const box = sandbox()
  const g = globalThis as { document?: unknown }
  const saved = g.document
  g.document = fakeDocument
  try {
    const file = write(join(box.root, 'transcript.jsonl'), jsonl(transcript('/w/app', 's1')))
    const parsed = parseClaudeFile(file)
    const [prompt, answer, , codeOnly] = parsed.turns
    assert.equal(parsed.turns.length, 4)

    // The parser keeps the shape: line breaks and fences stay; blank runs fold, line ends are trimmed.
    assert.equal(prompt!.text, 'Make the panel dark.\n\nKeep the tokens in one file.')
    assert.equal(answer!.text, ANSWER)
    assert.equal(answer!.state, 'asked')
    assert.equal(codeOnly!.text, CODE_ONLY)

    assert.deepEqual(
      parseBlocks(answer!.text).map((b) => b.kind),
      ['heading', 'paragraph', 'list', 'code', 'paragraph']
    )
    const code = parseBlocks(codeOnly!.text)
    assert.deepEqual(code, [{ kind: 'code', lang: 'bash', text: 'npm test\nnpm run check' }])

    // Folded: a plain preview without the code, marked as having more to open.
    const folded = foldedPreview(answer!.text)
    assert.equal(
      folded.text,
      [
        'Dark mode done',
        'The theme tokens moved into one file.',
        'Every panel reads them now.',
        '• tokens.ts: the colours',
        '• panel.ts: reads them',
        'Ask me before I ship it?'
      ].join('\n')
    )
    assert.equal(folded.more, true, 'the code block left out of the preview keeps the turn openable')
    assert.deepEqual(foldedPreview(codeOnly!.text), { text: 'npm test\nnpm run check', more: true })

    // Opened: the blocks drawn as elements, the code in a <pre>, every word in a text node.
    const { richText } = await import('./panel/rich.ts')
    const drawn = richText(answer!.text) as unknown as FakeNode
    const tags = (tag: string) => drawn.all((n) => n.tagName === tag)
    assert.equal(tags('DIV').filter((n) => n.className.includes('md-h2')).length, 1)
    assert.equal(tags('P').length, 2)
    assert.equal(tags('BR').length, 1, 'the two lines of the first paragraph stay two lines')
    assert.equal(tags('LI').length, 2)
    assert.equal(tags('PRE').length, 1)
    assert.equal(tags('PRE')[0]!.textContent, "export const dark = {\n  background: '#111'\n}")
    const codeDrawn = richText(codeOnly!.text) as unknown as FakeNode
    assert.equal(
      codeDrawn.all((n) => n.tagName === 'PRE')[0]?.textContent,
      'npm test\nnpm run check',
      'a code-only turn is not an empty block'
    )
  } finally {
    g.document = saved
    box.dispose()
  }
})

test('turn text: the length cap still holds with line breaks kept', () => {
  const long = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')
  const kept = keepLines(long)
  assert.equal(kept.length, 600)
  assert.ok(kept.endsWith('…'))
  assert.ok(kept.startsWith('line 0\nline 1\n'), 'cut, not flattened')
  assert.equal(keepLines('  indented code\n\n\n\nnext  \n'), '  indented code\n\nnext')
})

test('turn text: a plain one-paragraph turn has nothing more than its preview', () => {
  assert.deepEqual(foldedPreview('All checks pass.'), { text: 'All checks pass.', more: false })
  assert.equal(foldedPreview('one\n\ntwo').more, true, 'paragraphs run together in the preview')
  assert.equal(foldedPreview('see [docs](https://x.dev/a)').more, true, 'a link shows only its label')
  assert.equal(foldedPreview('**bold** words').more, false, 'only marks dropped: nothing left out')
})
