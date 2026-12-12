import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { ANSWER_BUDGET_BYTES, fitItem, jsonBytes, pageBackward, pageForward } from './budget.ts'
import {
  buildDescriptor,
  COMPARE_DIR,
  ensureCompareDir,
  gitExcludeFile,
  newCompareToken,
  ownedFiles,
  removeCompareFiles,
  writeCompareFile
} from './compare.ts'
import { parseCompareText, snapshotName } from './compare-editor/descriptor.ts'
import type { Shot } from './protocol.ts'
import {
  approveShots,
  CHUNK_BYTES,
  collectDetectedShots,
  collectFolderShots,
  conventionDirs,
  folderImages,
  inferFromFileName,
  MAX_SIDECAR_BYTES,
  mergeShots,
  probeApprover,
  readImageChunk,
  readShotMeta,
  readSidecar,
  ShotRegistry
} from './shots.ts'
import { png, sandbox, write } from './test-fixtures.ts'
import { fetchImageBlob } from './ui/images.ts'

/** A symbolic link (a junction for folders on Windows, which needs no special rights), or false when the system refuses. */
function link(target: string, path: string, kind: 'file' | 'dir'): boolean {
  try {
    symlinkSync(target, path, kind === 'dir' ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file')
    return true
  } catch {
    return false
  }
}

test('file names: time and title from the convention, else the words', () => {
  const named = inferFromFileName('2026-12-12-1155-dashboard-dark.png')
  assert.equal(named.title, 'dashboard dark')
  assert.equal(named.at, new Date(2026, 11, 12, 11, 55, 0).getTime())
  const mac = inferFromFileName('Screenshot 2026-12-12 at 09.05.30.png')
  assert.equal(mac.at, new Date(2026, 11, 12, 9, 5, 30).getTime())
  assert.deepEqual(inferFromFileName('login_form-error.webp'), { at: null, title: 'login form error' })
})

test('metadata: sibling .json first, then .txt, then the file name', () => {
  const box = sandbox()
  try {
    const dir = join(box.root, 'shots')
    const a = write(join(dir, '2026-12-12-1155-a.png'), png())
    write(join(dir, '2026-12-12-1155-a.json'), JSON.stringify({ title: 'From JSON', note: 'n', url: 'https://x.dev' }))
    write(join(dir, '2026-12-12-1155-a.txt'), 'From TXT\nignored')
    const b = write(join(dir, 'b.png'), png())
    write(join(dir, 'b.txt'), '﻿Dark header\nline one\nline two')
    const c = write(join(dir, '2026-12-12-1200-empty-state.jpg'), png())
    const bad = write(join(dir, 'd.png'), png())
    write(join(dir, 'd.json'), '{ not json')
    assert.deepEqual(readShotMeta(a), {
      title: 'From JSON',
      note: 'n',
      url: 'https://x.dev',
      at: new Date(2026, 11, 12, 11, 55).getTime()
    })
    assert.deepEqual(readShotMeta(b), { title: 'Dark header', note: 'line one\nline two', url: null, at: null })
    assert.equal(readShotMeta(c).title, 'empty state')
    assert.equal(readShotMeta(bad).title, 'd', 'broken .json falls back')
  } finally {
    box.dispose()
  }
})

test('metadata: notes larger than 64 KiB are ignored, and long titles and notes are cut', () => {
  const box = sandbox()
  try {
    const dir = join(box.root, 'shots')
    const big = write(join(dir, 'big.png'), png())
    write(join(dir, 'big.json'), JSON.stringify({ title: 'T', note: 'n'.repeat(MAX_SIDECAR_BYTES) }))
    write(join(dir, 'big.txt'), `Fallback title\n${'m'.repeat(MAX_SIDECAR_BYTES)}`)
    assert.deepEqual(readShotMeta(big), { title: 'big', note: '', url: null, at: null }, 'both notes are too large')
    const long = write(join(dir, 'long.png'), png())
    write(join(dir, 'long.json'), JSON.stringify({ title: 't'.repeat(1000), note: 'n'.repeat(20_000) }))
    const meta = readShotMeta(long)
    assert.equal(meta.title.length, 300)
    assert.equal(meta.note.length, 4000)
  } finally {
    box.dispose()
  }
})

test('convention folder: <root>/<project or workspace> and direct subfolders only', () => {
  const box = sandbox()
  try {
    const root = join(box.root, 'screenshots')
    write(join(root, 'app', 'top.png'), png())
    write(join(root, 'app', 'feature-x', 'sub.webp'), png())
    write(join(root, 'app', 'feature-x', 'deeper', 'too-deep.png'), png())
    write(join(root, 'app', 'notes.md'), 'x')
    write(join(root, 'other', 'nope.png'), png())
    const dirs = conventionDirs(root, ['app', 'App-Branch', null, '../escape'])
    assert.deepEqual(dirs, [join(root, 'app')])
    const shots = collectFolderShots(dirs, new ShotRegistry())
    assert.deepEqual(shots.map((s) => s.fileName).sort(), ['sub.webp', 'top.png'])
    assert.ok(shots.every((s) => s.source === 'folder' && s.mime.startsWith('image/')))
  } finally {
    box.dispose()
  }
})

test('detection: only existing images, never static assets; relative and file URIs resolved', () => {
  const box = sandbox()
  try {
    const ws = join(box.root, 'ws')
    write(join(ws, 'shots', 'after.png'), png())
    write(join(ws, 'public', 'logo.png'), png())
    write(join(ws, 'src', 'assets', 'icon.png'), png())
    write(join(ws, 'node_modules', 'x', 'y.png'), png())
    const abs = write(join(box.root, 'tmp', 'outside.png'), png())
    const uri = `file:///${abs.replace(/\\/g, '/').replace(/^\//, '')}`
    const found = collectDetectedShots(
      [
        { path: 'shots/after.png', at: 1, source: 'transcript' },
        { path: 'public/logo.png', at: 1, source: 'transcript' },
        { path: join(ws, 'src', 'assets', 'icon.png'), at: 1, source: 'hook' },
        { path: 'node_modules/x/y.png', at: 1, source: 'hook' },
        { path: 'shots/missing.png', at: 1, source: 'hook' },
        { path: uri, at: 2, source: 'hook' },
        { path: abs, at: 3, source: 'hook' }
      ],
      ws,
      box.env.home,
      new ShotRegistry()
    )
    assert.deepEqual(
      found.map((s) => [s.fileName, s.source]),
      [
        ['after.png', 'transcript'],
        ['outside.png', 'hook']
      ]
    )
  } finally {
    box.dispose()
  }
})

const shotOf = (path: string, at: number, source: Shot['source']): Shot => ({
  id: `id${at}`,
  fileName: path,
  path,
  title: source,
  note: '',
  url: null,
  at,
  mime: 'image/png',
  size: 1,
  source
})

test('merge: one shot per file, folder metadata wins, newest first', () => {
  const merged = mergeShots([
    [shotOf('/a.png', 1, 'folder')],
    [shotOf('/a.png', 9, 'hook'), shotOf('/b.png', 5, 'hook')]
  ])
  assert.deepEqual(
    merged.map((s) => [s.path, s.source]),
    [
      ['/b.png', 'hook'],
      ['/a.png', 'folder']
    ]
  )
})

test('merge: paths differing only in case are one file on Windows and two on Linux', () => {
  const lists = [[shotOf('/S/a.png', 1, 'folder')], [shotOf('/s/A.png', 2, 'hook')]]
  assert.equal(mergeShots(lists, 'win32').length, 1)
  assert.equal(mergeShots(lists, 'linux').length, 2)
})

test('chunks: a large PNG arrives in pieces far below the 1 MiB answer limit and reassembles exactly', async () => {
  const box = sandbox()
  try {
    const bytes = png(1_500_000)
    const file = write(join(box.root, 'big.png'), bytes)
    const registry = new ShotRegistry()
    const id = registry.approve(file)!.id
    assert.match(id, /^[A-Za-z0-9_-]{24}$/)
    assert.ok(!Buffer.from(id, 'base64url').toString('utf8').includes('big.png'), 'the id does not encode the path')
    assert.equal(registry.approve(file)?.id, id, 'the same file keeps its id')
    const sizes: number[] = []
    const blob = await fetchImageBlob(id, async (shotId, offset) => {
      const chunk = readImageChunk(registry, shotId, offset)
      sizes.push(JSON.stringify(chunk).length)
      return chunk
    })
    assert.equal(sizes.length, Math.ceil(bytes.length / CHUNK_BYTES))
    assert.ok(Math.max(...sizes) < 400 * 1024, 'each answer stays under 400 KiB of JSON')
    assert.equal(blob.type, 'image/png')
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes)
  } finally {
    box.dispose()
  }
})

test('chunks: only ids the worker gave out are read; never a path, a non-image or a bad offset', () => {
  const box = sandbox()
  try {
    const registry = new ShotRegistry()
    const text = write(join(box.root, 'secret.txt'), 'nope')
    const img = write(join(box.root, 'a.png'), png())
    assert.equal(registry.approve(text), null, 'only images are approved')
    // The old scheme: base64url of the path. It names no approved shot now.
    const pathId = Buffer.from(img, 'utf8').toString('base64url').slice(0, 64)
    assert.throws(() => readImageChunk(registry, pathId, 0), /unknown shot/)
    assert.throws(() => readImageChunk(registry, '../../etc', 0), /bad shot id/)
    const id = registry.approve(img)!.id
    assert.throws(() => readImageChunk(registry, id, -1), /bad offset/)
    assert.throws(() => readImageChunk(registry, id, 10_000), /past the end/)
  } finally {
    box.dispose()
  }
})

test('chunks: a file swapped after approval (replaced, or turned into a link) is refused', () => {
  const box = sandbox()
  try {
    const registry = new ShotRegistry()
    const img = write(join(box.root, 'shot.png'), png())
    const secret = write(join(box.root, 'private', 'secret.png'), png(4096))
    const id = registry.approve(img)!.id
    assert.equal(readImageChunk(registry, id, 0).done, true)
    // Replaced by another file under the same name: another inode.
    renameSync(img, join(box.root, 'moved.png'))
    write(img, png(2048))
    assert.throws(() => readImageChunk(registry, id, 0), /changed or not found/)
    // Replaced by a link to a file the person never picked.
    renameSync(img, join(box.root, 'moved-again.png'))
    if (link(secret, img, 'file')) {
      assert.throws(() => readImageChunk(registry, id, 0), /changed or not found/)
      assert.equal(registry.approve(img), null, 'a link is never approved')
    }
  } finally {
    box.dispose()
  }
})

test('folder and detection: links and junctions are skipped', () => {
  const box = sandbox()
  try {
    const root = join(box.root, 'screenshots')
    const outside = join(box.root, 'outside')
    write(join(outside, 'private.png'), png())
    write(join(root, 'app', 'real.png'), png())
    const linkedDir = link(outside, join(root, 'app', 'linked'), 'dir')
    const linkedFile = link(join(outside, 'private.png'), join(root, 'app', 'linked-file.png'), 'file')
    const linkedProject = link(outside, join(root, 'other'), 'dir')
    const registry = new ShotRegistry()
    const dirs = conventionDirs(root, ['app', 'other'])
    assert.deepEqual(
      dirs,
      [join(root, 'app')],
      linkedProject ? 'a linked project folder is skipped' : 'no link support'
    )
    assert.deepEqual(
      collectFolderShots(dirs, registry).map((s) => s.fileName),
      ['real.png'],
      `links skipped (dir: ${linkedDir}, file: ${linkedFile})`
    )
    if (linkedDir) {
      const viaJunction = collectDetectedShots(
        [{ path: join(root, 'app', 'linked', 'private.png'), at: 1, source: 'hook' }],
        null,
        box.env.home,
        registry
      )
      assert.deepEqual(viaJunction, [], 'a path through a junction or link is not approved')
    }
  } finally {
    box.dispose()
  }
})

test('registry: ids of the listing just answered are never dropped, however many it holds', () => {
  const box = sandbox()
  try {
    const registry = new ShotRegistry(process.platform, 3)
    const files = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => write(join(box.root, `${prefix}-${i}.png`), png()))
    const first = registry.beginBatch()
    const old = files('old', 3).map((f) => registry.approve(f, 'ws', first)!.id)
    registry.endBatch(first)
    const second = registry.beginBatch()
    const fresh = files('new', 5).map((f) => registry.approve(f, 'ws', second)!.id)
    assert.ok(
      fresh.every((id) => registry.has(id)),
      'nothing of the listing being built is dropped'
    )
    registry.endBatch(second)
    assert.ok(
      fresh.every((id) => registry.has(id)),
      'the listing just answered keeps every id, above the limit'
    )
    assert.ok(
      old.every((id) => !registry.has(id)),
      'older listings go first'
    )
    const third = registry.beginBatch()
    registry.approve(write(join(box.root, 'last.png'), png()), 'ws', third)
    registry.endBatch(third)
    assert.equal(registry.size, 3, 'back to the limit once a later listing ends')
  } finally {
    box.dispose()
  }
})

test('registry: listings that end in reverse order, or overlap, keep every id they answered', () => {
  const box = sandbox()
  try {
    const registry = new ShotRegistry(process.platform, 2)
    let n = 0
    const file = () => write(join(box.root, `img-${n++}.png`), png())
    // Two listings run at once; the later one ends first.
    const early = registry.beginBatch()
    const late = registry.beginBatch()
    const shared = file()
    const earlyIds = [shared, file(), file()].map((f) => registry.approve(f, 'ws', early)!.id)
    registry.approve(shared, 'ws', late)
    for (const f of [file(), file()]) registry.approve(f, 'ws', late)
    registry.endBatch(late)
    // More listings come and go while `early` is still being built.
    for (let i = 0; i < 3; i += 1) {
      const other = registry.beginBatch()
      registry.approve(file(), 'ws', other)
      registry.endBatch(other)
    }
    assert.ok(
      earlyIds.every((id) => registry.has(id)),
      'a listing still being built loses nothing, ids it shares with an ended one included'
    )
    registry.approve(file(), 'ws', early)
    registry.endBatch(early)
    assert.ok(
      earlyIds.every((id) => registry.has(id)),
      'the listing that ended last keeps every id, though it began first'
    )

    // Reverse order with nothing between: both answers stay until a later listing ends.
    const first = registry.beginBatch()
    const second = registry.beginBatch()
    const firstIds = [file(), file(), file()].map((f) => registry.approve(f, 'ws', first)!.id)
    const secondIds = [file(), file(), file()].map((f) => registry.approve(f, 'ws', second)!.id)
    registry.endBatch(second)
    registry.endBatch(first)
    assert.ok(
      [...firstIds, ...secondIds].every((id) => registry.has(id)),
      'both answers keep their ids, whichever ended first'
    )
    const next = registry.beginBatch()
    registry.approve(file(), 'ws', next)
    registry.endBatch(next)
    assert.equal(registry.size, 2, 'a later answer replaces them')
  } finally {
    box.dispose()
  }
})

test('folder scan: entries are read one at a time, the walk stops at its limit, and depth is bounded', () => {
  const box = sandbox()
  try {
    const dir = join(box.root, 'shots')
    for (let i = 0; i < 40; i += 1) write(join(dir, `top-${String(i).padStart(2, '0')}.png`), png())
    for (let i = 0; i < 40; i += 1) write(join(dir, 'sub', `inner-${i}.png`), png())
    write(join(dir, 'sub', 'deeper', 'too-deep.png'), png())
    write(join(dir, '.hidden', 'hidden.png'), png())
    const all = folderImages([dir])
    assert.equal(all.length, 80, 'the folder and its direct subfolders')
    assert.ok(!all.some((f) => f.endsWith('too-deep.png') || f.endsWith('hidden.png')))
    const capped = folderImages([dir], process.platform, { maxEntries: 25 })
    assert.ok(capped.length <= 25 && capped.length > 0, `stops at the limit (${capped.length})`)
    assert.equal(folderImages([join(box.root, 'missing'), dir], process.platform).length, 80)
    // A large folder is walked without spreading its entries into one call.
    const big = join(box.root, 'big')
    mkdirSync(big)
    for (let i = 0; i < 3000; i += 1) writeFileSync(join(big, `b-${i}.png`), '')
    assert.equal(folderImages([big], process.platform, { depth: 0 }).length, 3000)
    assert.equal(folderImages([big], process.platform, { depth: 0, maxEntries: 100 }).length, 100)
  } finally {
    box.dispose()
  }
})

test('metadata: a note swapped between its check and its opening is not read', () => {
  const box = sandbox()
  try {
    const dir = join(box.root, 'shots')
    const note = write(join(dir, 'a.txt'), 'Checked title\nchecked note')
    const swap = write(join(dir, 'swap.txt'), 'Swapped title\nsecret note')
    assert.equal(readSidecar(note), 'Checked title\nchecked note')
    const text = readSidecar(note, { beforeOpen: () => renameSync(swap, note) })
    assert.equal(text, null, 'the opened file is not the one first checked')
  } finally {
    box.dispose()
  }
})

test('registry: a screenshot written again at the same path gets a new id; the old id reads nothing', () => {
  const box = sandbox()
  try {
    const registry = new ShotRegistry()
    const file = write(join(box.root, 'shots', 'same-name.png'), png(2048))
    const first = registry.approve(file, 'ws')!.id
    assert.equal(registry.approve(file, 'ws')!.id, first, 'unchanged: the same id')
    // The agent saves a new screenshot over the old one: same path, same inode, new content.
    writeFileSync(file, png(4096))
    const later = new Date(Date.now() + 60_000)
    utimesSync(file, later, later)
    const second = registry.approve(file, 'ws')!.id
    assert.notEqual(second, first, 'new content, new id: no cache keeps showing the old image')
    assert.throws(() => readImageChunk(registry, first, 0), /unknown shot|changed/)
    const chunk = readImageChunk(registry, second, 0)
    assert.equal(chunk.size, 4096)
    // Written again with the same size: the time still tells.
    writeFileSync(file, png(4096))
    const latest = new Date(Date.now() + 120_000)
    utimesSync(file, latest, latest)
    // Chunks never mix two versions of one image.
    assert.throws(() => readImageChunk(registry, second, 0), /changed/)
    assert.notEqual(registry.approve(file, 'ws')!.id, second)
  } finally {
    box.dispose()
  }
})

test('registry: a comparison pins its two ids; ids are tied to the workspace they were listed for', () => {
  const box = sandbox()
  try {
    const registry = new ShotRegistry(process.platform, 1)
    const a = registry.approve(write(join(box.root, 'a.png'), png()), 'ws-a')!.id
    registry.pin(a)
    registry.approve(write(join(box.root, 'b.png'), png()), 'ws-b')
    registry.approve(write(join(box.root, 'c.png'), png()), 'ws-b')
    assert.equal(registry.has(a), true, 'pinned')
    assert.equal(registry.allowedIn(a, ['ws-a']), true)
    assert.equal(registry.allowedIn(a, ['ws-b']), false)
    registry.unpin(a)
    registry.approve(write(join(box.root, 'd.png'), png()), 'ws-b')
    assert.equal(registry.has(a), false)
  } finally {
    box.dispose()
  }
})

test('metadata: a note is read through one descriptor, at most 64 KiB, never through a link', () => {
  const box = sandbox()
  try {
    const dir = join(box.root, 'shots')
    const exact = write(join(dir, 'exact.png'), png())
    const body = JSON.stringify({ title: 'Exact', note: '' })
    write(join(dir, 'exact.json'), body + ' '.repeat(MAX_SIDECAR_BYTES - body.length))
    assert.equal(readShotMeta(exact).title, 'Exact', 'exactly 64 KiB is read')
    const over = write(join(dir, 'over.png'), png())
    write(join(dir, 'over.json'), body + ' '.repeat(MAX_SIDECAR_BYTES - body.length + 1))
    assert.equal(readShotMeta(over).title, 'over', 'one byte more is ignored')
    const linked = write(join(dir, 'linked.png'), png())
    const outsideDir = join(box.root, 'outside-note')
    write(join(outsideDir, 'x'), 'x')
    if (link(outsideDir, join(dir, 'linked.json'), 'dir')) {
      assert.equal(readShotMeta(linked).title, 'linked', 'a linked note is not read')
    }
    const secret = write(join(box.root, 'secret.txt'), 'Secret title\nsecret note')
    const viaLink = write(join(dir, 'via.png'), png())
    if (link(secret, join(dir, 'via.txt'), 'file')) {
      assert.deepEqual(readShotMeta(viaLink).note, '', 'a note that is a link to another file is not read')
    }
  } finally {
    box.dispose()
  }
})

test('budget: one item larger than the whole answer is cut down to fit, never sent whole', () => {
  const huge = {
    id: 't0',
    text: 'x'.repeat(2 * 1024 * 1024),
    tools: Array.from({ length: 50_000 }, (_, i) => `tool-${i}`)
  }
  const fitted = fitItem(huge, ANSWER_BUDGET_BYTES)
  assert.ok(jsonBytes(fitted) <= ANSWER_BUDGET_BYTES)
  assert.equal(fitted.id, 't0')
  const { page } = pageBackward([huge, { id: 't1', text: 'ok', tools: [] }], null, ANSWER_BUDGET_BYTES)
  assert.ok(jsonBytes(page) <= ANSWER_BUDGET_BYTES)
  const forward = pageForward([huge], 0, ANSWER_BUDGET_BYTES)
  assert.equal(forward.page.length, 1)
  assert.ok(jsonBytes(forward.page) <= ANSWER_BUDGET_BYTES)
  assert.equal(forward.next, null)
  const small = { id: 's', text: 'short' }
  assert.equal(fitItem(small, 1024), small, 'items that fit are sent as they are')
})

test('budget: pages stay under the byte budget, move on every call and cover every item once', () => {
  const items = Array.from({ length: 2500 }, (_, i) => ({ id: `t${i}`, text: `한글 ${'x'.repeat(600)} ${i}` }))
  assert.ok(jsonBytes(items) > 1024 * 1024, 'the whole list is over 1 MiB')
  const seen: string[] = []
  let before: number | null = null
  for (;;) {
    const { page, start }: { page: typeof items; start: number } = pageBackward(items, before, 384 * 1024)
    assert.ok(jsonBytes(page) <= 384 * 1024)
    assert.ok(page.length > 0)
    seen.unshift(...page.map((t) => t.id))
    if (start === 0) break
    before = start
  }
  assert.deepEqual(
    seen,
    items.map((t) => t.id)
  )
  const forward: string[] = []
  let cursor: number | null = 0
  while (cursor !== null) {
    const { page, next }: { page: typeof items; next: number | null } = pageForward(items, cursor, ANSWER_BUDGET_BYTES)
    assert.ok(jsonBytes(page) <= ANSWER_BUDGET_BYTES)
    forward.push(...page.map((t) => t.id))
    cursor = next
  }
  assert.equal(forward.length, items.length)
  assert.equal(pageBackward([], null, 10).page.length, 0)
})

const shotA: Shot = {
  id: 'AAAAAAAAAAAAAAAAAAAAAAAA',
  fileName: 'before.png',
  path: '/s/before.png',
  title: 'Before dark',
  note: 'old header',
  url: null,
  at: 1000,
  mime: 'image/png',
  size: 10,
  source: 'folder'
}
const shotB: Shot = {
  ...shotA,
  id: 'BBBBBBBBBBBBBBBBBBBBBBBB',
  fileName: 'after.png',
  path: '/s/after.png',
  title: 'After dark',
  at: 2000
}

/** A repository folder with the `HEAD` file Git keeps. */
function repo(path: string): string {
  write(join(path, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  return path
}

test('compare files: written new in a self-ignoring folder, registered in info/exclude, cleaned up by ownership', () => {
  const box = sandbox()
  try {
    const ws = repo(join(box.root, 'repo'))
    const token = newCompareToken()
    const owned = writeCompareFile(ws, buildDescriptor(token), Date.parse('2026-12-12T03:00:00Z'))
    const file = owned.path
    assert.ok(file.endsWith('.shotcompare.json'))
    assert.equal(join(file, '..'), join(ws, COMPARE_DIR))
    assert.equal(
      readFileSync(join(ws, COMPARE_DIR, '.gitignore'), 'utf8')
        .trim()
        .split('\n')
        .pop(),
      '*'
    )
    assert.match(readFileSync(join(ws, '.git', 'info', 'exclude'), 'utf8'), /^\/\.session-timeline\/$/m)
    const second = writeCompareFile(ws, buildDescriptor(token), Date.parse('2026-12-12T03:00:00Z'))
    assert.notEqual(second.path, file, 'same second, another name')
    assert.equal(
      readFileSync(join(ws, '.git', 'info', 'exclude'), 'utf8')
        .split('\n')
        .filter((l) => l === '/.session-timeline/').length,
      1,
      'registered once'
    )
    const text = readFileSync(file, 'utf8')
    assert.deepEqual(JSON.parse(text), { kind: 'session-timeline.compare', version: 3, token }, 'only the token')
    for (const leak of [shotA.id, shotA.path, shotA.fileName, shotA.note, shotA.title]) {
      assert.ok(!text.includes(leak), `${leak} is not in the file`)
    }
    assert.equal(parseCompareText(text)?.token, token)
    assert.equal(snapshotName(shotA, shotB), 'compare-before-dark-vs-after-dark.png')

    // A file the person put there by hand, even with a compare-like name, is not this worker's.
    const handMade = write(join(ws, COMPARE_DIR, 'compare-20261212T030000-abcdef.shotcompare.json'), '{}')
    const unrelated = write(join(ws, 'notes.shotcompare.json'), '{}')
    const stored = ownedFiles(JSON.parse(JSON.stringify([owned, { path: handMade }, 'junk'])))
    assert.deepEqual(stored, [owned], 'only well-formed owned entries are kept')
    assert.deepEqual(removeCompareFiles([owned, { path: unrelated, ino: '1' }, { path: handMade, ino: '1' }]), [owned])
    assert.equal(existsSync(file), false)
    assert.equal(existsSync(unrelated), true, 'files outside the compare folder are never deleted')
    assert.equal(existsSync(handMade), true, 'files this worker did not create are never deleted')
    // Replaced after it was written: another inode under the same name is left alone.
    renameSync(second.path, join(ws, 'kept.json'))
    write(second.path, '{}')
    assert.deepEqual(removeCompareFiles([second]), [])
    assert.equal(existsSync(second.path), true)
  } finally {
    box.dispose()
  }
})

test('compare files: never written through a linked compare folder or a linked info/exclude', () => {
  const box = sandbox()
  try {
    const outside = join(box.root, 'outside')
    mkdirSync(outside, { recursive: true })
    const ws = repo(join(box.root, 'ws'))
    if (link(outside, join(ws, COMPARE_DIR), 'dir')) {
      assert.throws(() => writeCompareFile(ws, buildDescriptor(newCompareToken()), 0), /not a plain folder/)
      assert.equal(existsSync(join(outside, '.gitignore')), false, 'nothing written through the link')
    }
    const ws2 = repo(join(box.root, 'ws2'))
    const target = write(join(outside, 'exclude-target'), 'keep\n')
    mkdirSync(join(ws2, '.git', 'info'), { recursive: true })
    if (link(target, join(ws2, '.git', 'info', 'exclude'), 'file')) {
      ensureCompareDir(ws2)
      assert.equal(readFileSync(target, 'utf8'), 'keep\n', 'a linked info/exclude is left alone')
    }
    const ws3 = repo(join(box.root, 'ws3'))
    const infoTarget = join(outside, 'info')
    mkdirSync(infoTarget, { recursive: true })
    if (link(infoTarget, join(ws3, '.git', 'info'), 'dir')) {
      ensureCompareDir(ws3)
      assert.equal(existsSync(join(infoTarget, 'exclude')), false, 'a linked info folder is left alone')
    }
  } finally {
    box.dispose()
  }
})

test('compare files: a worktree uses the main repository info/exclude only when its Git folder points back', () => {
  const box = sandbox()
  try {
    const main = repo(join(box.root, 'main'))
    const wt = join(box.root, 'wt')
    const gitDir = join(main, '.git', 'worktrees', 'wt')
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, 'commondir'), '../..\n')
    writeFileSync(join(gitDir, 'gitdir'), `${join(wt, '.git')}\n`)
    mkdirSync(wt, { recursive: true })
    writeFileSync(join(wt, '.git'), `gitdir: ${gitDir}\n`)
    assert.equal(gitExcludeFile(wt), join(main, '.git', 'info', 'exclude'))
    assert.equal(gitExcludeFile(join(box.root, 'plain')), null)

    // A `.git` file pointing at a Git folder that belongs to another worktree.
    const impostor = join(box.root, 'impostor')
    mkdirSync(impostor, { recursive: true })
    writeFileSync(join(impostor, '.git'), `gitdir: ${gitDir}\n`)
    assert.equal(gitExcludeFile(impostor), null, 'the Git folder names another worktree')

    // A commondir pointing somewhere that does not hold the worktree's Git folder.
    const elsewhere = repo(join(box.root, 'elsewhere'))
    writeFileSync(join(gitDir, 'commondir'), `${join(elsewhere, '.git')}\n`)
    assert.equal(gitExcludeFile(wt), null, 'the common folder must hold worktrees/<name>')
  } finally {
    box.dispose()
  }
})

test('compare files: a link or junction anywhere on the worktree Git path (worktrees folder, common folder parents) is refused', () => {
  const box = sandbox()
  try {
    /** A worktree `wt` of the repository at `repoRoot`, reached through `repoPath` (the same folder or a link to it). */
    const worktree = (name: string, repoPath: string) => {
      const wt = join(box.root, name)
      const gitDir = join(repoPath, '.git', 'worktrees', name)
      mkdirSync(gitDir, { recursive: true })
      writeFileSync(join(gitDir, 'commondir'), '../..\n')
      writeFileSync(join(gitDir, 'gitdir'), `${join(wt, '.git')}\n`)
      mkdirSync(wt, { recursive: true })
      writeFileSync(join(wt, '.git'), `gitdir: ${gitDir}\n`)
      return wt
    }
    // The `worktrees` folder is a junction to a folder outside the repository.
    const main = repo(join(box.root, 'main'))
    const outsideWorktrees = join(box.root, 'outside-worktrees')
    mkdirSync(outsideWorktrees, { recursive: true })
    if (link(outsideWorktrees, join(main, '.git', 'worktrees'), 'dir')) {
      const wt = worktree('wt1', main)
      assert.equal(gitExcludeFile(wt), null, 'the worktrees folder is a link')
    }
    // The repository is reached through a linked parent folder: the common folder's parents are checked too.
    const realRoot = join(box.root, 'real-root')
    repo(join(realRoot, 'repo'))
    if (link(realRoot, join(box.root, 'linked-root'), 'dir')) {
      const wt = worktree('wt2', join(box.root, 'linked-root', 'repo'))
      assert.equal(gitExcludeFile(wt), null, 'a parent of the common folder is a link')
    }
    // Without links the same layout is accepted.
    const plain = repo(join(box.root, 'plain-repo'))
    assert.equal(gitExcludeFile(worktree('wt3', plain)), join(plain, '.git', 'info', 'exclude'))
  } finally {
    box.dispose()
  }
})

test('compare editor: only token files of the current schema; anything else in the file is ignored', () => {
  assert.equal(parseCompareText('nope'), null)
  assert.equal(parseCompareText('{"kind":"other"}'), null)
  assert.equal(
    parseCompareText(
      '{"kind":"session-timeline.compare","version":1,"before":{"shotId":"QzovVXNlcnMvbWUvc2VjcmV0LnBuZw"},"after":{"shotId":"a"}}'
    ),
    null,
    'an old file naming images by path is refused'
  )
  assert.equal(parseCompareText('{"kind":"session-timeline.compare","version":3,"token":"short"}'), null)
  const parsed = parseCompareText(
    JSON.stringify({
      kind: 'session-timeline.compare',
      version: 3,
      token: 'A'.repeat(32),
      before: { title: 'b', shotId: 'ignored', path: '/secret.png' }
    })
  )
  assert.deepEqual(parsed, { kind: 'session-timeline.compare', version: 3, token: 'A'.repeat(32) })
})

test('approval: shots collected to be filtered get no id; only the ones kept are approved, for one workspace', () => {
  const box = sandbox()
  try {
    const dir = join(box.root, 'shots', 'app')
    write(join(dir, 'kept.png'), png())
    write(join(dir, 'dropped.png'), png())
    const registry = new ShotRegistry()
    const collected = collectFolderShots([dir], probeApprover())
    assert.equal(collected.length, 2)
    assert.equal(registry.size, 0, 'collecting approves nothing')
    assert.ok(collected.every((s) => s.id.startsWith('unapproved:') && !registry.has(s.id)))
    const kept = approveShots(
      collected.filter((s) => s.fileName === 'kept.png'),
      registry.scope('bot-home')
    )
    assert.equal(registry.size, 1, 'only the kept shot has an id')
    assert.ok(registry.allowedIn(kept[0]!.id, ['bot-home']))
    assert.ok(!registry.allowedIn(kept[0]!.id, ['another-workspace']))
  } finally {
    box.dispose()
  }
})

test('approval: a shot swapped or written again after it was first checked is never approved, nor read', () => {
  const box = sandbox()
  try {
    const dir = join(box.root, 'shots', 'worker')
    const swapped = write(join(dir, 'swapped.png'), png())
    const rewritten = write(join(dir, 'rewritten.png'), png())
    const same = write(join(dir, 'same.png'), png())
    const registry = new ShotRegistry()
    const collected = collectFolderShots([dir], probeApprover())
    assert.equal(collected.length, 3)
    // Between the check and the approval: one file replaced by another at the same name (new
    // inode), one written again in place (same inode, new size and time).
    renameSync(swapped, join(dir, 'gone.bin'))
    write(swapped, png(4))
    writeFileSync(rewritten, Buffer.concat([readFileSync(rewritten), Buffer.alloc(16)]))
    utimesSync(rewritten, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000))
    const approved = approveShots(collected, registry.scope('bot-home'))
    assert.deepEqual(
      approved.map((s) => s.fileName),
      ['same.png'],
      'only the file still as first checked'
    )
    assert.equal(registry.size, 1)
    // A shot with no first check of its own (not from `probeApprover`) is never approved here.
    assert.deepEqual(approveShots([{ ...approved[0]!, id: 'made-up' }], registry.scope('bot-home')), [])
    // Read as approved; written again after approval, its read fails.
    assert.ok(readImageChunk(registry, approved[0]!.id, 0).data.length > 0)
    writeFileSync(same, Buffer.concat([readFileSync(same), Buffer.alloc(16)]))
    assert.throws(() => readImageChunk(registry, approved[0]!.id, 0), /changed or not found/)
  } finally {
    box.dispose()
  }
})
