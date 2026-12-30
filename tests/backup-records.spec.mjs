import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { expect, test } from './app-test.mjs'
import { emptyTasks } from '../src/tasks/model.ts'

// Synthetic v1 archives. In this format histories may be inline, in shared
// payloads or absent. All ZIP entries have valid checksums even in bad cases.
function fixture() {
  const library = 'original'
  const bookId = '10dca421-3f82-4bce-b940-68b389e70a01'
  const editionId = 'f0da944c-4447-4f33-9d09-d28667ad0559'
  const otherId = '077aeab3-b620-4095-bc3c-ad3a4dc90f0a'
  const owner = { library, bookId }
  const content = text => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
  const chapter = { ...owner, editionId, id: '21400efa-37b7-4421-9ff5-83c24294abbd', content: content('Opening'), revision: 1 }
  const edition = { ...owner, id: editionId, name: 'Draft', notes: [], source: 'blank', revision: 1, createdAt: 1,
    chapters: [{ id: chapter.id, title: 'Opening' }] }
  const book = { library, id: bookId, format: 'draft', title: 'Harbor', importedAt: 1 }
  const removed = { ...owner, id: 'bin', title: 'Removed', deletedAt: 2, books: [], files: [], editions: [], chapters: [] }
  const trash = [
    { ...removed, kind: 'book', title: book.title, books: [book], editions: [edition], chapters: [chapter] },
    { ...removed, id: 'old-ed', title: 'Older draft', kind: 'edition', editions: [{ ...edition, id: otherId }], chapters: [{ ...chapter, editionId: otherId }] },
    { ...removed, id: 'old-ch', title: 'Afterword', kind: 'chapter', chapters: [{ ...chapter, id: '397b61fd-5eba-4698-9f02-7581f24c5906', content: content('Closing') }], position: { editionId, index: 4 } },
    { ...removed, id: 'note', kind: 'idea', bookId: '', ideas: [{ id: 'free', text: 'Unlinked idea', createdAt: 1 }] },
  ]
  const revision = { ...owner, editionId, chapterId: chapter.id, chapterTitle: 'One', words: 1, createdAt: 1, source: 'ai', action: 'rework' }
  const revisions = [{ ...revision, id: 'legacy', contentHash: '6e2a42faab554000', content: content('Before') }]
  const resources = new Map()
  const revisionBlobs = []
  // Golden values from v0.15.2. Both payloads are the same length.
  for (const [label, hash] of [['first', '82ac9571778cf180'], ['later', 'c2dad1a1dce3f518']]) {
    const raw = Buffer.from(JSON.stringify(content(label.repeat(100))))
    const data = gzipSync(raw)
    const path = 'revision-blobs/' + hash
    resources.set(path, data)
    revisionBlobs.push({ hash, path, encoding: 'gzip', rawBytes: raw.length, storedBytes: data.length, createdAt: 1 })
    revisions.push({ ...revision, id: label, contentHash: hash, blobHash: hash, rawBytes: raw.length, storedBytes: data.length })
  }
  return { data: { format: 'new-world-backup', version: 1, app: '0.15.2', createdAt: 3,
    books: [], files: [], editions: [], chapters: [], trash, revisions, revisionBlobs }, resources }
}

async function archive({ data, resources }) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  await writer.add('new-world-backup.json', new TextReader(JSON.stringify(data)))
  for (const [path, bytes] of resources) await writer.add(path, new Uint8ArrayReader(bytes))
  return { name: 'records.zip', mimeType: 'application/zip', buffer: Buffer.from(await writer.close()) }
}

const panel = page => page.locator('.settings-panel[data-category="backup"]')
async function choose(page, action, file) {
  const waiting = page.waitForEvent('filechooser')
  await panel(page).getByRole('button', { name: action, exact: true }).click()
  await (await waiting).setFiles(file)
}

async function libraryRow(page, store, id) {
  return page.evaluate(async ({ store, id }) => {
    const request = r => new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    const db = await request(indexedDB.open('new-world-library'))
    try { return await request(db.transaction(store).objectStore(store).get(id)) }
    finally { db.close() }
  }, { store, id })
}

async function addTrash(page, deleted) {
  await page.evaluate(async entry => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('new-world-library')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      const tx = db.transaction('trash', 'readwrite')
      tx.objectStore('trash').add(entry)
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    } finally { db.close() }
  }, deleted)
}

test.beforeEach(async ({ page }) => {
  await page.goto('/#/settings/backup')
  await expect(panel(page).getByRole('button', { name: '立即备份' })).toBeVisible()
})

for (const [label, breakRecord] of [
  ['被删作品丢失目录', m => { m.trash[0].editions = [] }],
  ['被删版本丢失章节', m => { m.trash[1].chapters = [] }],
  ['被删作品章节归属不符', m => { m.trash[0].chapters[0].bookId = 'unrelated' }],
  ['回收作品封面没有数据', (m, resources) => {
    const path = 'trash/bin/covers/original/' + m.trash[0].bookId
    m.trash[0].books[0].cover = { path, type: 'image/png' }
    resources.set(path, Buffer.alloc(0))
  }],
  ['被删作品的版本缺少转换说明', m => { delete m.trash[0].editions[0].notes }],
  ['回收版本修订号无效', m => { m.trash[1].editions[0].revision = 0.5 }],
  ['被删章节缺少修订号', m => { delete m.trash[2].chapters[0].revision }],
  ['被删章节的批注损坏', m => { m.trash[2].chapters[0].readingAnnotations = { revision: 1, items: [null] } }],
  ['删章位置无效', m => { m.trash[2].position.index = -1 }],
  ['删章指向其他版本', m => { m.trash[2].position.editionId = m.trash[1].editions[0].id }],
  ['回收站缺少灵感正文', m => { m.trash[3].ideas = [] }],
  ['行内历史正文与摘要不一致', m => { m.revisions[0].content.content[0].content[0].text = 'Another draft' }],
  ['历史内容缺少预览字数', m => { delete m.revisions[1].words }],
  ['历史标题无法恢复', m => { m.revisions[1].chapterTitle = '  ' }],
  ['灵感历史正文与摘要不一致', m => {
    m.ideaRevisions = [{ id: 'old', ideaId: 'free', text: 'Changed', contentHash: '1111111111111111', createdAt: 2 }]
  }],
  ['历史指向另一有效块', m => { m.revisions[1].blobHash = m.revisionBlobs[1].hash }],
  ['等长有效历史块的正文互换', (m, resources) => {
    const [a, b] = m.revisionBlobs
    const first = resources.get(a.path)
    expect(first.length).toBe(resources.get(b.path).length)
    resources.set(a.path, resources.get(b.path))
    resources.set(b.path, first)
  }],
  ['历史块路径交叉', m => {
    const [a, b] = m.revisionBlobs
    const first = a.path
    a.path = b.path
    b.path = first
  }],
  ['历史原文长度不符', m => { m.revisions[1].rawBytes++ }],
  ['历史声明了无效的存储长度', m => { m.revisions[1].storedBytes = -1 }],
]) {
  test('体检和替换前拒绝损坏记录 · ' + label, async ({ page }) => {
    const sentinel = { ...fixture().data.trash[0], id: 'keep', title: 'Local copy' }
    await addTrash(page, sentinel)
    const sample = fixture()
    breakRecord(sample.data, sample.resources)
    const file = await archive(sample)
    for (const action of ['备份体检…', '从备份恢复…']) {
      await choose(page, action, file)
      const error = panel(page).getByRole('alert')
      await expect(error.or(page.getByRole('dialog'))).toContainText('已损坏')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(await libraryRow(page, 'trash', sentinel.id)).toEqual(sentinel)
      expect(await libraryRow(page, 'revisions', 'first')).toBeUndefined()
    }
  })
}

test('旧备份保留分别删除的父书、版本、章节、无归属灵感与内联历史', async ({ page }) => {
  const sample = fixture()
  const { revisions } = sample.data
  delete revisions[2].rawBytes
  delete revisions[2].storedBytes
  const file = await archive(sample)
  await choose(page, '备份体检…', file)
  const dialog = page.getByRole('dialog', { name: '备份体检与交接单' })
  await dialog.getByRole('button', { name: '在临时空库试恢复' }).click()
  await expect(dialog.getByRole('status')).toContainText('已回读全部记录并删除临时库')
  await dialog.getByRole('button', { name: '关闭' }).click()
  await choose(page, '从备份恢复…', file)
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 0 部作品。')).toBeVisible()
  await page.goto('/#/trash')
  const bin = page.getByRole('list', { name: '回收站内容' })
  for (const title of ['Harbor', 'Afterword']) {
    const row = bin.getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) })
    await row.getByRole('button', { name: '恢复' }).click()
    await expect(row).toHaveCount(0)
  }
  await page.goto('/#/original')
  await page.getByRole('link', { name: '查看 Harbor', exact: true }).click()
  const editor = page.getByRole('textbox', { name: '章节正文' })
  await expect(editor).toHaveText('Opening')
  await page.getByRole('button', { name: 'Afterword', exact: true }).click()
  await expect(editor).toHaveText('Closing')
})

test('相同内容以不同压缩偏好去重，恢复沿用实际保留的块长度', async ({ page }) => {
  const sample = fixture()
  const { revisions, revisionBlobs } = sample.data
  const block = revisionBlobs[0]
  // A prior writer reused the gzip block while CompressionStream was
  // unavailable for a later edit. Its estimate was the uncompressed size.
  revisions.push({ ...revisions[1], id: 'deduplicated', storedBytes: block.rawBytes })
  await choose(page, '从备份恢复…', await archive(sample))
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 0 部作品。')).toBeVisible()
  const revision = await libraryRow(page, 'revisions', 'deduplicated')
  expect(revision).toEqual({ ...revisions.at(-1), storedBytes: block.storedBytes })
})

test('书库内损坏的回收站目录不会产生成功的备份或下载', async ({ page }) => {
  const [deleted] = fixture().data.trash
  deleted.editions = []
  await addTrash(page, deleted)
  const downloads = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  await panel(page).getByRole('button', { name: '立即备份' }).click()
  await expect(panel(page).getByRole('alert')).toContainText('已损坏')
  expect(downloads).toEqual([])
  expect(await libraryRow(page, 'trash', deleted.id)).toEqual(deleted)
  expect(await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))).toBeNull()
  // A valid incoming file must not bypass the broken outgoing protection.
  await choose(page, '从备份恢复…', await archive(fixture()))
  const dialog = page.getByRole('dialog', { name: '从备份恢复' })
  await dialog.getByRole('button', { name: '替换当前书库' }).click()
  await expect(dialog.getByRole('alert')).toContainText('未替换当前书库')
  expect(await libraryRow(page, 'trash', deleted.id)).toEqual(deleted)
  expect(await libraryRow(page, 'revisions', 'first')).toBeUndefined()
})

test('按原始 JSON 核对历史，保留章节空白和 UTF-8 字节', async ({ page }) => {
  const sample = fixture()
  const { revisions, revisionBlobs } = sample.data
  // Project imports can carry valid JSON with formatting whitespace. Serializing
  // JSON.parse(payload) again would generate a different historical fingerprint.
  const data = Buffer.from(' { "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "A  B　原文" }] }] }\n')
  const hash = '2cee950a38520fe3'
  const path = 'revision-blobs/' + hash
  sample.resources.set(path, data)
  revisionBlobs.push({ hash, path, encoding: 'json', rawBytes: data.length, storedBytes: data.length, createdAt: 2 })
  revisions.push({ ...revisions[1], id: 'spaces', contentHash: hash, blobHash: hash, rawBytes: data.length, storedBytes: data.length })
  await choose(page, '从备份恢复…', await archive(sample))
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 0 部作品。')).toBeVisible()
  expect(await libraryRow(page, 'revisions', 'spaces')).toEqual(revisions.at(-1))
  const blob = await libraryRow(page, 'revisionBlobs', hash)
  expect(Buffer.from(Object.values(blob.data))).toEqual(data)
})

function manuscript(inTrash) {
  const sample = fixture()
  const { data } = sample
  const [work] = data.trash
  data.trash = inTrash ? [work] : []
  if (!inTrash) {
    for (const name of ['books', 'editions', 'chapters']) data[name] = work[name]
  }
  return { sample, work }
}

test('体检和恢复拦截无法打开、无法继续保存或会漏掉内容的在写章节', async ({ page }) => {
  for (const breakRecord of [
    m => { delete m.editions[0].notes },
    m => { m.editions[0].notes = [null] },
    m => { delete m.chapters[0].revision },
    m => { m.chapters[0].content.content.push({ type: 'image', attrs: { src: 'unavailable' } }) },
    m => { m.chapters[0].content.content[0].content[0].content = [{ type: 'text', text: 'Lost' }] },
  ]) {
    const { sample } = manuscript(false)
    breakRecord(sample.data)
    const file = await archive(sample)
    for (const action of ['备份体检…', '从备份恢复…']) {
      await choose(page, action, file)
      await expect(panel(page).getByRole('alert').or(page.getByRole('dialog'))).toContainText('已损坏')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
  }
})

function oldCanvas() {
  const { sample, work } = manuscript(false)
  const board = {
    library: work.library, bookId: work.bookId, revision: 'version', view: { x: 0, y: 0, zoom: 1 },
    scene: {
      tags: [],
      nodes: [{ kind: 'text', id: 'memo', x: 0, y: 0, width: 400, height: 80, text: 'Keep this note.' }],
      edges: [{ id: 'old', from: { nodeId: 'memo', side: 'left' }, to: { nodeId: 'gone', side: 'right' },
        name: 'An unfinished agreement', direction: 'forward', stroke: 'solid', color: '#123456' }],
    },
  }
  Object.assign(sample.data, { version: 4, taskData: emptyTasks(), aiBaselines: [], storyBoards: [board] })
  return { sample, board }
}

test('旧画布在恢复与重新备份时保留失去端点的连线文字 @webkit @firefox', async ({ page }) => {
  const { sample, board } = oldCanvas()
  const key = [board.library, board.bookId]
  await choose(page, '从备份恢复…', await archive(sample))
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
  const stored = await libraryRow(page, 'storyBoards', key)
  expect(stored.scene.edges).toEqual([{ ...board.scene.edges[0], from: { nodeId: 'memo' }, to: { nodeId: 'gone' }, bend: 0 }])
  await page.goto('/#/settings/backup')
  const download = page.waitForEvent('download')
  await panel(page).getByRole('button', { name: '立即备份' }).click()
  await choose(page, '从备份恢复…', await (await download).path())
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
  expect(await libraryRow(page, 'storyBoards', key)).toEqual(stored)
})

test('无法完整读取的画布不允许静默删掉文字或用作保护副本', async ({ page }) => {
  const { sample, board } = oldCanvas()
  board.scene.nodes[0].height = 31
  for (const action of ['备份体检…', '从备份恢复…']) {
    await choose(page, action, await archive(sample))
    await expect(panel(page).getByRole('alert').or(page.getByRole('dialog'))).toContainText('设定画布')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  const deleted = { ...fixture().data.trash[0], storyBoard: board }
  await addTrash(page, deleted)
  const downloads = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  await panel(page).getByRole('button', { name: '立即备份' }).click()
  await expect(panel(page).getByRole('alert')).toContainText('设定画布')
  expect(downloads).toEqual([])
  await choose(page, '从备份恢复…', await archive(fixture()))
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('未替换当前书库')
  expect(await libraryRow(page, 'trash', deleted.id)).toEqual(deleted)
})

test('恢复旧库后回收站的同标识灵感不能覆盖在用内容 @webkit @firefox', async ({ page }) => {
  const sample = fixture()
  const deleted = sample.data.trash[3]
  const active = { ...deleted.ideas[0], text: 'A newer version' }
  sample.data.ideas = [active]
  await choose(page, '从备份恢复…', await archive(sample))
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 0 部作品。')).toBeVisible()
  await page.goto('/#/trash')
  const row = page.getByRole('listitem').filter({ has: page.getByText(deleted.title, { exact: true }) })
  await row.getByRole('button', { name: '恢复' }).click()
  await expect(page.getByText(/已有相同标识的灵感/)).toBeVisible()
  expect(await libraryRow(page, 'ideas', active.id)).toEqual(active)
  expect(await libraryRow(page, 'trash', deleted.id)).toEqual(deleted)
})

for (const inTrash of [false, true]) {
  test('体检与恢复明确拒绝不能打开的实体标识 · ' + (inTrash ? '回收站' : '在写作品'), async ({ page }) => {
    const sentinel = fixture().data.trash[3]
    await addTrash(page, sentinel)
    for (const entity of ['book', 'edition', 'chapter']) {
      const { sample, work } = manuscript(inTrash)
      const [edition] = work.editions
      const [chapter] = work.chapters
      // Preserve all relations. The only issue is an ID that cannot be routed.
      if (entity === 'book') work.bookId = work.books[0].id = edition.bookId = chapter.bookId = 'work'
      if (entity === 'edition') edition.id = chapter.editionId = 'ed'
      if (entity === 'chapter') edition.chapters[0].id = chapter.id = 'chapter'
      const file = await archive(sample)
      for (const action of ['备份体检…', '从备份恢复…']) {
        await choose(page, action, file)
        await expect(panel(page).getByRole('alert').or(page.getByRole('dialog'))).toContainText('标识无效')
        await expect(panel(page).getByRole('alert')).toContainText('保留原文件')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        expect(await libraryRow(page, 'trash', sentinel.id)).toEqual(sentinel)
      }
    }
  })
}

test('英文备份对无效实体标识有明确的保留原件建议', async ({ page }) => {
  const { sample, work } = manuscript(true)
  work.editions[0].id = work.chapters[0].editionId = 'old'
  await addTrash(page, work)
  await page.evaluate(() => localStorage.setItem('new-world:language', 'en'))
  await page.reload()
  const error = panel(page).getByRole('alert')
  await choose(page, 'Check Backup…', await archive(sample))
  await expect(error).toContainText('invalid ID')
  await expect(error).toContainText('Keep the original files')
  await panel(page).getByRole('button', { name: 'Back Up Now', exact: true }).click()
  await expect(error).toContainText('invalid ID')
  expect(await libraryRow(page, 'trash', work.id)).toEqual(work)
  expect(await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))).toBeNull()
})

function attachSource({ data, resources }, workId, id = '555273db-3d49-40d0-baa2-695d727b3152') {
  const library = 'reference'
  const bytes = Buffer.from('Harbor'), path = 'files/reference/' + id
  data.books.push({ library, id, workId, title: 'Source', format: 'txt', originalName: 'Harbor.txt', importedAt: 1,
    size: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') })
  data.files.push({ library, id, path, type: 'text/plain' })
  resources.set(path, bytes)
  return id
}

test('全库不跨库匹配作品，也不允许附加原件嵌套或互相引用', async ({ page }) => {
  for (const kind of ['foreign-source', 'foreign-edition', 'nested-source', 'circular-source']) {
    const { sample, work } = manuscript(false)
    if (kind === 'foreign-edition') {
      work.editions[0].library = work.chapters[0].library = 'reference'
    } else {
      const source = attachSource(sample, work.bookId)
      if (kind !== 'foreign-source') {
        work.books[0].library = work.editions[0].library = work.chapters[0].library = 'reference'
        const nested = attachSource(sample, source, 'd74b60ec-14c6-4e1f-a07d-c40e6bea4e91')
        if (kind === 'circular-source') work.books[1].workId = nested
      }
    }
    await choose(page, '备份体检…', await archive(sample))
    await expect(panel(page).getByRole('alert')).toContainText('已损坏')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
})

test('即使原件的字节摘要正确也需能打开格式和批注', async ({ page }) => {
  for (const field of [{ format: 'unknown' }, { originalName: '' }, { readingAnnotations: { source: { items: false } } }]) {
    const { sample, work } = manuscript(false)
    work.books[0].library = work.editions[0].library = work.chapters[0].library = 'reference'
    attachSource(sample, work.bookId)
    Object.assign(sample.data.books[1], field)
    await choose(page, '备份体检…', await archive(sample))
    await expect(panel(page).getByRole('alert').or(page.getByRole('dialog'))).toContainText('已损坏')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
})

test('旧版附加原件上的编辑版本能恢复并从原路径打开', async ({ page }) => {
  const { sample, work } = manuscript(false)
  const [edition] = work.editions
  work.books[0].library = edition.library = work.chapters[0].library = 'reference'
  const source = attachSource(sample, work.bookId)
  edition.bookId = work.chapters[0].bookId = source
  await choose(page, '从备份恢复…', await archive(sample))
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
  await page.goto('/#/reference/' + source + '/' + edition.id)
  await expect(page.getByRole('textbox', { name: '章节正文' })).toHaveText('Opening')
})

test('同一 ID 在两个库可分别存在，历史与失效纯引用无需改号', async ({ page }) => {
  const { sample, work } = manuscript(false)
  const { data } = sample
  for (const name of ['books', 'editions', 'chapters']) {
    data[name].push({ ...structuredClone(work[name][0]), library: 'reference' })
  }
  data.books[1].title = 'Continuation'
  data.editions[0].copiedFrom = 'unknown-older-edition'
  Object.assign(data.revisions[0], { bookId: 'gone', editionId: 'gone-ed', chapterId: 'gone-ch' })
  attachSource(sample, work.bookId)
  await choose(page, '备份体检…', await archive(sample))
  const dialog = page.getByRole('dialog', { name: '备份体检与交接单' })
  await expect(dialog).toContainText('2 部作品 · 2 个编辑版本 · 2 章')
  await dialog.getByRole('button', { name: '在临时空库试恢复' }).click()
  await expect(dialog.getByRole('status')).toContainText('已回读全部记录并删除临时库')
})
