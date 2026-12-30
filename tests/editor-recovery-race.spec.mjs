import { readFile } from 'node:fs/promises'
import { expect, test } from './app-test.mjs'
import { chapterHeading, chapterTitles, editorAction, moveChapter, saveNow, workAction } from './editor-helpers.mjs'
import { chapterText, newWritingNovel } from './writing-motion-helpers.mjs'

// Fail updates to the original chapter only. New editions still use add().
async function blockUpdates(page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'chapters') throw new DOMException('fixture', 'QuotaExceededError')
      return put.apply(this, args)
    }
    window.allowUpdates = () => { IDBObjectStore.prototype.put = put }
  })
}

async function retryAndReopen(page, text) {
  await page.evaluate(() => window.allowUpdates())
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await page.reload()
  await expect(chapterText(page)).toHaveText(text)
}

async function holdCopy(page) {
  await editorAction(page, '另存为独立版本')
  await page.getByRole('textbox', { name: '版本名' }).fill('已提交的副本')
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args)
      if (this.name === 'editions' && args[0].source === 'copy') {
        IDBObjectStore.prototype.add = add
        const tx = this.transaction
        const done = tx.oncomplete
        tx.oncomplete = event => { window.releaseCopy = () => done.call(tx, event) }
      }
      return request
    }
  })
  await page.getByRole('button', { name: '保存独立版本' }).click()
  await expect.poll(() => page.evaluate(() => typeof window.releaseCopy)).toBe('function')
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await newWritingNovel(page, '救稿时序检查')
})

test('另存独立版本提交时迟到的输入不属于副本，仍须保留并能重试 @webkit @firefox', async ({ page }) => {
  const url = page.url()
  await blockUpdates(page)
  await chapterText(page).fill('原有的本地草稿')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'failed')
  await holdCopy(page)
  await page.evaluate(() => {
    // Deliver a queued edit after IndexedDB has committed the copy, before
    // the editor receives its completion notification.
    const { editor } = document.querySelector('.editor-paper .novel-body')
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, '和迟到的输入')
    window.releaseCopy()
  })
  await expect(page.getByRole('dialog', { name: '另存为独立版本' })).toBeHidden()
  const latest = '原有的本地草稿和迟到的输入'
  await expect(chapterText(page)).toHaveText(latest)
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'failed')
  await expect(page).toHaveURL(url)
  await retryAndReopen(page, latest)
  await workAction(page, '已提交的副本', true)
  await expect(chapterText(page)).toHaveText('原有的本地草稿')
})

test('另存提交回调晚于版本切换，不得把新编辑器切回旧副本 @webkit', async ({ page }) => {
  const original = page.url()
  const initial = await chapterText(page).elementHandle()
  await editorAction(page, '另存为独立版本')
  await page.getByRole('button', { name: '保存独立版本' }).click()
  await expect(page).not.toHaveURL(original)
  await initial.waitForElementState('hidden')
  const target = page.url()
  await chapterText(page).fill('明确选择的另一个版本')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await page.goto(original)
  await expect(chapterText(page)).toHaveText('')
  await holdCopy(page)
  await page.evaluate(hash => { location.hash = hash }, new URL(target).hash)
  await expect(chapterText(page)).toHaveText('明确选择的另一个版本')
  await page.evaluate(() => window.releaseCopy())
  await expect(page).toHaveURL(target)
  await expect(chapterText(page)).toHaveText('明确选择的另一个版本')
})

test('章节重排因保存失败回滚后，仍能查看失败原因、导出或重试 @webkit', async ({ page }) => {
  await page.getByRole('button', { name: '新建章节' }).click()
  await page.getByRole('textbox', { name: '章节名' }).fill('第二章')
  await page.getByRole('button', { name: '创建章节' }).click()
  await expect(chapterHeading(page)).toHaveText('第二章')
  await blockUpdates(page)
  const text = '重排时仍未写入的文字'
  await chapterText(page).fill(text)
  await moveChapter(page, '第二章', 'up')
  await expect(page.locator('.save-status')).toHaveAttribute('data-state', 'failed')
  await expect.poll(() => chapterTitles(page)).toEqual(['第一章', '第二章'])
  await expect(page.getByRole('alert')).toContainText('本地存储空间不足')
  await expect(page.getByRole('button', { name: '导出本章', exact: true })).toBeVisible()
  await expect(chapterText(page)).toHaveText(text)
  await retryAndReopen(page, text)
  await expect(chapterHeading(page)).toHaveText('第二章')
})

test('旧标签另存已被替换的正文时先提示冲突，仍可导出眼前的章节并继续救稿 @webkit @firefox', async ({ page, context }, info) => {
  const url = page.url()
  const visible = '旧窗口仍然看得到的正文'
  const latest = '另一个窗口提交的正文'
  await chapterText(page).fill(visible)
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  const other = await context.newPage()
  await other.goto(url)
  await expect(chapterText(other)).toHaveText(visible)
  await chapterText(other).fill(latest)
  await saveNow(other)
  await expect(other.locator('.save-status')).toHaveText('已保存')
  await other.close()
  await page.bringToFront()
  await expect(chapterText(page)).toHaveText(visible)
  await editorAction(page, '另存为独立版本')
  const copy = page.getByRole('dialog', { name: '另存为独立版本' })
  await copy.getByRole('button', { name: '保存独立版本' }).click()
  await expect(copy.getByRole('alert')).toContainText('重新打开编辑稿')
  await expect(page).toHaveURL(url)
  await copy.getByRole('button', { name: '导出本章' }).click()
  const output = page.getByRole('dialog', { name: '导出编辑稿' })
  await expect(output.getByRole('region', { name: '导出预览' })).toContainText(visible)
  await expect(page.locator('dialog[open]')).toHaveCount(1)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    output.getByRole('button', { name: '开始导出' }).click(),
  ])
  const file = info.outputPath('visible-chapter.txt')
  await download.saveAs(file)
  const rescued = await readFile(file, 'utf8')
  expect(rescued).toContain(visible)
  expect(rescued).not.toContain(latest)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(chapterText(page)).toBeFocused()
  await expect(chapterText(page)).toHaveText(visible)
  await page.keyboard.press('End')
  await page.keyboard.insertText('再续')
  await saveNow(page)
  await expect(page.getByRole('alert')).toContainText('已在其他页面更新')
  await expect(chapterText(page)).toHaveText(visible + '再续')
  await editorAction(page, '另存为独立版本')
  await page.getByRole('button', { name: '保存独立版本' }).click()
  await expect(page).not.toHaveURL(url)
  await page.reload()
  await expect(chapterText(page)).toHaveText(visible + '再续')
  await page.goto(url)
  await expect(chapterText(page)).toHaveText(latest)
})

test('另一个窗口改变目录后，另存不得静默带入新章节或生成副本', async ({ page, context }) => {
  const other = await context.newPage()
  await other.goto(page.url())
  await other.getByRole('button', { name: '新建章节' }).click()
  await other.getByRole('textbox', { name: '章节名' }).fill('另一条分支')
  await other.getByRole('button', { name: '创建章节' }).click()
  await expect(chapterHeading(other)).toHaveText('另一条分支')
  await other.close()
  await page.bringToFront()
  await expect.poll(() => chapterTitles(page)).toEqual(['第一章'])
  await editorAction(page, '另存为独立版本')
  const copy = page.getByRole('dialog', { name: '另存为独立版本' })
  await copy.getByRole('button', { name: '保存独立版本' }).click()
  await expect(copy.getByRole('alert')).toContainText('重新打开编辑稿')
  await copy.getByRole('button', { name: '取消' }).click()
  await page.reload()
  await expect.poll(() => chapterTitles(page)).toEqual(['第一章', '另一条分支'])
  await page.locator('.work-name').click()
  await expect(page.getByRole('menuitem', { name: '切换版本' })).toHaveCount(0)
})
