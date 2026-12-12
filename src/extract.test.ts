import { assert, test } from 'orca/testing'
import { findImagePaths, findReferences, findUrls, linkLabel, mergeReferences } from './extract.ts'
import { belongsToWorkspace, claudeProjectDirName, isBotPath, isStaticAsset, normalizePath } from './paths.ts'

test('urls: trailing punctuation dropped, labels shortened', () => {
  assert.deepEqual(findUrls('See https://example.com/a?b=1, and (https://x.dev/y).'), [
    'https://example.com/a?b=1',
    'https://x.dev/y'
  ])
  assert.equal(linkLabel('https://github.com/acme/app/pull/12'), 'acme/app PR #12')
  assert.equal(linkLabel('https://github.com/acme/app/issues/3'), 'acme/app issue #3')
})

test('references: GitHub URLs, PR/issue context, bare #123 as issue, no colours or anchors', () => {
  const refs = findReferences(
    'Opened PR #45 for issue #44 (https://github.com/acme/app/pull/45). See #7. Colour #fff, anchor page#12, a-#3'
  )
  assert.deepEqual(
    mergeReferences(refs).map((r) => [r.kind, r.number, r.url ?? null]),
    [
      ['pr', 45, 'https://github.com/acme/app/pull/45'],
      ['issue', 44, null],
      ['issue', 7, null]
    ]
  )
  assert.deepEqual(
    findReferences('이슈 #5 와 풀 리퀘스트 #6').map((r) => [r.kind, r.number]),
    [
      ['issue', 5],
      ['pr', 6]
    ]
  )
})

test('image paths: Windows, escaped JSON, file URIs, POSIX, relative; web URLs ignored', () => {
  const text = [
    'saved C:\\Users\\John Doe\\screenshots\\app\\a.png',
    '{"path":"D:\\\\shots\\\\b.jpeg"}',
    'file:///C:/Users/me/c%20d.webp',
    'and /tmp/shots/e.png or ~/screenshots/f.jpg',
    'relative shots/g.png',
    'web https://example.com/h.png'
  ].join('\n')
  assert.deepEqual(findImagePaths(text), [
    'file:///C:/Users/me/c%20d.webp',
    'C:\\Users\\John Doe\\screenshots\\app\\a.png',
    'D:\\shots\\b.jpeg',
    '/tmp/shots/e.png',
    '~/screenshots/f.jpg',
    'shots/g.png'
  ])
})

test('paths: normalize, bot isolation, Claude folder names, static assets', () => {
  assert.equal(normalizePath('file:///C:/Users/Me/App/', 'win32'), 'c:/users/me/app')
  assert.equal(normalizePath('C:\\Users\\Me\\App\\', 'win32'), 'c:/users/me/app')
  assert.equal(isBotPath('C:\\Users\\me\\.orca\\bots\\ceo\\sub'), true)
  assert.equal(isBotPath('C:\\Users\\me\\orca\\bots'), false)
  assert.equal(belongsToWorkspace('C:\\Users\\me\\.orca\\bots\\ceo', 'C:\\Users\\me', 'win32'), false)
  assert.equal(belongsToWorkspace('C:\\w\\app', 'c:/w/app', 'win32'), true)
  assert.equal(claudeProjectDirName('C:\\Users\\me\\.orca\\bots\\bot'), 'C--Users-me--orca-bots-bot')
  assert.equal(isStaticAsset('C:\\w\\app\\public\\logo.png', 'C:\\w\\app', 'win32'), true)
  assert.equal(isStaticAsset('C:\\w\\app\\src\\icons\\x.png', 'C:\\w\\app', 'win32'), true)
  assert.equal(isStaticAsset('C:\\w\\app\\node_modules\\pkg\\x.png', null, 'win32'), true)
  assert.equal(isStaticAsset('C:\\w\\app\\shots\\x.png', 'C:\\w\\app', 'win32'), false)
  assert.equal(isStaticAsset('C:\\Users\\me\\screenshots\\app\\x.png', 'C:\\w\\app', 'win32'), false)
})
