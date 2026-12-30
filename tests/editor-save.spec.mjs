import { test, expect } from './app-test.mjs'
import { chapterText, newWritingNovel } from './writing-motion-helpers.mjs'
import { saveNow } from './editor-helpers.mjs'

// Read a committed revision through a fresh connection. A status change alone isn't a recovery point.
function stored(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('new-world-library')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const records = db.transaction('chapters').objectStore('chapters').getAll()
      records.onerror = () => reject(records.error)
      records.onsuccess = () => {
        const [{ content, revision }] = records.result
        resolve({ text: content.content[0].content?.[0].text ?? '', revision })
      }
      db.close()
    }
  }))
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await newWritingNovel(page, '写作检查点')
  await chapterText(page).click()
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 1000))
})

test('不停笔时每五秒提交一份可重开的正文，停笔后仍在 500 ms 保存 @webkit @firefox', async ({ page }) => {
  let text = ''
  for (let revision = 1; revision <= 3; revision++) {
    for (let i = 0; i < 20; i++) {
      await page.keyboard.insertText('x')
      text += 'x'
      await page.clock.fastForward(250)
    }
    await expect.poll(() => stored(page)).toEqual({ text, revision })
  }
  await page.keyboard.insertText('完')
  await page.clock.runFor(499)
  expect(await stored(page)).toEqual({ text, revision: 3 })
  await page.clock.runFor(1)
  await expect.poll(() => stored(page)).toEqual({ text: text + '完', revision: 4 })
  await page.reload()
  await expect(chapterText(page)).toHaveText(text + '完')
})

test('输入法组合越过检查点及切窗，不写入拼音，确认候选后补存', async ({ page, context }) => {
  const cdp = await context.newCDPSession(page)
  try {
    await page.keyboard.insertText('开始')
    await cdp.send('Input.imeSetComposition', { text: 'dengta', selectionStart: 6, selectionEnd: 6 })
    await page.clock.fastForward(6500)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    expect(await chapterText(page).evaluate((node) => node.editor.view.composing)).toBe(true)
    expect(await stored(page)).toEqual({ text: '', revision: 0 })
    await cdp.send('Input.insertText', { text: '灯塔' })
    await page.clock.runFor(50)
    await expect.poll(() => stored(page)).toEqual({ text: '开始灯塔', revision: 1 })
    await expect(page.locator('.save-status')).toHaveText('已保存')
  } finally { await cdp.detach() }
})

test('切窗、切后台及离页时立即保存，正在提交时的新输入和手动保存按顺序写入 @webkit', async ({ page }) => {
  await chapterText(page).evaluate((node) => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      const result = put.apply(this, args)
      if (this.name === 'chapters') {
        IDBObjectStore.prototype.put = put
        node.editor.commands.insertContent('乙')
        window.dispatchEvent(new PageTransitionEvent('pagehide'))
      }
      return result
    }
  })
  await page.keyboard.insertText('甲')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect.poll(() => stored(page)).toEqual({ text: '甲乙', revision: 2 })
  await page.keyboard.insertText('丙')
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.hidden
  })
  await saveNow(page)
  await page.clock.fastForward(6000)
  await expect.poll(() => stored(page)).toEqual({ text: '甲乙丙', revision: 3 })
  await expect(page.locator('.save-status')).toHaveText('已保存')
})

test('中止测试标签进程后可从最后一次定期提交恢复，未提交的尾部不冒充已保存', async ({ page, context }) => {
  const url = page.url()
  const cdp = await context.newCDPSession(page)
  for (const letter of 'abcdefghijklmnopqrst') {
    await page.keyboard.insertText(letter)
    await page.clock.fastForward(250)
  }
  await expect.poll(() => stored(page)).toEqual({ text: 'abcdefghijklmnopqrst', revision: 1 })
  await page.keyboard.insertText('后续')
  await expect(page.locator('.save-status')).toHaveText('未保存')
  const crashed = page.waitForEvent('crash')
  void cdp.send('Page.crash').catch(() => {}) // A crashed renderer cannot acknowledge the command.
  await crashed
  const reopened = await context.newPage()
  await reopened.goto(url)
  await expect(chapterText(reopened)).toHaveText('abcdefghijklmnopqrst')
  await expect(reopened.locator('.save-status')).toHaveText('已保存')
})

test('多轮连续组字不延后已到期的检查点，候选切换期间没有中间稿 @webkit', async ({ page }) => {
  const text = chapterText(page)
  for (let i = 0; i < 13; i++) {
    await text.dispatchEvent('compositionstart')
    await text.evaluate((node) => node.editor.commands.insertContent('字'))
    await page.clock.fastForward(350)
    if (i === 12) expect(await stored(page)).toEqual({ text: '', revision: 0 })
    await text.dispatchEvent('compositionend', { data: '字' })
    await page.clock.runFor(50)
  }
  await expect.poll(() => stored(page)).toEqual({ text: '字'.repeat(13), revision: 1 })
})

test('恢复同修订号的另一份正文时，旧标签页的定期提交不得覆盖它 @webkit @firefox', async ({ page }) => {
  // Simulate restoring a branched backup in another tab while this tab still has revision 0.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('new-world-library')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('chapters', 'readwrite')
      const store = tx.objectStore('chapters')
      const records = store.getAll()
      records.onsuccess = () => {
        const [chapter] = records.result
        chapter.content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '恢复版本' }] }] }
        store.put(chapter)
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      db.close()
    }
  }))
  await page.keyboard.insertText('尚未保存的本地文字')
  await page.clock.runFor(500)
  await expect(page.getByRole('alert')).toContainText('已在其他页面更新')
  await expect(page.getByRole('button', { name: '导出本章', exact: true })).toBeVisible()
  await expect(chapterText(page)).toHaveText('尚未保存的本地文字')
  expect(await stored(page)).toEqual({ text: '恢复版本', revision: 0 })
})
