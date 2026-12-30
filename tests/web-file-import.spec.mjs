import { readFile } from 'node:fs/promises'
import { test, expect, pastFirstVisit, withoutRelease } from './app-test.mjs'
import { chooseImportType } from './navigation-helpers.mjs'

const files = ['Afternoon', 'Evening', 'Midnight'].map((name, index) => ({
  name: name + '.txt', mimeType: 'text/plain',
  buffer: Buffer.from('Chapter ' + (index + 1) + '\nI can’t write today. I won’t stop.'),
}))

async function start(page, picked = files[0]) {
  await page.locator('input[type=file][accept*="newworld"]').setInputFiles(picked)
  await chooseImportType(page, 'original')
}

async function records(page, expected) {
  const actual = await page.evaluate(async () => {
    const result = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await result(indexedDB.open('new-world-library'))
    try {
      const tx = db.transaction(['books', 'files'])
      const [books, sources] = await Promise.all(['books', 'files'].map(name => result(tx.objectStore(name).getAll())))
      const content = {}
      for (const book of books) {
        const original = sources.find(file => file.library === book.library && file.id === book.id)
        content[book.originalName] = Array.from(new Uint8Array(await Blob.prototype.arrayBuffer.call(original.blob)))
      }
      return { books: books.length, files: sources.length, content }
    } finally { db.close() }
  })
  expect(actual).toEqual({
    books: expected.length, files: expected.length,
    content: Object.fromEntries(expected.map(file => [file.name, [...file.buffer]])),
  })
}

// Check this specific browser profile, independent of the app. WebKit versions
// may differ in their support for binary values in a temporary database.
async function supportsFiles(page) {
  return page.evaluate(async () => {
    const name = 'playwright-file-' + crypto.randomUUID()
    return new Promise(resolve => {
      const open = indexedDB.open(name, 1)
      let db
      function done(allowed) {
        db?.close()
        indexedDB.deleteDatabase(name)
        resolve(allowed)
      }
      open.onupgradeneeded = () => open.result.createObjectStore('samples')
      open.onerror = () => done(false)
      open.onsuccess = () => {
        db = open.result
        const tx = db.transaction('samples', 'readwrite', { durability: 'strict' })
        tx.oncomplete = () => done(true)
        tx.onabort = () => done(false)
        const add = tx.objectStore('samples').add(new File(['NW'], 'sample.txt'), 1)
        add.onerror = () => done(false)
      }
    })
  })
}

test('原件导入遵循实际二进制存储能力，WebKit 临时与持久化配置均有明确结果 @webkit', async ({ page, browser, browserName, baseURL }) => {
  await page.goto('/#/writing')
  const supported = await supportsFiles(page)
  console.log(browserName + ' temporary IndexedDB File support:', supported)
  await start(page)
  const progress = page.locator('.import-notice')
  if (supported) {
    await expect(progress).toContainText('已导入 1 部。')
    await records(page, [files[0]])
  } else {
    await expect(progress).toContainText('普通窗口')
    await expect(page.getByRole('button', { name: '导入', exact: true })).toBeEnabled()
    const retry = progress.getByRole('button', { name: '重试未完成文件' })
    await retry.click()
    await expect(retry).toBeEnabled()
    await expect(progress).not.toContainText('已导入 1 部')
    await records(page, [])
  }
  await page.reload()
  await expect(page.locator('.list-count')).toHaveText(supported ? '1 部' : '0 部')
  await records(page, supported ? [files[0]] : [])

  if (browserName === 'webkit') {
    // A fresh temporary persistent profile with an ASCII path for Linux WebKit.
    const profile = await browser.browserType().launchPersistentContext('', { baseURL, locale: 'en-US' })
    try {
      await pastFirstVisit(await withoutRelease(profile))
      const tab = await profile.newPage()
      await tab.goto('/#/writing')
      expect(await supportsFiles(tab)).toBe(true)
      await start(tab)
      await expect(tab.locator('.import-notice')).toHaveText(/Imported: 1\./)
      await tab.reload()
      await records(tab, [files[0]])
    } finally { await profile.close() }
  }
})

test('文件存储被拒绝时不接触书库，重新授权后只重试未完成文件', async ({ page }) => {
  await page.addInitScript(() => {
    window.denyProbe = true
    window.originalAdds = 0
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.transaction.db.name.startsWith('new-world-file-probe-') && window.denyProbe) {
        throw new DOMException('This profile refuses binary objects', 'UnknownError')
      }
      if (this.name === 'files') window.originalAdds++
      return add.apply(this, args)
    }
  })
  await page.goto('/#/writing')
  await start(page, files)
  const notice = page.locator('.import-notice')
  await expect(notice).toContainText('普通窗口')
  await records(page, [])
  expect(await page.evaluate(() => window.originalAdds)).toBe(0)
  await page.evaluate(() => { window.denyProbe = false })
  await notice.getByRole('button', { name: '重试未完成文件' }).click()
  await expect(notice).toContainText('已导入 3 部。')
  await records(page, files)
  expect(await page.evaluate(() => window.originalAdds)).toBe(3)
})

test('取消卡住的第二个文件后保留首个，重试期间迟到的读取不产生重复作品', async ({ page }) => {
  await page.addInitScript(() => {
    const read = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = function () {
      if (this.name !== 'Evening.txt' || window.releaseRead) return read.call(this)
      return new Promise(resolve => { window.releaseRead = () => resolve(read.call(this)) })
    }
  })
  await page.goto('/#/writing')
  await start(page, files)
  const progress = page.locator('.import-notice')
  await expect(progress).toContainText('正在导入 2 / 3')
  await expect.poll(() => page.evaluate(() => typeof window.releaseRead)).toBe('function')
  await progress.getByRole('button', { name: '取消剩余导入' }).click()
  await expect(progress).toContainText('还有 2 个文件')
  await expect(page.getByRole('button', { name: '导入', exact: true })).toBeEnabled()
  await records(page, [files[0]])
  await progress.getByRole('button', { name: '重试未完成文件' }).click()
  await page.evaluate(() => window.releaseRead())
  await expect(progress).toContainText('已导入 2 部。')
  await page.reload()
  await expect(page.locator('.book-card')).toHaveCount(3)
  await records(page, files)
})

test('写入原件时发生同步错误，原子回滚书名，重试和重复导入均核对原件 @firefox', async ({ page }) => {
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'files' && this.transaction.db.name === 'new-world-library' && !window.alreadyFailed) {
        window.alreadyFailed = true
        throw new DOMException('Simulated storage error', 'QuotaExceededError')
      }
      return add.apply(this, args)
    }
  })
  await page.goto('/#/writing')
  await start(page)
  const progress = page.locator('.import-notice')
  await expect(progress).toContainText('本地存储空间不足')
  await records(page, [])
  await progress.getByRole('button', { name: '重试未完成文件' }).click()
  await expect(progress).toContainText('已导入 1 部。')
  await start(page)
  await expect(progress).toContainText('跳过 1 部重复文件')
  await records(page, [files[0]])
})

test('浏览器漏发检测事务的完成事件，五秒超时后仍可重试', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => {
    const open = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = open.apply(this, args)
      if (this.name.startsWith('new-world-file-probe-') && args[1] === 'readwrite' && !window.blockedProbe) {
        tx.addEventListener('complete', event => {
          window.blockedProbe = true
          event.stopImmediatePropagation()
        })
      }
      return tx
    }
  })
  await page.goto('/#/writing')
  await start(page)
  await expect.poll(() => page.evaluate(() => window.blockedProbe)).toBe(true)
  await page.clock.fastForward(5000)
  const progress = page.locator('.import-notice')
  await expect(progress).toContainText('文件读写等待过久')
  await records(page, [])
  await progress.getByRole('button', { name: '重试未完成文件' }).click()
  await expect(progress).toContainText('已导入 1 部。')
  await records(page, [files[0]])
})

test('提交与取消竞争时检查书库记录，已提交的文件不再重试', async ({ page }) => {
  await page.addInitScript(() => {
    const open = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = open.apply(this, args)
      if (this.name === 'new-world-library' && args[1] === 'readwrite'
        && tx.objectStoreNames.contains('books') && tx.objectStoreNames.contains('files') && !window.missedCommit) {
        tx.addEventListener('complete', event => {
          window.missedCommit = true
          event.stopImmediatePropagation()
        })
      }
      return tx
    }
  })
  await page.goto('/#/writing')
  await start(page, files)
  await expect.poll(() => page.evaluate(() => window.missedCommit)).toBe(true)
  const progress = page.locator('.import-notice')
  await progress.getByRole('button', { name: '取消剩余导入' }).click()
  await expect(progress).toContainText('已确认保存 1 部，还有 2 个文件')
  await records(page, [files[0]])
  await progress.getByRole('button', { name: '重试未完成文件' }).click()
  await expect(progress).toContainText('已导入 2 部。')
  await records(page, files)
})

test('两个标签同时选择相同字节的原稿，只入库一次 @firefox', async ({ page, context }) => {
  const second = await context.newPage()
  await Promise.all([page.goto('/#/writing'), second.goto('/#/writing')])
  await Promise.all([start(page), start(second, { ...files[0], name: 'Backup.txt' })])
  const first = page.locator('.import-notice [role="status"]')
  const other = second.locator('.import-notice [role="status"]')
  await Promise.all([first, other].map(status => expect(status).toContainText('已导入')))
  const messages = await Promise.all([first.innerText(), other.innerText()])
  expect([...messages].sort()).toEqual(['已导入 0 部，跳过 1 部重复文件。', '已导入 1 部。'])
  const name = messages[0] === '已导入 1 部。' ? 'Afternoon.txt' : 'Backup.txt'
  await records(page, [{ ...files[0], name }])
})

test('保存结果无法核对时如实提示，恢复后重试能发现第一次已提交的唯一副本', async ({ page }) => {
  await page.addInitScript(() => {
    const open = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      if (this.name !== 'new-world-library' || !Array.isArray(args[0])
        || !args[0].includes('books') || !args[0].includes('files')) return open.apply(this, args)
      if (window.uncertain && !args[1]) throw new DOMException('Connection lost', 'InvalidStateError')
      const tx = open.apply(this, args)
      if (args[1] === 'readwrite' && !window.resume) {
        tx.addEventListener('complete', event => {
          window.uncertain = true
          event.stopImmediatePropagation()
        })
      }
      return tx
    }
  })
  await page.goto('/#/writing')
  await start(page)
  await expect.poll(() => page.evaluate(() => window.uncertain)).toBe(true)
  const progress = page.locator('.import-notice')
  await progress.getByRole('button', { name: '取消剩余导入' }).click()
  await expect(progress).toContainText('暂时无法确认保存结果')
  await expect(progress).not.toContainText('已导入 1 部')
  await page.evaluate(() => { window.uncertain = false; window.resume = true })
  await progress.getByRole('button', { name: '重试未完成文件' }).click()
  await expect(progress).toContainText('跳过 1 部重复文件')
  await expect(page.locator('.book-card')).toHaveCount(1)
  await records(page, [files[0]])
})

test('含二进制资源的 Schema 1 工程在存储受限时不写半本书，允许退出或重试 @webkit', async ({ page }) => {
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.transaction.db.name.startsWith('new-world-file-probe-') && window.refuse) {
        throw new DOMException('File storage denied', 'UnknownError')
      }
      return add.apply(this, args)
    }
  })
  await page.goto('/#/writing')
  const supported = await supportsFiles(page)
  if (supported) await page.evaluate(() => { window.refuse = true })
  const project = { name: 'sample.newworld', mimeType: 'application/zip', buffer: await readFile(new URL('../docs/examples/雾港.newworld', import.meta.url)) }
  const input = page.locator('input[type=file][accept*="newworld"]')
  await input.setInputFiles(project)
  const dialog = page.getByRole('dialog', { name: '导入工程预览' })
  const confirm = dialog.getByRole('button', { name: '确认导入' })
  await confirm.click()
  await expect(dialog.getByRole('alert')).toContainText('普通窗口')
  await expect(confirm).toBeEnabled()
  await records(page, [])
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toHaveCount(0)
  await records(page, [])
  if (supported) {
    await input.setInputFiles(project)
    await confirm.click()
    await expect(dialog.getByRole('alert')).toContainText('普通窗口')
    await page.evaluate(() => { window.refuse = false })
    await confirm.click()
    await expect(dialog).toHaveCount(0)
    await expect(page).toHaveURL(/#\/(original|reference)\/[\da-f-]{36}/)
    await page.goto('/#/writing')
    await expect(page.locator('.book-card')).toHaveCount(1)
  }
})
