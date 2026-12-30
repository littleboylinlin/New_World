import { expect, test } from './app-test.mjs'
import { editorAction, saveNow } from './editor-helpers.mjs'
import { chapterText, newWritingNovel } from './writing-motion-helpers.mjs'

const older = '潮水从海面慢慢退去。'.repeat(24)
const recent = '新版'
const dialog = page => page.locator('dialog.revision-dialog')
const restore = page => dialog(page).getByRole('button', { name: '恢复此版本' }).click()

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await newWritingNovel(page, '历史恢复并发检查')
  for (const text of [older, recent]) {
    await chapterText(page).fill(text)
    await saveNow(page)
    await expect(page.locator('.save-status')).toHaveText('已保存')
  }
  await expect(page.locator('.word-total')).toHaveText('全书 2 字')
  await editorAction(page, '历史版本')
  await expect(dialog(page).locator('.revision-preview-text')).toHaveText(older)
})

test('恢复后继续输入，延迟返回的字数统计不能丢弃正文或重置保存状态', async ({ page }) => {
  await page.evaluate(() => {
    const Worker = window.Worker
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args)
        if (args[1]?.name !== 'count-worker') return
        window.Worker = Worker
        this.addEventListener('message', event => {
          if (!Array.isArray(event.data)) return
          event.stopImmediatePropagation()
          window.releaseCount = () => this.onmessage(event)
        })
      }
    }
  })
  await restore(page)
  await expect.poll(() => page.evaluate(() => typeof window.releaseCount)).toBe('function')
  // A slow count used to leave the close button active on top of the old editor.
  await page.evaluate(() => document.querySelector('dialog.revision-dialog[open] .close')?.click())
  await expect(dialog(page)).toBeHidden()
  const typed = '恢复后刚写下的独有内容'
  await chapterText(page).fill(typed)
  await page.evaluate(() => window.releaseCount())
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await expect(chapterText(page)).toHaveText(typed)
  await page.reload()
  await expect(chapterText(page)).toHaveText(typed)
})

async function holdCommit(page) {
  // Keep the real strict IndexedDB write and backup. Delay only the notification
  // to the editor, so the test controls the small window before the UI catches up.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args)
      const tx = this.transaction
      if (this.name === 'chapters' && tx.objectStoreNames.contains('aiBaselines')) {
        IDBObjectStore.prototype.put = put
        const done = tx.oncomplete
        tx.oncomplete = event => { window.releaseRestore = () => done.call(tx, event) }
      }
      return request
    }
  })
  await restore(page)
  await expect.poll(() => page.evaluate(() => typeof window.releaseRestore)).toBe('function')
}

test('恢复事务尚未返回时关闭图标和 Esc 都不会提前把焦点交回正文 @webkit @firefox', async ({ page }) => {
  await holdCommit(page)
  const close = dialog(page).locator('.close')
  expect(await close.isDisabled()).toBe(true)
  await close.evaluate(button => button.click())
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeVisible()
  await page.evaluate(() => window.releaseRestore())
  await expect(dialog(page)).toBeHidden()
  await expect(chapterText(page)).toHaveText(older)
  await expect(page.locator('.word-total')).toHaveText('全书 ' + older.length + ' 字')
})

test('恢复提交后字数重算失败不阻止显示已落盘的正文和原有备份', async ({ page }) => {
  await page.evaluate(() => {
    const Worker = window.Worker
    window.Worker = class extends Worker {
      constructor(...args) {
        if (args[1]?.name === 'count-worker') throw new Error('offline')
        super(...args)
      }
    }
    const getAll = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'chapters') {
        window.failedCount = true
        throw new Error('Counting unavailable')
      }
      return getAll.apply(this, args)
    }
  })
  await restore(page)
  await expect.poll(() => page.evaluate(() => window.failedCount)).toBe(true)
  await expect(dialog(page)).toBeHidden()
  await expect(chapterText(page)).toHaveText(older)
  await expect(page.locator('.word-total')).toHaveText('全书 ' + older.length + ' 字')
  await editorAction(page, '历史版本')
  await expect(dialog(page).locator('.revision-preview-text')).toHaveText(recent)
})

test('换页后恢复事务才返回，关闭旧对话框并保留新页面', async ({ page }) => {
  await holdCommit(page)
  await page.evaluate(() => { location.hash = '#/' })
  await expect(page.locator('.writing-stats')).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  await page.evaluate(() => window.releaseRestore())
  await expect(page.locator('.stat-total .stat-value')).toHaveText(String(older.length))
  await expect(page.locator('.editor-shell')).toHaveCount(0)
})

test('提交回调到达前若编辑器又收到输入，保留正文并能另存独立版本', async ({ page }) => {
  const url = page.url()
  const typed = '恢复期间迟到的输入'
  await holdCommit(page)
  await page.evaluate(text => {
    const body = document.querySelector('.editor-paper .novel-body')
    body.editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
    window.releaseRestore()
  }, typed)
  await expect(dialog(page)).toBeHidden()
  await expect(chapterText(page)).toHaveText(typed)
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'failed')
  await expect(page.locator('.save-failure-actions')).toBeVisible()
  await editorAction(page, '另存为独立版本')
  await page.getByRole('button', { name: '保存独立版本' }).click()
  await expect(page).not.toHaveURL(url)
  await page.reload()
  await expect(chapterText(page)).toHaveText(typed)
  await page.goto(url)
  await expect(chapterText(page)).toHaveText(older)
})

test('恢复事务中止会解锁对话框，Esc 可以关闭且旧稿仍在', async ({ page }) => {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args)
      const tx = this.transaction
      if (this.name === 'chapters' && tx.objectStoreNames.contains('aiBaselines')) {
        IDBObjectStore.prototype.put = put
        request.addEventListener('success', () => tx.abort())
      }
      return request
    }
  })
  await restore(page)
  await expect(dialog(page).getByRole('alert')).toBeVisible()
  await expect(dialog(page).locator('.close')).toBeEnabled()
  await expect(dialog(page).getByRole('button', { name: '恢复此版本' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()
  await page.reload()
  await expect(chapterText(page)).toHaveText(recent)
})
