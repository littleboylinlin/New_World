import { readFile, writeFile } from 'node:fs/promises'
import { TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { expect, test, pastFirstVisit, withoutRelease } from './app-test.mjs'

const manifest = 'new-world-backup.json'
const bookId = '7893da91-79dd-4083-9331-5947003cb6b2'
const editionId = '9c13de1c-50b4-4c90-b955-8a115809cef3'
const chapterId = index => '0c9b5358-f33d-4c93-bacc-' + String(index).padStart(12, '0')
const panel = (page) => page.locator('.settings-panel[data-category="backup"]')
const action = (page, name) => panel(page).getByRole('button', { name, exact: true })

async function enter(page) {
  await page.goto('/#/settings/backup')
  await expect(action(page, '立即备份')).toBeVisible()
}

// The same shape as the year-end fixture, with a smaller number of longer chapters.
// No real library, file, download folder or desktop profile is used.
async function seed(page, count, width = 1024 * 1024) {
  await enter(page)
  await page.evaluate(async ({ bookId, editionId, chapters, width }) => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('new-world-library')
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    try {
      const tx = db.transaction(['books', 'editions', 'chapters'], 'readwrite', { durability: 'strict' })
      const library = 'original'
      tx.objectStore('books').put({ library, id: bookId, importedAt: Date.now(), format: 'draft', title: 'Harbor' })
      tx.objectStore('editions').put({ library, bookId, id: editionId, name: 'Draft', source: 'blank', revision: 1, createdAt: Date.now(), notes: [], chapters })
      const body = '航'.repeat(Math.floor(width / 3))
      for (const { id } of chapters) {
        const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: id + body + '⚓' }] }] }
        tx.objectStore('chapters').put({ library, bookId, editionId, id, content, revision: 1 })
      }
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    } finally { db.close() }
  }, {
    bookId, editionId, width,
    chapters: Array.from({ length: count }, (_, i) => ({ id: chapterId(i), title: 'Chapter ' + i })),
  })
}

async function inspectChapters(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open('new-world-library')
      r.onsuccess = () => resolve(r.result)
    })
    try {
      const tx = db.transaction('chapters')
      const request = tx.objectStore('chapters').getAll()
      return await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result.map(({ id, content }) => {
          const text = content.content[0].content[0].text
          return [id, text.length, text.startsWith(id), text.endsWith('⚓'), /^航+$/u.test(text.slice(id.length, -1))]
        }))
        request.onerror = () => reject(request.error)
      })
    } finally { db.close() }
  })
}

async function choose(page, name, path) {
  const waiting = page.waitForEvent('filechooser')
  await action(page, name).click()
  await (await waiting).setFiles(path)
}

async function save(page, path, password) {
  const download = page.waitForEvent('download')
  if (password) await panel(page).getByRole('radio', { name: '用密码加密' }).check()
  await action(page, '立即备份').click()
  if (password) {
    const prompt = page.getByRole('dialog')
    await prompt.getByLabel('密码', { exact: true }).fill(password)
    await prompt.getByLabel('再次输入密码', { exact: true }).fill(password)
    await prompt.getByRole('button', { name: '设置密码' }).click()
  }
  await (await download).saveAs(path)
  await expect(panel(page).locator('.backup-state')).toContainText('已备份 1 部作品')
}

async function inEmptyLibrary(browser, check) {
  const context = await pastFirstVisit(await withoutRelease(await browser.newContext({ locale: 'zh-CN' })))
  try {
    const page = await context.newPage()
    await enter(page)
    expect(await inspectChapters(page)).toEqual([])
    await check(page)
  } finally { await context.close() }
}

async function replace(page, path, password) {
  await choose(page, '从备份恢复…', path)
  if (password) {
    await page.getByRole('dialog').getByLabel('密码', { exact: true }).fill(password)
    await page.getByRole('dialog').getByRole('button', { name: '打开' }).click()
  }
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
}

for (const password of [undefined, 'bay-只在本机']) {
  test(`超过单清单上限的${password ? '密码' : '普通'}备份在独立空书库恢复全部正文`, async ({ page, browser }, info) => {
    const path = info.outputPath('full.zip')
    await seed(page, 65)
    const expected = await inspectChapters(page)
    expect(expected).toHaveLength(65)
    await save(page, path, password)
    const zip = new ZipReader(new Uint8ArrayReader(await readFile(path)))
    const entries = await zip.getEntries()
    expect(entries.every(entry => entry.encrypted === !!password)).toBe(true)
    const index = entries.find(entry => entry.filename === manifest)
    expect(index.uncompressedSize).toBeLessThanOrEqual(64 * 1024 * 1024)
    const header = JSON.parse(await index.getData(new TextWriter(), { password, checkSignature: true }))
    expect(header.version).toBe(7)
    expect(header.parts.length).toBeGreaterThan(1)
    await zip.close()
    await inEmptyLibrary(browser, async target => {
      await replace(target, path, password)
      expect(await inspectChapters(target)).toEqual(expected)
    })
  })
}

test('保护副本存储失败会中止网页替换，重试成功后可取回恢复前的原稿 @webkit @firefox', async ({ page, browser }, info) => {
  await seed(page, 1, 350)
  const path = info.outputPath('old.zip')
  await save(page, path)
  await seed(page, 3, 401)
  const before = await inspectChapters(page)
  await choose(page, '从备份恢复…', path)
  await page.evaluate(() => {
    const original = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name, ...args) {
      if (name === 'new-world-restore-safety') throw new DOMException('full', 'QuotaExceededError')
      return original.call(this, name, ...args)
    }
    window.resumeSafety = () => { IDBFactory.prototype.open = original }
  })
  const dialog = page.getByRole('dialog', { name: '从备份恢复' })
  await dialog.getByRole('button', { name: '替换当前书库' }).click()
  await expect(dialog.getByRole('alert')).toContainText('未替换当前书库')
  expect(await inspectChapters(page)).toEqual(before)
  await page.evaluate(() => window.resumeSafety())
  await dialog.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
  expect(await inspectChapters(page)).toHaveLength(1)
  await enter(page)
  const waiting = page.waitForEvent('download')
  await page.locator('.backup-safety').getByRole('button', { name: /下载/ }).first().click()
  const safety = info.outputPath('before.zip')
  await (await waiting).saveAs(safety)
  await inEmptyLibrary(browser, async target => {
    await replace(target, safety)
    expect(await inspectChapters(target)).toEqual(before)
  })
})

test('制作保护副本期间的并发编辑不会被恢复操作抹去', async ({ page }, info) => {
  await seed(page, 1, 300)
  const path = info.outputPath('prior.zip')
  await save(page, path)
  await seed(page, 2, 300)
  await choose(page, '从备份恢复…', path)
  await page.evaluate(key => {
    const original = IDBObjectStore.prototype.add
    const request = indexedDB.open('new-world-library')
    return new Promise((resolve) => {
      request.onsuccess = () => {
        IDBObjectStore.prototype.add = function (...args) {
          if (this.transaction.db.name === 'new-world-restore-safety') {
            IDBObjectStore.prototype.add = original
            const tx = request.result.transaction('chapters', 'readwrite')
            const store = tx.objectStore('chapters')
            const get = store.get(key)
            get.onsuccess = () => {
              const chapter = get.result
              chapter.content.content[0].content[0].text = chapter.id + '航'.repeat(51) + '⚓'
              store.put(chapter)
            }
            tx.oncomplete = () => request.result.close()
          }
          return original.apply(this, args)
        }
        resolve()
      }
    })
  }, ['original', bookId, editionId, chapterId(1)])
  const dialog = page.getByRole('dialog', { name: '从备份恢复' })
  await dialog.getByRole('button', { name: '替换当前书库' }).click()
  await expect(dialog.getByRole('alert')).toContainText('书库已更改')
  const rows = await inspectChapters(page)
  expect(rows).toHaveLength(2)
  expect(rows[1]).toEqual([chapterId(1), chapterId(1).length + 52, true, true, true])
})

async function unlock(page, password) {
  const dialog = page.getByRole('dialog', { name: '输入备份密码' })
  await dialog.getByLabel('密码', { exact: true }).fill(password)
  await dialog.getByRole('button', { name: '打开' }).click()
}

test('备份体检只读，临时空库试恢复与交接单如实区别两种验证 @webkit @firefox', async ({ page }, info) => {
  await seed(page, 1, 300)
  const file = info.outputPath('private-Harbor.zip')
  await save(page, file, 'in-memory-only')
  await seed(page, 2, 801)
  const before = await inspectChapters(page)
  const generated = await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))
  await choose(page, '备份体检…', file)
  await unlock(page, 'not-it')
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('密码不正确。')
  await unlock(page, 'in-memory-only')
  const check = page.getByRole('dialog', { name: '备份体检与交接单' })
  await expect(check).toContainText('尚未进行实际试恢复')
  await expect(check).toContainText('全库备份 · v6 · 已加密')
  await expect(check).toContainText('1 部作品 · 1 个编辑版本 · 1 章')
  await check.locator('summary').click()
  await expect(check).toContainText('Chapter 0')
  await expect(check.getByRole('button', { name: '替换当前书库' })).toHaveCount(0)
  expect(await inspectChapters(page)).toEqual(before)
  await check.getByRole('button', { name: '在临时空库试恢复' }).click()
  await expect(check.getByRole('status')).toContainText('已回读全部记录并删除临时库')
  const result = await page.evaluate(async () => ({
    trials: (await indexedDB.databases()).filter(db => db.name?.startsWith('new-world-restore-trial-')),
    inspected: Number(localStorage.getItem('new-world:last-library-inspection')),
    generated: localStorage.getItem('new-world:last-library-backup'),
  }))
  expect(result.trials).toEqual([])
  expect(result.generated).toBe(generated)
  expect(result.inspected).toBeGreaterThan(0)
  const handover = page.waitForEvent('download')
  await check.getByRole('button', { name: '保存交接单' }).click()
  const text = await readFile(await (await handover).path(), 'utf8')
  expect(text).toContain('试恢复通过')
  expect(text).not.toMatch(/Harbor|Chapter 0|航|in-memory-only/)
  expect(await inspectChapters(page)).toEqual(before)
})

async function packageManifest(path, data, password, bytes) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, password })
  const original = JSON.stringify(data)
  const text = bytes ? original + ' '.repeat(bytes - Buffer.byteLength(original)) : original
  await writer.add(manifest, new TextReader(text))
  await writeFile(path, await writer.close())
}

test('旧加密清单超过 64 MiB 一字节，普通恢复拒绝，体检另存可恢复副本并保留原始字节', async ({ page, browser }, info) => {
  const legacy = info.outputPath('large-old.zip'), rescued = info.outputPath('rescued.zip')
  const source = info.outputPath('fixture.zip')
  await seed(page, 1, 300)
  const expected = await inspectChapters(page)
  await save(page, source)
  const zip = new ZipReader(new Uint8ArrayReader(await readFile(source)))
  const entry = (await zip.getEntries()).find(e => e.filename === manifest)
  const data = JSON.parse(await entry.getData(new TextWriter()))
  await zip.close()
  await packageManifest(legacy, data, 'legacy-password', 64 * 1024 * 1024 + 1)
  const original = await readFile(legacy)
  await seed(page, 2, 330)
  const before = await inspectChapters(page)
  await choose(page, '从备份恢复…', legacy)
  await unlock(page, 'legacy-password')
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('备份体检')
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  await choose(page, '备份体检…', legacy)
  await unlock(page, 'legacy-password')
  const review = page.locator('.backup-report')
  await expect(review).toContainText('旧版清单超出常规恢复上限')
  await expect(review.getByRole('button', { name: '在临时空库试恢复' })).toHaveCount(0)
  const copy = page.waitForEvent('download')
  await review.getByRole('button', { name: '另存分块副本' }).click()
  await (await copy).saveAs(rescued)
  expect((await readFile(legacy)).equals(original)).toBe(true)
  expect(await inspectChapters(page)).toEqual(before)
  const migrated = new ZipReader(new Uint8ArrayReader(await readFile(rescued)))
  expect((await migrated.getEntries()).every(entry => entry.encrypted)).toBe(true)
  await migrated.close()
  await inEmptyLibrary(browser, async target => {
    await replace(target, rescued, 'legacy-password')
    expect(await inspectChapters(target)).toEqual(expected)
  })
})

test('体检拒绝损坏的分块索引、超出救援上限与重复主键，书库不变', async ({ page }, info) => {
  await seed(page, 1, 100)
  const before = await inspectChapters(page)
  const file = info.outputPath('bad.zip')
  const index = { format: 'new-world-backup', version: 7, layout: 'utf8-parts-v1', bytes: 64 * 1024 * 1024 + 1, parts: Array(9).fill('0'.repeat(64)) }
  const book = { library: 'original', id: bookId, title: 'duplicate', format: 'draft' }
  const old = { format: index.format, version: 1, app: '0.14', createdAt: Date.now(), books: [book, book], editions: [], files: [], chapters: [], trash: [] }
  for (const [data, message] of [[index, /已损坏/], [{ ...index, bytes: 128 * 1024 * 1024 + 1 }, /太大/], [old, /已损坏/]]) {
    await packageManifest(file, data)
    await choose(page, '备份体检…', file)
    await expect(panel(page).getByRole('alert')).toHaveText(message)
    await expect(page.locator('.backup-report')).toHaveCount(0)
    expect(await inspectChapters(page)).toEqual(before)
  }
  expect(await page.evaluate(() => localStorage.getItem('new-world:last-library-inspection'))).toBeNull()
})

test('替换书库的事务中途异常会回滚已清空的记录 @firefox', async ({ page }, info) => {
  await seed(page, 1, 180)
  const path = info.outputPath('partial.zip')
  await save(page, path)
  await seed(page, 4, 600)
  const before = await inspectChapters(page)
  await choose(page, '从备份恢复…', path)
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args)
      if (this.name === 'chapters' && this.transaction.db.name === 'new-world-library') {
        const tx = this.transaction
        request.addEventListener('success', () => { window.injectedAbort = true; tx.abort() })
      }
      return request
    }
  })
  const dialog = page.getByRole('dialog', { name: '从备份恢复' })
  await dialog.getByRole('button', { name: '替换当前书库' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  expect(await page.evaluate(() => window.injectedAbort)).toBe(true)
  expect(await inspectChapters(page)).toEqual(before)
})

// Browser harness for the renderer/desktop contract. Real Linux WebKitGTK and Rust checks
// exercise the other end. These adapters are not a substitute for Windows or macOS testing.
function backupDesktop() {
  const state = {
    frequency: 'daily', lastAutomatic: null, folder: '/synthetic', custom: true,
    due: true, canEncrypt: true, encrypt: true, excess: {},
    retention: { 'auto-backup': 5, 'before-restore': 5 },
  }
  window.writes = []
  window.newWorldDesktop = {
    platform: 'linux', arch: 'x64',
    onUpdateProgress() {}, onCloseRequested() {}, isMaximized: async () => false, onMaximizeChange() {},
    minimizeWindow() {}, toggleMaximizeWindow() {}, closeWindow() {},
    getStorageLocation: async () => ({ path: '/synthetic', defaultPath: '/synthetic', custom: false }),
    getBackupState: async () => state,
    getBackupPassword: async () => 'test-only',
    saveBackup: async (path, bytes, checked, token, rotate) => {
      if (path.includes('before-restore') && window.rejectSafety) throw new Error('protected-full')
      if (path.includes('auto-backup')) state.due = false
      window.writes.push({ path, bytes: Array.from(bytes), checked, rotate })
      return { path, state }
    },
    openBackup: async () => ({ bytes: Uint8Array.from(window.writes[0].bytes) }),
    onCommand(handler) { window.tray = handler },
  }
}

test('托盘与自动密码备份均可独立恢复，恢复前写盘失败时原书库不变', async ({ page, browser }, info) => {
  await page.clock.install()
  await page.addInitScript(backupDesktop)
  await seed(page, 1, 330)
  const original = await inspectChapters(page)
  await page.evaluate(() => window.tray({ type: 'backup' }))
  await expect.poll(() => page.evaluate(() => window.writes.length)).toBe(1)
  await page.clock.fastForward(21_000)
  await expect.poll(() => page.evaluate(() => window.writes.length)).toBe(2)
  const copies = await page.evaluate(() => window.writes)
  expect(copies[0].path).toMatch(/^New-World-backup-/)
  expect(copies[1].path).toMatch(/^New-World-auto-backup-/)
  for (const copy of copies) {
    expect(copy.checked).toBe(true)
    expect(copy.bytes[6] & 1).toBe(1)
    const path = info.outputPath(copy.path)
    await writeFile(path, Buffer.from(copy.bytes))
    await inEmptyLibrary(browser, async target => {
      await replace(target, path, 'test-only')
      expect(await inspectChapters(target)).toEqual(original)
    })
  }
  await seed(page, 2, 600)
  const current = await inspectChapters(page)
  await page.evaluate(() => { window.rejectSafety = true })
  await action(page, '从备份恢复…').click()
  await unlock(page, 'test-only')
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('未替换当前书库')
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('protected-full')
  expect(await inspectChapters(page)).toEqual(current)
})

test('损坏本地资源的手动、自动、托盘备份都不进入写盘或轮换流程', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(backupDesktop)
  await seed(page, 1, 100)
  await page.evaluate(async () => {
    const db = await new Promise(resolve => {
      const r = indexedDB.open('new-world-library')
      r.onsuccess = () => resolve(r.result)
    })
    const tx = db.transaction('files', 'readwrite')
    tx.objectStore('files').add({ library: 'original', id: 'orphan', blob: new Blob(['invalid']) })
    await new Promise(resolve => { tx.oncomplete = resolve })
    db.close()
  })
  await action(page, '立即备份').click()
  await expect(panel(page).getByRole('alert')).toContainText('损坏')
  await page.evaluate(() => window.tray({ type: 'backup' }))
  await expect(page.getByRole('status').filter({ hasText: '损坏' })).toBeVisible()
  await page.clock.fastForward(21_000)
  await expect(panel(page).locator('.backup-last')).toContainText('损坏')
  expect(await page.evaluate(() => window.writes)).toEqual([])
})

test('恢复首页能直接查看收到的作品，清除会隐藏它的筛选且不伪造最近打开记录 @webkit', async ({ page, browser }, info) => {
  const path = info.outputPath('recent.zip')
  await seed(page, 1, 25)
  await save(page, path)
  await inEmptyLibrary(browser, async target => {
    await target.evaluate(() => localStorage.setItem('new-world:writing-filter', 'reference'))
    await replace(target, path)
    await expect(target.locator('.recent-link')).toHaveCount(0)
    await target.getByRole('link', { name: '查看 1 部在写作品' }).click()
    await expect(target.getByText('Harbor', { exact: true }).first()).toBeVisible()
    await target.goto('/#/')
    await expect(target.locator('.restore-result')).toHaveCount(0)
  })
})

test('恢复结果区分已归档和在写，与单独恢复任务的空书库', async ({ page }) => {
  await enter(page)
  const set = async details => {
    await page.evaluate(counts => sessionStorage.setItem('new-world:restored', JSON.stringify(counts)), details)
    await page.evaluate(() => history.replaceState(null, '', '#/'))
    await page.reload()
  }
  const result = page.locator('.restore-result')
  await set({ works: 3, archived: 1 })
  await expect(result.getByRole('link', { name: '查看 2 部在写作品' })).toHaveAttribute('href', '#/writing')
  await expect(result.getByRole('link', { name: '查看 1 部归档作品' })).toHaveAttribute('href', '#/archive')
  await set({ works: 1, archived: 1 })
  await expect(result.getByRole('link')).toHaveCount(1)
  await result.getByRole('link').click()
  await expect(page).toHaveURL(/#\/archive$/)
  await set({ works: 0, archived: 0, tasks: true })
  await expect(result.getByRole('link')).toHaveAttribute('href', '#/notes/tasks')
  await set({ works: 0, archived: 0 })
  await expect(result.getByRole('link')).toHaveAttribute('href', '#/writing')
})

test('带原件的备份在二进制存储不可用时拒绝试恢复和真实替换，原书库不变', async ({ page, browser }, info) => {
  const path = info.outputPath('original.zip')
  await seed(page, 1, 75)
  await page.evaluate(async bookId => {
    const db = await new Promise(resolve => { const r = indexedDB.open('new-world-library'); r.onsuccess = () => resolve(r.result) })
    const blob = new Blob(['Harbor.'], { type: 'text/plain' })
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('')
    const tx = db.transaction(['books', 'files'], 'readwrite')
    tx.objectStore('books').put({ library: 'original', id: bookId, title: 'Harbor', format: 'txt', originalName: 'novel.txt', digest, size: blob.size, importedAt: Date.now() })
    tx.objectStore('files').add({ library: 'original', id: bookId, blob })
    await new Promise(resolve => { tx.oncomplete = resolve })
    db.close()
  }, bookId)
  await save(page, path)
  await inEmptyLibrary(browser, async target => {
    await seed(target, 2, 200)
    const before = await inspectChapters(target)
    await target.evaluate(() => {
      const open = IDBFactory.prototype.open
      IDBFactory.prototype.open = function (name, ...args) {
        if (name.startsWith('new-world-file-probe-')) throw new DOMException('no file storage', 'UnknownError')
        return open.call(this, name, ...args)
      }
      const clear = IDBObjectStore.prototype.clear
      window.clears = 0
      IDBObjectStore.prototype.clear = function () {
        if (this.transaction.db.name === 'new-world-library') window.clears++
        return clear.call(this)
      }
    })
    await choose(target, '备份体检…', path)
    await target.getByRole('button', { name: '在临时空库试恢复' }).click()
    const dialog = target.getByRole('dialog')
    await expect(dialog.getByRole('alert')).toContainText('无法保存原文件')
    await target.keyboard.press('Escape')
    await choose(target, '从备份恢复…', path)
    await target.getByRole('button', { name: '替换当前书库' }).click()
    await expect(dialog.getByRole('alert')).toContainText('无法保存原文件')
    expect(await inspectChapters(target)).toEqual(before)
    expect(await target.evaluate(() => window.clears)).toBe(0)
  })
})

test('中断后只清理已登记的试恢复库，保留同前缀的未知数据库与正式记录 @firefox', async ({ page }, info) => {
  const path = info.outputPath('trial-cleanup.zip')
  await seed(page, 2, 90)
  await save(page, path)
  const before = await inspectChapters(page)
  const prefix = 'new-world-restore-trial-'
  const unknown = await page.evaluate(async prefix => {
    const unknown = prefix + crypto.randomUUID()
    const db = await new Promise(resolve => {
      const r = indexedDB.open(unknown)
      r.onupgradeneeded = () => r.result.createObjectStore('unrelated')
      r.onsuccess = () => resolve(r.result)
    })
    db.close()
    // Even a stale receipt does not prove ownership without the matching store.
    localStorage.setItem('new-world:pending-trial:' + unknown.slice(prefix.length), crypto.randomUUID())
    const remove = IDBFactory.prototype.deleteDatabase
    IDBFactory.prototype.deleteDatabase = function (name) {
      if (name.startsWith(prefix)) throw new Error('simulated interruption')
      return remove.call(this, name)
    }
    return unknown
  }, prefix)
  const trialNames = () => page.evaluate(async prefix => (await indexedDB.databases()).map(row => row.name).filter(name => name.startsWith(prefix)), prefix)
  await choose(page, '备份体检…', path)
  await page.getByRole('button', { name: '在临时空库试恢复' }).click()
  await expect(page.getByRole('dialog')).toContainText('清理未完成')
  expect(await trialNames()).toHaveLength(2)
  await page.reload()
  await expect(action(page, '立即备份')).toBeVisible()
  await expect.poll(trialNames).toEqual([unknown])
  expect(await inspectChapters(page)).toEqual(before)
})

test('保护副本及所有数据块作为一个事务写入，清单写入受阻时无残块 @firefox', async ({ page }, info) => {
  const path = info.outputPath('atomic.zip')
  await seed(page, 1, 55)
  await save(page, path)
  await seed(page, 2, 1024)
  const before = await inspectChapters(page)
  await choose(page, '从备份恢复…', path)
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    window.oneWrite = false
    IDBObjectStore.prototype.add = function (...args) {
      if (this.transaction.db.name === 'new-world-restore-safety' && this.name === 'copies') {
        window.oneWrite = this.transaction.objectStoreNames.contains('blocks')
        throw new DOMException('quota exceeded', 'QuotaExceededError')
      }
      return add.apply(this, args)
    }
  })
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()
  expect(await inspectChapters(page)).toEqual(before)
  expect(await page.evaluate(async () => {
    const db = await new Promise(resolve => { const q = indexedDB.open('new-world-restore-safety'); q.onsuccess = () => resolve(q.result) })
    const tx = db.transaction(['copies', 'blocks'])
    const stored = await Promise.all(['copies', 'blocks'].map(name => new Promise(resolve => {
      const count = tx.objectStore(name).count()
      count.onsuccess = () => resolve(count.result)
    })))
    db.close()
    return [window.oneWrite, ...stored]
  })).toEqual([true, 0, 0])
})

test('加密偏好无法持久化时本窗口仍加密 ZIP 和恢复前的保护副本 @webkit', async ({ page, browser }, info) => {
  await seed(page, 1, 111)
  const incoming = info.outputPath('plain.zip')
  await save(page, incoming)
  await seed(page, 2, 132)
  const expected = await inspectChapters(page)
  await page.evaluate(() => {
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'new-world:backup-encrypt') throw new DOMException('quota', 'QuotaExceededError')
      return save.call(this, key, value)
    }
  })
  const encrypt = panel(page).getByRole('radio', { name: '用密码加密' })
  await encrypt.check()
  await expect(encrypt).toBeChecked()
  await expect(panel(page)).toContainText('仅在当前页面生效')
  await page.goto('/#/writing')
  await expect(page.getByText('Harbor', { exact: true }).first()).toBeVisible()
  await enter(page)
  await expect(encrypt).toBeChecked()
  const check = async file => {
    const archive = new ZipReader(new Uint8ArrayReader(await readFile(file)))
    const rows = await archive.getEntries()
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every(row => row.encrypted)).toBe(true)
    await archive.close()
    await inEmptyLibrary(browser, async target => {
      await replace(target, file, 'only-in-memory')
      expect(await inspectChapters(target)).toEqual(expected)
    })
  }
  const path = info.outputPath('protected.zip')
  await save(page, path, 'only-in-memory')
  await check(path)
  await choose(page, '从备份恢复…', incoming)
  await page.getByRole('button', { name: '替换当前书库' }).click()
  const set = page.locator('dialog[open]').last()
  await set.getByLabel('密码', { exact: true }).fill('only-in-memory')
  await set.getByLabel('再次输入密码', { exact: true }).fill('only-in-memory')
  await set.getByRole('button', { name: '设置密码' }).click()
  await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
  await enter(page)
  const waiting = page.waitForEvent('download')
  await page.locator('.backup-safety').getByRole('button', { name: /下载/ }).first().click()
  const safety = info.outputPath('browser-safety.zip')
  await (await waiting).saveAs(safety)
  await check(safety)
})

test('体检和恢复拒绝编辑器无法打开的章节、历史版本和回收站正文', async ({ page }, info) => {
  const source = info.outputPath('valid.zip')
  await seed(page, 1, 66)
  await save(page, source)
  const original = new ZipReader(new Uint8ArrayReader(await readFile(source)))
  const entry = (await original.getEntries()).find(e => e.filename === manifest)
  const valid = JSON.parse(await entry.getData(new TextWriter()))
  await original.close()
  const before = await inspectChapters(page)
  const bad = { type: 'doc', content: [null] }
  for (const kind of ['chapter', 'history', 'trash', 'binary-history']) {
    const data = structuredClone(valid)
    const path = info.outputPath(kind + '.zip')
    const chapter = data.chapters[0]
    if (kind === 'chapter') {
      chapter.content = bad
    } else if (kind === 'trash') {
      data.trash.push({ id: 'trash', kind: 'chapter', library: chapter.library, bookId: chapter.bookId, title: 'Trashed',
        position: { editionId: chapter.editionId, index: 1 }, deletedAt: Date.now(), books: [], files: [], editions: [],
        chapters: [{ ...chapter, id: chapterId(2), content: bad }] })
    } else {
      const revision = { id: 'snapshot', library: chapter.library, bookId: chapter.bookId, editionId: chapter.editionId,
        chapterId: chapter.id, chapterTitle: 'Old title', words: 1, createdAt: Date.now(), source: 'writing', action: 'edit',
        contentHash: 'opaque' }
      data.revisions.push(revision)
      if (kind === 'history') revision.content = bad
      else {
        const payload = JSON.stringify(bad)
        const bytes = Buffer.byteLength(payload)
        revision.blobHash = revision.contentHash
        const link = 'revision-blobs/opaque'
        data.revisionBlobs.push({ path: link, hash: revision.blobHash, rawBytes: bytes, storedBytes: bytes, encoding: 'json', createdAt: Date.now() })
        const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
        await writer.add(manifest, new TextReader(JSON.stringify(data)))
        await writer.add(link, new TextReader(payload))
        await writeFile(path, await writer.close())
      }
    }
    if (kind !== 'binary-history') await packageManifest(path, data)
    for (const operation of ['备份体检…', '从备份恢复…']) {
      await choose(page, operation, path)
      await expect(panel(page).getByRole('alert')).toContainText('已损坏')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    expect(await inspectChapters(page)).toEqual(before)
  }
})

test('托盘打包期间不提前启用或关闭加密，也不能改写频率和位置', async ({ page }) => {
  await page.addInitScript(backupDesktop)
  await seed(page, 1, 66)
  await page.evaluate(async () => {
    const desktop = window.newWorldDesktop
    const state = await desktop.getBackupState()
    state.due = false
    const save = desktop.saveBackup
    window.changes = []
    desktop.setBackupPassword = async password => {
      window.changes.push('encrypt')
      state.encrypt = !!password
      return state
    }
    desktop.setBackupFrequency = async frequency => {
      window.changes.push('frequency')
      state.frequency = frequency
      return state
    }
    desktop.resetBackupFolder = async () => {
      window.changes.push('folder')
      return state
    }
    desktop.saveBackup = async (...args) => {
      await new Promise(resolve => { window.finishWrite = resolve })
      return save(...args)
    }
    window.tray({ type: 'backup' })
  })
  await expect.poll(() => page.evaluate(() => typeof window.finishWrite)).toBe('function')
  const plain = panel(page).getByRole('radio', { name: '不加密', exact: true })
  const weekly = panel(page).getByRole('radio', { name: '每周', exact: true })
  for (const control of [plain, weekly, action(page, '恢复默认位置')]) {
    await control.click()
    await expect(panel(page).getByRole('alert')).toContainText('正在进行')
    await expect(plain).not.toBeChecked()
    await expect(weekly).not.toBeChecked()
  }
  expect(await page.evaluate(() => window.changes)).toEqual([])
  await page.evaluate(() => window.finishWrite())
  await expect.poll(() => page.evaluate(() => window.writes.length)).toBe(1)
  await plain.check()
  await expect.poll(() => page.evaluate(() => window.changes)).toEqual(['encrypt'])
  await expect(panel(page).getByRole('alert')).toBeHidden()
})

for (const channel of ['new-world-tasks', 'new-world-story-settings']) {
  test('恢复事务已提交后窗口通知失败不能要求再次替换 · ' + channel, async ({ page }, info) => {
    const path = info.outputPath('verified.zip')
    await seed(page, 1, 300)
    const expected = await inspectChapters(page)
    await save(page, path)
    await seed(page, 3, 900)
    const before = await inspectChapters(page)
    expect(before).toHaveLength(3)
    await choose(page, '从备份恢复…', path)
    await page.evaluate(name => {
      const fn = BroadcastChannel.prototype.postMessage
      BroadcastChannel.prototype.postMessage = function (...args) {
        if (this.name === name) {
          sessionStorage.setItem('channel-failure', name)
          throw new DOMException('Channel closed', 'InvalidStateError')
        }
        return fn.apply(this, args)
      }
    }, channel)
    await page.getByRole('button', { name: '替换当前书库' }).click()
    await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
    expect(await page.evaluate(() => sessionStorage.getItem('channel-failure'))).toBe(channel)
    expect(await inspectChapters(page)).toEqual(expected)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
}

test('桌面端替换后重载桥接出错仍进入新书库，不可在旧确认框重复恢复', async ({ page }) => {
  await page.addInitScript(backupDesktop)
  await seed(page, 1, 300)
  const original = await inspectChapters(page)
  await page.evaluate(() => window.tray({ type: 'backup' }))
  await expect.poll(() => page.evaluate(() => window.writes.length)).toBe(1)
  await seed(page, 3, 900)
  await action(page, '从备份恢复…').click()
  await unlock(page, 'test-only')
  await page.evaluate(() => {
    window.newWorldDesktop.reloadForLanguage = async () => {
      sessionStorage.setItem('restart-failure', String(window.writes.length))
      throw new Error('Window is closing')
    }
  })
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('restart-failure'))).toBe('2')
  expect(await inspectChapters(page)).toEqual(original)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('恢复确认期间另一标签启用密码，不能保护为明文或替换书库 @firefox', async ({ page, context }, info) => {
  const path = info.outputPath('incoming.zip')
  await seed(page, 1, 120)
  await save(page, path)
  await seed(page, 2, 300)
  const current = await inspectChapters(page)
  await choose(page, '从备份恢复…', path)
  const confirm = page.getByRole('button', { name: '替换当前书库' })
  await expect(confirm).toBeVisible()
  const peer = await context.newPage()
  await enter(peer)
  await panel(peer).getByRole('radio', { name: '用密码加密' }).check()
  expect(await peer.evaluate(() => localStorage.getItem('new-world:backup-encrypt'))).toBe('1')
  await page.bringToFront()
  await confirm.click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('加密设置已变化')
  expect(await inspectChapters(page)).toEqual(current)
  await page.keyboard.press('Escape')
  await expect(panel(page).getByRole('radio', { name: '用密码加密' })).toBeChecked()
  await expect(panel(page).locator('.backup-safety button')).toHaveCount(0)
  await peer.close()
})

test('确认后写入保护副本期间打开密码保护，已暂存的明文块必须回滚', async ({ page }, info) => {
  const path = info.outputPath('other.zip')
  await seed(page, 1, 120)
  await save(page, path)
  await seed(page, 3, 300)
  const before = await inspectChapters(page)
  await choose(page, '从备份恢复…', path)
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      const result = add.apply(this, args)
      if (this.transaction.db.name === 'new-world-restore-safety' && this.name === 'blocks') {
        sessionStorage.setItem('block-started', 'true')
        localStorage.setItem('new-world:backup-encrypt', '1')
      }
      return result
    }
  })
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('加密设置已变化')
  expect(await page.evaluate(() => sessionStorage.getItem('block-started'))).toBe('true')
  expect(await inspectChapters(page)).toEqual(before)
  const counts = await page.evaluate(async () => {
    const db = await new Promise(resolve => { const r = indexedDB.open('new-world-restore-safety'); r.onsuccess = () => resolve(r.result) })
    const tx = db.transaction([...db.objectStoreNames])
    const sizes = await Promise.all([...db.objectStoreNames].map(name => new Promise(resolve => {
      const q = tx.objectStore(name).count()
      q.onsuccess = () => resolve(q.result)
    })))
    db.close()
    return sizes
  })
  expect(counts).toEqual([0, 0])
})

test('备份打包后下载前密码要求变化，不能下载明文包或记录成功', async ({ page }) => {
  await seed(page, 1, 120)
  const downloaded = []
  page.on('download', file => downloaded.push(file.suggestedFilename()))
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      const result = get.apply(this, args)
      if (this.name === 'chapters') {
        localStorage.setItem('new-world:backup-encrypt', '1')
        sessionStorage.setItem('packing', 'true')
      }
      return result
    }
  })
  await action(page, '立即备份').click()
  await expect(panel(page).getByRole('alert')).toContainText('加密设置已变化')
  expect(await page.evaluate(() => sessionStorage.getItem('packing'))).toBe('true')
  await expect(panel(page).getByRole('radio', { name: '用密码加密' })).toBeChecked()
  expect(downloaded).toEqual([])
  expect(await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))).toBeNull()
})

test('明文旧包救援遵循当前密码保护，取消不写出，设置密码后在独立空书库恢复', async ({ page, browser }, info) => {
  const source = info.outputPath('plain-source.zip')
  const original = info.outputPath('oversize.zip')
  const recovered = info.outputPath('protected-copy.zip')
  await seed(page, 1, 200)
  const expected = await inspectChapters(page)
  await save(page, source)
  const archive = new ZipReader(new Uint8ArrayReader(await readFile(source)))
  const entry = (await archive.getEntries()).find(e => e.filename === manifest)
  await packageManifest(original, JSON.parse(await entry.getData(new TextWriter())), undefined, 64 * 1024 * 1024 + 1)
  await archive.close()
  const bytes = await readFile(original)
  await panel(page).getByRole('radio', { name: '用密码加密' }).check()
  await choose(page, '备份体检…', original)
  const dialog = page.locator('.backup-report')
  const migrate = dialog.getByRole('button', { name: '另存分块副本' })
  const files = []
  page.on('download', file => files.push(file.suggestedFilename()))
  await migrate.click()
  const password = page.getByRole('dialog', { name: '为分块副本设置密码' })
  await expect(password).toBeVisible()
  await password.getByRole('button', { name: '取消' }).click()
  await expect(migrate).toBeEnabled()
  expect(files).toEqual([])
  await migrate.click()
  await password.getByLabel('密码', { exact: true }).fill('recovery-test')
  await password.getByLabel('再次输入密码', { exact: true }).fill('recovery-test')
  const copy = page.waitForEvent('download')
  await password.getByRole('button', { name: '设置密码' }).click()
  await (await copy).saveAs(recovered)
  expect(files).toHaveLength(1)
  const zip = new ZipReader(new Uint8ArrayReader(await readFile(recovered)))
  const entries = await zip.getEntries()
  expect(entries.length).toBeGreaterThan(1)
  expect(entries.every(part => part.encrypted)).toBe(true)
  await zip.close()
  expect((await readFile(original)).equals(bytes)).toBe(true)
  expect(await inspectChapters(page)).toEqual(expected)
  await inEmptyLibrary(browser, async target => {
    await replace(target, recovered, 'recovery-test')
    expect(await inspectChapters(target)).toEqual(expected)
  })
})

test('替换后重载请求无响应时明确告知已恢复，不保留确认操作', async ({ page }) => {
  await page.addInitScript(backupDesktop)
  await seed(page, 1, 123)
  const original = await inspectChapters(page)
  await page.evaluate(() => window.tray({ type: 'backup' }))
  await expect.poll(() => page.evaluate(() => window.writes.length)).toBe(1)
  await seed(page, 2, 432)
  await action(page, '从备份恢复…').click()
  await unlock(page, 'test-only')
  await page.evaluate(() => { window.newWorldDesktop.reloadForLanguage = async () => {} })
  await page.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.locator('.backup-state')).toContainText('已恢复')
  await expect(page.locator('.backup-state')).toContainText('重新打开')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await inspectChapters(page)).toEqual(original)
  await page.reload()
  await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
  expect(await inspectChapters(page)).toEqual(original)
})

test('真正空库不会生成自动包挤掉旧稿，只有写作记录的书库仍受保护', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(backupDesktop)
  await enter(page)
  await page.evaluate(() => {
    const desktop = window.newWorldDesktop
    const getState = desktop.getBackupState
    window.checkedForBackup = 0
    desktop.getBackupState = () => { window.checkedForBackup++; return getState() }
  })
  await page.clock.fastForward(21_000)
  // The settings panel reloads state when the scheduled check finishes.
  await expect.poll(() => page.evaluate(() => window.checkedForBackup)).toBeGreaterThanOrEqual(2)
  expect(await page.evaluate(() => window.writes)).toEqual([])
  await page.evaluate(async () => {
    const db = await new Promise(resolve => {
      const req = indexedDB.open('new-world-library')
      req.onsuccess = () => resolve(req.result)
    })
    const tx = db.transaction('writingDays', 'readwrite')
    tx.objectStore('writingDays').put({ date: '2026-12-28', words: 42 })
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  })
  await page.clock.fastForward(600_000)
  await expect.poll(() => page.evaluate(() => window.writes.map(file => file.path))).toEqual([expect.stringMatching(/auto-backup/)])
})

test('恢复文件选择器打开时不轮换自动包，操作取消后正常重试', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(backupDesktop)
  await seed(page, 1, 90)
  await page.evaluate(() => {
    window.newWorldDesktop.openBackup = () => new Promise(resolve => { window.closePicker = () => resolve(null) })
  })
  await action(page, '从备份恢复…').click()
  await expect.poll(() => page.evaluate(() => typeof window.closePicker)).toBe('function')
  await page.clock.fastForward(21_000)
  await page.evaluate(() => window.closePicker())
  await expect(action(page, '从备份恢复…')).toBeEnabled()
  await page.evaluate(() => window.tray({ type: 'backup' }))
  await expect.poll(() => page.evaluate(() => window.writes.map(file => file.path))).toEqual([expect.stringMatching(/^New-World-backup-/)])
  await page.clock.fastForward(600_000)
  await expect.poll(() => page.evaluate(() => window.writes[1]?.path)).toMatch(/auto-backup/)
})

test('桌面设置失联时隐藏过期计划和加密状态，只保留体检，放回后可重读 @webkit', async ({ page }) => {
  await page.addInitScript(backupDesktop)
  await enter(page)
  const section = panel(page)
  const password = section.getByRole('radio', { name: '用密码加密' })
  await expect(password).toBeChecked()
  await page.evaluate(() => {
    const desktop = window.newWorldDesktop
    window.originalPlan = desktop.getBackupState
    desktop.getBackupState = async () => { throw new Error('fixture lost settings') }
    window.dispatchEvent(new Event('new-world:backup-change'))
  })
  await expect(section.getByRole('alert')).toContainText('fixture lost settings')
  await expect(section.locator('input:checked')).toHaveCount(0)
  await expect(section).not.toContainText('/synthetic')
  await expect(action(page, '立即备份')).toBeDisabled()
  await expect(action(page, '从备份恢复…')).toBeDisabled()
  await expect(action(page, '备份体检…')).toBeEnabled()
  await page.evaluate(() => { window.newWorldDesktop.getBackupState = window.originalPlan })
  await action(page, '重新读取备份设置').click()
  await expect(section.getByRole('alert')).toHaveCount(0)
  await expect(password).toBeChecked()
  await expect(section).toContainText('/synthetic')
  await expect(action(page, '立即备份')).toBeEnabled()
  await expect(action(page, '从备份恢复…')).toBeEnabled()
  expect(await page.evaluate(() => window.writes)).toEqual([])
})

test('全库读取的最后一条请求成功后事务中断，不能向桌面报告成功或启动轮换 @firefox', async ({ page }) => {
  await page.addInitScript(backupDesktop)
  await seed(page, 2, 510)
  const before = await inspectChapters(page)
  await page.evaluate(() => {
    const all = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      const request = all.apply(this, args)
      const tx = this.transaction
      if (this.name === 'taskAttachments' && tx.mode === 'readonly' && tx.objectStoreNames.contains('chapters')) {
        request.addEventListener('success', () => {
          tx.abort()
          window.abortedRead = true
        }, { once: true })
      }
      return request
    }
    window.allowRead = () => { IDBObjectStore.prototype.getAll = all }
  })
  await action(page, '立即备份').click()
  await expect.poll(() => page.evaluate(() => window.abortedRead)).toBe(true)
  await expect(action(page, '立即备份')).toBeEnabled()
  expect(await page.evaluate(() => window.writes)).toEqual([])
  await expect(panel(page).getByRole('alert')).toContainText('书库操作已中断')
  expect(await inspectChapters(page)).toEqual(before)
  await page.evaluate(() => window.allowRead())
  await action(page, '立即备份').click()
  await expect.poll(() => page.evaluate(() => window.writes.map(item => item.checked))).toEqual([true])
})

test('试恢复回读的最后一条请求返回后事务中止，交接单不得写通过 @firefox @webkit', async ({ page }, info) => {
  await seed(page, 1, 270)
  const path = info.outputPath('trial-read.zip')
  await save(page, path)
  await seed(page, 2, 750)
  const before = await inspectChapters(page)
  await choose(page, '备份体检…', path)
  const check = page.getByRole('dialog', { name: '备份体检与交接单' })
  await expect(check).toContainText('尚未进行实际试恢复')
  await page.evaluate(() => {
    const all = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      const request = all.apply(this, args)
      const tx = this.transaction
      if (tx.db.name.startsWith('new-world-restore-trial-') && tx.mode === 'readonly'
          && this.name === tx.objectStoreNames[tx.objectStoreNames.length - 1]) {
        request.addEventListener('success', () => {
          tx.abort()
          window.interruptedTrial = true
        }, { once: true })
        IDBObjectStore.prototype.getAll = all
      }
      return request
    }
  })
  const run = check.getByRole('button', { name: '在临时空库试恢复' })
  await run.click()
  await expect.poll(() => page.evaluate(() => window.interruptedTrial)).toBe(true)
  await expect(run).toBeEnabled()
  await expect(check.getByRole('status')).toContainText('试恢复或清理未完成')
  await expect(check.getByRole('alert')).toContainText('书库操作已中断')
  const download = page.waitForEvent('download')
  await check.getByRole('button', { name: '保存交接单' }).click()
  const text = await readFile(await (await download).path(), 'utf8')
  expect(text).toContain('试恢复或清理未完成')
  expect(text).not.toContain('试恢复通过')
  expect(await inspectChapters(page)).toEqual(before)
  await run.click()
  await expect(check.getByRole('status')).toContainText('已回读全部记录并删除临时库')
})

for (const store of ['copies', 'blocks']) {
  test('保护副本回读事务中止时停止替换书库，允许重新保护 ' + store + ' @firefox', async ({ page }, info) => {
    await seed(page, 1, 270)
    const path = info.outputPath('safety-read.zip')
    await save(page, path)
    await seed(page, 2, 750)
    const before = await inspectChapters(page)
    await choose(page, '从备份恢复…', path)
    const dialog = page.getByRole('dialog', { name: '从备份恢复' })
    await expect(dialog).toBeVisible()
    await page.evaluate(store => {
      const method = store === 'copies' ? 'getAll' : 'get'
      const read = IDBObjectStore.prototype[method]
      IDBObjectStore.prototype[method] = function (...args) {
        const request = read.apply(this, args)
        const tx = this.transaction
        if (tx.db.name === 'new-world-restore-safety' && tx.mode === 'readonly' && this.name === store) {
          request.addEventListener('success', () => {
            tx.abort()
            sessionStorage.setItem('safety-aborted', store)
          }, { once: true })
          IDBObjectStore.prototype[method] = read
        }
        return request
      }
    }, store)
    const replace = dialog.getByRole('button', { name: '替换当前书库' })
    await replace.click()
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('safety-aborted'))).toBe(store)
    await expect(dialog.getByRole('alert')).toContainText('无法保存或验证保护副本，未替换当前书库')
    expect(await inspectChapters(page)).toEqual(before)
    await replace.click()
    await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
    expect(await inspectChapters(page)).toHaveLength(1)
  })
}

test('空库的桌面恢复前包仍须验证和落盘，但不能挤掉已有保护副本 @firefox', async ({ page, browser }, info) => {
  await seed(page, 2, 390)
  const path = info.outputPath('source.zip')
  await save(page, path)
  const bytes = Array.from(await readFile(path))
  const expected = await inspectChapters(page)
  const context = await pastFirstVisit(await withoutRelease(await browser.newContext({ locale: 'zh-CN' })))
  try {
    await context.addInitScript(backupDesktop)
    const target = await context.newPage()
    await enter(target)
    await target.evaluate(data => {
      window.newWorldDesktop.openBackup = async () => ({ bytes: Uint8Array.from(data) })
      window.newWorldDesktop.reloadForLanguage = async () => {}
      window.rejectSafety = true
    }, bytes)
    await action(target, '从备份恢复…').click()
    const replace = target.getByRole('button', { name: '替换当前书库' })
    await replace.click()
    await expect(target.getByRole('dialog').getByRole('alert')).toContainText('protected-full')
    expect(await inspectChapters(target)).toEqual([])
    await target.evaluate(() => { window.rejectSafety = false })
    await replace.click()
    await expect(target.locator('.backup-state')).toContainText('已恢复')
    expect(await inspectChapters(target)).toEqual(expected)
    const copy = await target.evaluate(() => window.writes[0])
    expect(copy.path).toContain('-before-restore-')
    expect(copy.checked).toBe(true)
    expect(copy.rotate).toBe(false)
    expect(copy.bytes[6] & 1).toBe(1)
  } finally { await context.close() }
})
