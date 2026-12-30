import { test, expect } from './app-test.mjs'
import { startWork } from './navigation-helpers.mjs'
import { chapterHeading } from './editor-helpers.mjs'

test.use({ locale: 'en-US', viewport: { width: 1366, height: 768 } })

test('375px 英文目录保留当前章右边距，长章名与字数互不覆盖 @webkit', async ({ page }, info) => {
  await page.goto('/#/original')
  await startWork(page)
  await page.getByRole('textbox', { name: 'Work title' }).fill('Last light')
  await page.getByRole('button', { name: 'Create novel' }).click()
  for (const title of ['The night ferry', 'FUTURE hidden pier beyond the islands and the lighthouse']) {
    await page.getByRole('button', { name: 'New chapter', exact: true }).click()
    const field = page.getByRole('textbox', { name: 'Chapter title' })
    await field.fill(title)
    await field.press('Enter')
    await expect(chapterHeading(page)).toHaveText(title)
    await page.getByRole('textbox', { name: 'Chapter text', exact: true }).fill('Sea wind. '.repeat(520))
  }
  await expect(page.locator('.word-total')).toHaveText('Book: 2,080 words')
  await page.setViewportSize({ width: 375, height: 667 })
  await page.locator('.nav-toggle').click()
  const nav = page.locator('.chapter-navigation')
  await expect(nav).toBeVisible()
  await nav.getByRole('button', { name: 'New chapter', exact: true }).focus()
  await expect(nav.locator('.chapter-words')).toHaveText(['0', '1,040', '1,040'])
  await page.screenshot({ path: info.outputPath('directory.png'), animations: 'disabled' })
  const layout = await nav.evaluate((node) => {
    const edge = node.getBoundingClientRect().right
    return {
      overflow: node.scrollWidth - node.clientWidth,
      rows: [...node.querySelectorAll('.chapter-item')].map((row) => {
        const title = row.querySelector('.chapter-title').getBoundingClientRect()
        const count = row.querySelector('.chapter-words').getBoundingClientRect()
        return {
          inset: edge - row.getBoundingClientRect().right,
          countInset: edge - count.right,
          gap: count.left - title.right,
        }
      }),
    }
  })
  expect(layout.overflow).toBe(0)
  for (const row of layout.rows) {
    expect(row.inset).toBeGreaterThanOrEqual(9)
    expect(row.countInset).toBeGreaterThanOrEqual(18)
    expect(row.gap).toBeGreaterThanOrEqual(3)
  }
})

test('200% 字号下仍能读出保存提示并操作失败恢复按钮，专注模式文字保持清晰 @webkit', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/#/original')
  await startWork(page)
  await page.getByRole('textbox', { name: 'Work title' }).fill('The lights beyond the pier')
  await page.getByRole('button', { name: 'Create novel' }).click()
  const text = page.getByRole('textbox', { name: 'Chapter text', exact: true })
  const status = page.locator('.save-status')
  await page.getByRole('button', { name: 'Focus', exact: true }).click()
  await text.click()
  await page.mouse.move(650, 500)
  await expect(page.locator('.focus-writing .toolbar-text')).toHaveCSS('opacity', '1')
  await page.keyboard.press('Escape')
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
  const fits = () => status.evaluate((node) => {
    const row = node.closest('.toolbar-row')
    const bounds = row.getBoundingClientRect()
    const box = node.getBoundingClientRect()
    const line = node.parentElement.getBoundingClientRect()
    return {
      overflow: row.scrollWidth - row.clientWidth,
      complete: box.bottom <= bounds.bottom && box.left >= line.left && box.right <= line.right,
      page: document.documentElement.scrollWidth - innerWidth,
    }
  })
  const visible = { overflow: 0, complete: true, page: 0 }
  await page.setViewportSize({ width: 320, height: 667 })
  await expect.poll(fits).toEqual(visible)
  await status.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'chapters') {
        IDBObjectStore.prototype.put = put
        throw new DOMException('fixture', 'QuotaExceededError')
      }
      return put.apply(this, args)
    }
  })
  await text.fill('The star rose.')
  await expect(status).toHaveText('Unsaved · failed')
  await expect.poll(fits).toEqual(visible)
  await page.screenshot({ path: info.outputPath('save-recovery-zoom.png') })
  for (const action of ['Retry', 'Export this chapter', 'Discard unsaved changes in this chapter']) {
    const button = page.getByRole('button', { name: action, exact: true })
    await button.focus()
    await expect(button).toBeFocused()
    await expect(button).toBeInViewport({ ratio: .99 })
  }
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(status).toHaveText('Saved')
  await expect(text).toHaveText('The star rose.')
})
