import { test, expect } from './app-test.mjs'
import { seedBrief } from './brief-fixture.mjs'

const manuscript = page => page.locator('.editor-paper .novel-body').first()
const panel = page => page.locator('.chapter-brief')
const dialog = page => page.getByRole('dialog', { name: '章序与线索表' })

async function start(page) {
  await page.goto('/')
  await expect(page.locator('.heat-cell.today')).toBeAttached()
  const data = await page.evaluate(seedBrief)
  await page.goto('/' + data.middle)
  await expect(manuscript(page)).toHaveText(data.current)
  if (!await panel(page).isVisible()) await page.locator('.nav-toggle').click()
  return data
}

async function open(page) {
  await panel(page).locator('summary').click()
  await expect(panel(page).locator('.brief-current')).toBeVisible()
}

async function map(page) {
  await panel(page).getByRole('button', { name: '章序与线索表' }).click()
  await expect(dialog(page)).toBeVisible()
}

async function change(page, data, action) {
  await page.evaluate(async ({ data, action }) => {
    const { work, editionId, chapters } = data
    const key = [work.library, work.bookId, editionId]
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('new-world-library')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction(['editions', 'chapters', 'tasks', 'foreshadowing', 'storyBoards'], 'readwrite')
    if (action === 'replace') {
      // A restore can replace the chapter content without changing order, IDs or revision numbers.
      for (const { id } of chapters.slice(0, 2)) {
        const store = tx.objectStore('chapters')
        const request = store.get([...key, id])
        request.onsuccess = () => {
          const row = request.result
          row.content.content[0].content[0].text = 'OTHER BRANCH'
          store.put(row)
        }
      }
    } else if (action === 'reorder' || action === 'delete') {
      if (action === 'delete') tx.objectStore('chapters').delete([...key, chapters[0].id])
      const store = tx.objectStore('editions')
      const request = store.get(key)
      request.onsuccess = () => {
        const row = request.result
        row.chapters = action === 'delete' ? chapters.slice(1) : [chapters[1], chapters[0], chapters[2]]
        store.put(row)
      }
    } else if (action === 'prior' || action === 'attachment') {
      const store = tx.objectStore('chapters')
      const request = store.get([...key, chapters[0].id])
      request.onsuccess = () => {
        const row = request.result
        if (action === 'prior') row.content.content[0].content[0].text = 'DIFFERENT ENDING'
        else row.content.content.push({ type: 'image', attrs: { alt: 'FUTURE reveal.png', src: 'private.png' } })
        store.put(row)
      }
    } else if (action === 'long') {
      const store = tx.objectStore('chapters')
      const request = store.get([...key, chapters[0].id])
      request.onsuccess = () => {
        const row = request.result
        row.content.content[0].content[0].text = '一封很长的信。'.repeat(18000)
        store.put(row)
      }
    } else if (action === 'moveClue' || action === 'sameRevClue') {
      const store = tx.objectStore('foreshadowing')
      const request = store.getAll()
      request.onsuccess = () => {
        const row = request.result.find(item => item.setups[0].chapter.chapterId === chapters[0].id)
        row.setups = row.payoffs
        if (action !== 'sameRevClue') row.revision = crypto.randomUUID()
        store.put(row)
      }
    } else if (action === 'moveCard' || action === 'sameRevCard') {
      const store = tx.objectStore('storyBoards')
      const request = store.get([work.library, work.bookId])
      request.onsuccess = () => {
        const row = request.result
        const card = row.scene.nodes.find(item => item.id === data.cardId)
        card.states = card.states.filter(state => state.chapterId === chapters[2].id)
        if (action !== 'sameRevCard') row.revision = crypto.randomUUID()
        store.put(row)
      }
    } else if (action === 'moveTask' || action === 'badAnchor') {
      const store = tx.objectStore('tasks')
      const request = store.getAll()
      request.onsuccess = () => {
        const task = request.result.find(row => row.title === data.task)
        if (action === 'moveTask') {
          task.link.chapterId = chapters[2].id
          delete task.link.position
          task.revision++
        } else {
          // Same hash and same quote, but this endpoint is outside the paragraph.
          task.link.position.from = 0
        }
        store.put(task)
      }
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  }, { data, action })
}

test('同编号同修订的恢复稿不得与旧窗口本章拼成简报 @webkit', async ({ page }) => {
  const data = await start(page)
  await change(page, data, 'replace')
  await panel(page).locator('summary').click()
  await expect(panel(page).getByRole('alert')).toContainText('目录已变化')
  await expect(panel(page)).not.toContainText('OTHER BRANCH')
  await expect(manuscript(page)).toHaveText(data.current)
})

test('线索表打开期间另一窗口重排章节，关闭后不能保留已移到后文的上章结尾 @webkit', async ({ page }) => {
  const data = await start(page)
  await open(page)
  await expect(panel(page)).toContainText(data.firstLine)
  await map(page)
  await change(page, data, 'reorder')
  await dialog(page).evaluate(node => {
    window.dispatchEvent(new Event('focus'))
    node.close()
  })
  await expect(panel(page).getByRole('alert')).toContainText('目录已变化')
  await expect(panel(page)).not.toContainText(data.firstLine)
  await expect(manuscript(page)).toHaveText(data.current)
})

test('正文保存期间目录重排，线索表跳转在挂载目标前重新验证 @webkit', async ({ page }) => {
  const data = await start(page)
  await change(page, data, 'long')
  await open(page)
  await map(page)
  const action = dialog(page).getByRole('button', { name: /伏笔 1 · 埋设/ })
  await action.evaluate((button, { work, editionId, chapters }) => {
    const node = document.querySelector('.editor-paper .novel-body')
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'chapters') {
        IDBObjectStore.prototype.put = put
        // The original check succeeded. Queue a conflicting order while the jump drains edits.
        const tx = this.transaction.db.transaction('editions', 'readwrite')
        const store = tx.objectStore('editions')
        const request = store.get([work.library, work.bookId, editionId])
        request.onsuccess = () => {
          const row = request.result
          row.chapters = [chapters[1], chapters[0], chapters[2]]
          store.put(row)
        }
      }
      return put.apply(this, args)
    }
    node.editor.commands.insertContent('改稿中')
    button.click()
  }, data)
  await expect(panel(page).getByRole('alert')).toContainText('目录已变化')
  await expect(manuscript(page)).toContainText('改稿中')
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await page.reload()
  await expect(manuscript(page)).toContainText('改稿中')
})

test('核对原文位置不把段落外的偏移强行挪到段内', async ({ page }) => {
  const data = await start(page)
  await change(page, data, 'badAnchor')
  await open(page)
  await panel(page).getByRole('button', { name: '核对原文位置' }).click()
  await expect(manuscript(page)).toHaveText(data.firstLine)
  await expect(page.getByText(/正文已变化，原位置可能失效/)).toBeVisible()
  expect(await page.evaluate(() => getSelection().toString())).toBe('')
})

test('保存失败后简报保留未存的正文片段，线索表不会切走本章 @webkit', async ({ page }, info) => {
  await start(page)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    window.attempts = 0
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'chapters') {
        window.attempts++
        throw new DOMException('fixture', 'QuotaExceededError')
      }
      return put.apply(this, args)
    }
    window.unblock = () => { IDBObjectStore.prototype.put = put }
  })
  const text = manuscript(page)
  const local = '只在本地编辑器中的一行。'
  await text.fill(local)
  await page.keyboard.press('ControlOrMeta+s')
  const status = page.locator('.save-status')
  await expect(status).toHaveText('未保存 · 失败')
  await open(page)
  await expect(panel(page)).toContainText(local)
  await map(page)
  const before = await page.evaluate(() => window.attempts)
  await dialog(page).getByRole('button', { name: /伏笔 1 · 埋设/ }).click()
  await expect.poll(() => page.evaluate(() => window.attempts)).toBeGreaterThan(before)
  await expect(status).toHaveText('未保存 · 失败')
  await expect(text).toHaveText(local)
  await expect(panel(page)).toContainText(local)
  await expect(page.locator('.save-failure-actions')).toBeInViewport({ ratio: .99 })
  await page.screenshot({ path: info.outputPath('brief-local-recovery.png') })
  await page.evaluate(() => window.unblock())
  await page.locator('.save-failure-actions').getByRole('button', { name: '重试' }).click()
  await expect(status).toHaveText('已保存')
  await page.reload()
  await expect(text).toHaveText(local)
})

test('最终核对目录时又开始打字，放弃跳转并保留新输入 @webkit', async ({ page }) => {
  await start(page)
  await open(page)
  await panel(page).getByRole('button', { name: '埋设 · 窗台的钥匙' }).evaluate(button => {
    const get = IDBObjectStore.prototype.get
    let loadedChapter = false
    IDBObjectStore.prototype.get = function (...args) {
      const request = get.apply(this, args)
      const names = this.transaction.objectStoreNames
      if (this.name === 'chapters' && names.length === 1) loadedChapter = true
      if (loadedChapter && this.name === 'editions' && names.contains('chapters')) {
        IDBObjectStore.prototype.get = get
        request.addEventListener('success', () => {
          document.querySelector('.editor-paper .novel-body').editor.commands.insertContent('继续写')
        })
      }
      return request
    }
    button.click()
  })
  await expect(manuscript(page)).toContainText('继续写')
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await page.reload()
  await expect(manuscript(page)).toContainText('继续写')
})

test('收到删章广播时立即关闭失效的线索表，保留本章并把键盘焦点交回简报 @webkit', async ({ page }) => {
  const data = await start(page)
  await open(page)
  await map(page)
  await change(page, data, 'delete')
  await page.evaluate(work => {
    const channel = new BroadcastChannel('new-world-story-settings')
    channel.postMessage(work)
    channel.close()
  }, data.work)
  await expect(dialog(page)).toHaveCount(0)
  await expect(panel(page).getByRole('alert')).toContainText('目录已变化')
  await expect(panel(page)).not.toContainText(data.firstLine)
  await expect(manuscript(page)).toHaveText(data.current)
  await expect(panel(page).locator('summary')).toBeFocused()
})

test('另一窗口把最后一处埋设移到后文，返回时收起失效的表并移除前文线索 @webkit', async ({ page }) => {
  const data = await start(page)
  await open(page)
  await map(page)
  const modal = dialog(page)
  await modal.getByRole('combobox', { name: '显示内容' }).selectOption('open')
  await expect(modal.getByRole('button', { name: /伏笔 1 · 埋设/ })).toBeVisible()
  await change(page, data, 'moveClue')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(modal).toHaveCount(0)
  await expect(panel(page).locator('.brief-current')).toBeVisible()
  await expect(panel(page)).not.toContainText('线索回看')
  await expect(panel(page)).toContainText(data.firstLine)
  await expect(panel(page).locator('summary')).toBeFocused()
})

test('跳转时重新核对表格里的伏笔，不打开另一窗口刚移除关联的章节', async ({ page }) => {
  const data = await start(page)
  await open(page)
  await map(page)
  await change(page, data, 'moveClue')
  await dialog(page).getByRole('button', { name: /伏笔 1 · 埋设/ }).click()
  await expect(panel(page).getByRole('alert')).toContainText('伏笔已在其他页面更改或删除')
  await expect(manuscript(page)).toHaveText(data.current)
  await panel(page).getByRole('button', { name: '重新读取' }).click()
  await expect(panel(page).locator('.brief-current')).toBeVisible()
  await expect(panel(page)).not.toContainText('线索回看')
})

test('待办已改为关联后文时不使用旧位置跳转', async ({ page }) => {
  const data = await start(page)
  await open(page)
  await change(page, data, 'moveTask')
  await panel(page).getByRole('button', { name: '核对原文位置' }).click()
  await expect(panel(page).getByRole('alert')).toContainText('数据已在其他窗口更新')
  await expect(manuscript(page)).toHaveText(data.current)
  await panel(page).getByRole('button', { name: '重新读取' }).click()
  await expect(panel(page).locator('.brief-current')).toBeVisible()
  await expect(panel(page).getByRole('button', { name: '核对原文位置' })).toHaveCount(0)
})

test('卡片只余后文状态时不从陈旧简报打开全书卡片', async ({ page }) => {
  const data = await start(page)
  await open(page)
  await change(page, data, 'moveCard')
  await page.evaluate(() => {
    window.opened = 0
    window.open = () => { window.opened++; return null }
  })
  await panel(page).getByRole('button', { name: '查看全书卡片' }).click()
  await expect(panel(page).getByRole('alert')).toContainText('画布已在另一个窗口更新')
  expect(await page.evaluate(() => window.opened)).toBe(0)
  await expect(manuscript(page)).toHaveText(data.current)
  await panel(page).getByRole('button', { name: '重新读取' }).click()
  await expect(panel(page).locator('.brief-current')).toBeVisible()
  await expect(panel(page)).not.toContainText('林岚')
})

test('只改上章但修订号相同，旧结尾不再引向已换稿的正文 @webkit', async ({ page }) => {
  const data = await start(page)
  await open(page)
  const prior = panel(page).locator('.brief-section').filter({ hasText: data.firstLine })
  await expect(prior).toBeVisible()
  await change(page, data, 'prior')
  await prior.getByRole('button').click()
  await expect(panel(page).getByRole('alert')).toContainText('目录已变化')
  await expect(manuscript(page)).toHaveText(data.current)
  await panel(page).getByRole('button', { name: '重新读取' }).click()
  await expect(panel(page)).toContainText('DIFFERENT ENDING')
})

test('上章结尾不把插图文件名当作正文自动显示', async ({ page }) => {
  const data = await start(page)
  await change(page, data, 'attachment')
  await open(page)
  await expect(panel(page)).toContainText(data.firstLine)
  expect(await panel(page).evaluate(node => node.outerHTML)).not.toMatch(/FUTURE|private\.png/)
})

test('同修订号的另一份设定或伏笔仍需逐条核对 @firefox', async ({ page }) => {
  const data = await start(page)
  await open(page)
  await change(page, data, 'sameRevClue')
  await panel(page).getByRole('button', { name: '埋设 · 窗台的钥匙' }).click()
  await expect(panel(page).getByRole('alert')).toContainText('伏笔已在其他页面更改或删除')
  await panel(page).getByRole('button', { name: '重新读取' }).click()
  await expect(panel(page)).toContainText('钥匙留在大衣口袋。')
  await change(page, data, 'sameRevCard')
  await page.evaluate(() => { window.open = () => { window.unexpectedStoryJump = true; return null } })
  await panel(page).getByRole('button', { name: '查看全书卡片' }).click()
  await expect(panel(page).getByRole('alert')).toContainText('画布已在另一个窗口更新')
  expect(await page.evaluate(() => !!window.unexpectedStoryJump)).toBe(false)
})
