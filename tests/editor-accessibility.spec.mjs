import { expect, test } from './app-test.mjs'
import { chapterTitles, moveChapter } from './editor-helpers.mjs'
import { chapterText, newWritingNovel } from './writing-motion-helpers.mjs'

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.goto('/')
  await newWritingNovel(page, '风港')
})

test('静止工具栏的小字在各主题达到 4.5:1，保存状态不只依赖颜色 @webkit', async ({ page }, info) => {
  const status = page.locator('.save-status')
  await page.mouse.move(600, 500)
  const toolbar = page.locator('.editor-toolbar')
  for (const theme of ['light', 'beige', 'soft-paper', 'dark']) {
    await page.locator('html').evaluate((node, value) => { node.dataset.theme = value }, theme)
    const rows = await toolbar.evaluate((toolbar) => {
      // Let the engine resolve color-mix(), light-dark() and the user's palette.
      const context = document.createElement('canvas').getContext('2d')
      function luminance(color) {
        context.clearRect(0, 0, 1, 1)
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
        const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, (byte) => {
          const c = byte / 255
          return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4
        })
        return r * .2126 + g * .7152 + b * .0722
      }
      const background = luminance(getComputedStyle(toolbar).backgroundColor)
      return [...toolbar.querySelectorAll('.work-name, .chapter-name, .save-status, .word-count, .editor-select:not(:disabled)')].map((node) => {
        const text = luminance(getComputedStyle(node).color)
        const ratio = (Math.max(text, background) + .05) / (Math.min(text, background) + .05)
        let opacity = 1
        for (let element = node; element !== toolbar; element = element.parentElement) opacity *= Number(getComputedStyle(element).opacity)
        return { name: node.className, opacity, ratio }
      })
    })
    expect(rows.length).toBeGreaterThanOrEqual(4)
    for (const row of rows) {
      expect(row.opacity, theme + ' ' + row.name).toBe(1)
      expect(row.ratio, theme + ' ' + row.name).toBeGreaterThanOrEqual(4.5)
    }
  }
  await expect(status).toHaveAttribute('role', 'status')
  await expect(status).toHaveAccessibleName('保存状态')
  await expect(status).toHaveAttribute('data-state', 'saved')
  await status.evaluate((node) => {
    window.states = []
    new MutationObserver(() => window.states.push(node.dataset.state)).observe(node, { attributeFilter: ['data-state'] })
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'chapters') {
        IDBObjectStore.prototype.put = put
        throw new DOMException('fixture', 'QuotaExceededError')
      }
      return put.call(this, ...args)
    }
  })
  await chapterText(page).fill('夜归。')
  await expect(status).toHaveText('未保存 · 失败')
  await expect(status).toHaveAttribute('data-state', 'failed')
  await page.screenshot({ path: info.outputPath('failed-dark.png') })
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(status).toHaveText('已保存')
  await expect(status).toHaveAttribute('data-state', 'saved')
  expect(await page.evaluate(() => window.states)).toEqual(['unsaved', 'saving', 'failed', 'saving', 'saved'])
  await page.getByRole('button', { name: '专注写作' }).click()
  await chapterText(page).click()
  await expect(page.locator('.focus-writing .toolbar-row')).toHaveCSS('opacity', '1')
  await expect(status).toBeVisible()
})

test('章节列表只包含列表项，键盘重排后仍播报操作提示 @webkit', async ({ page }) => {
  const list = page.getByRole('list', { name: '章节', exact: true })
  await expect(list.locator(':scope > :not(li)')).toHaveCount(0)
  await page.getByRole('button', { name: '新建章节', exact: true }).click()
  const chapter = page.getByRole('textbox', { name: '章节名' })
  await chapter.fill('第二章')
  await chapter.press('Enter')
  const jump = list.getByRole('button', { name: '第二章', exact: true })
  await expect(jump).toHaveAccessibleDescription(/F2/)
  await moveChapter(page, '第二章', 'up')
  await expect.poll(() => chapterTitles(page)).toEqual(['第二章', '第一章'])
  await expect(list.locator(':scope > :not(li)')).toHaveCount(0)
  await expect(page.locator('#chapter-reorder-hint')).toHaveCount(1)
  await expect(page.locator('.chapter-navigation > p[aria-live="polite"]')).toHaveText('「第二章」已移到第 1 位')
  await expect(jump).toBeFocused()
  await expect(jump).toHaveAccessibleDescription(/Alt/)
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menuitem', { name: /重命名章节/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(jump).toBeFocused()
  await page.keyboard.press('F2')
  await expect(page.getByRole('textbox', { name: '章节名' })).toHaveValue('第二章')
})
