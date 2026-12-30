import { test as fresh } from '@playwright/test'
import { expect, test, withoutRelease } from './app-test.mjs'
import { startWork } from './navigation-helpers.mjs'

async function reachable(control) {
  await expect(control).toBeInViewport({ ratio: 1 })
  await expect.poll(() => control.evaluate(el => {
    const r = el.getBoundingClientRect()
    const a = window.visualViewport
    const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 3)
    return r.left >= a.offsetLeft && r.right <= a.offsetLeft + a.width
      && r.top >= a.offsetTop && r.bottom <= a.offsetTop + a.height && el.contains(hit)
  })).toBe(true)
}
for (const [width, height, locale] of [[1280, 720, 'zh-CN'], [390, 664, 'en-US'], [640, 360, 'en-US']]) {
  fresh.describe('新设备 ' + width, () => {
    fresh.use({ viewport: { width, height }, locale, reducedMotion: 'reduce', colorScheme: width === 390 ? 'dark' : 'light' })
    fresh('空书库首屏有创建、原件导入和全库恢复入口，按钮不被首次提示挡住 @firefox', async ({ page, context }) => {
      await withoutRelease(context)
      await page.goto('/')
      const english = locale === 'en-US'
      await expect(page.locator('.corner-tip').first()).toBeVisible()
      const panel = page.locator('.recent-projects')
      await reachable(panel.getByRole('button', { name: english ? 'New work' : '新建作品', exact: true }))
      await reachable(panel.getByRole('button', { name: english ? 'Import' : '导入', exact: true }))
      await expect(panel.getByRole('link')).toHaveAttribute('href', '#/settings/backup')
      const tip = page.locator('.corner-tip[data-tip="web-notice"]')
      await reachable(tip.getByRole('button', { name: english ? 'Got it' : '知道了' }))
      if (width === 1280) {
        const rect = await tip.boundingBox()
        expect(Math.abs(rect.x - (await panel.boundingBox()).x)).toBeLessThan(6)
        expect(rect.height).toBeLessThan(90)
      }
      await startWork(page)
      const form = page.getByRole('dialog')
      const title = form.getByRole('textbox', { name: english ? 'Work title' : '作品名', exact: true })
      await expect(title).toBeFocused()
      const submit = form.getByRole('button', { name: english ? 'Create novel' : '创建小说', exact: true })
      await reachable(submit)
      await expect(form.locator('.work-optional')).not.toHaveAttribute('open', '')
      await expect(form.locator('[name="work-author"]')).toBeHidden()
      await title.fill('First light')
      await form.locator('.work-optional summary').focus()
      await page.keyboard.press('Enter')
      await form.locator('[name="work-author"]').fill('A. Bell')
      await reachable(submit)
      await form.locator('[name="work-tags"]').fill('Harbor')
      await reachable(submit)
      await submit.click()
      const editor = page.locator('.novel-body[contenteditable=true]').first()
      await expect(editor).toBeVisible()
      if (width === 1280) {
        await expect(editor).toBeFocused()
        await page.keyboard.type('Once upon a time.')
        await expect(editor).toHaveText('Once upon a time.')
      }
    })
  })
}

test('空库直接导入原件不受文件选择器回焦影响，刷新后可进入作品 @firefox', async ({ page }) => {
  await page.goto('/')
  const choosing = page.waitForEvent('filechooser')
  await page.locator('.recent-projects').getByRole('button', { name: '导入', exact: true }).click()
  const picker = await choosing
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await picker.setFiles({ name: '渡口.txt', mimeType: 'text/plain', buffer: Buffer.from('渡口的夜色。') })
  await page.locator('.type-options .mode-original').click()
  await expect(page.locator('.import-notice')).toContainText('1')
  await expect(page.locator('.first-actions')).toBeHidden()
  await page.locator('.recent-projects').getByRole('link', { name: '写作', exact: true }).click()
  await page.locator('.book-link').first().click()
  await expect(page.getByText('渡口的夜色。', { exact: true }).first()).toBeVisible()
})

test('缩高视口后可用键盘填写可选信息，折叠不丢值并可取消 @webkit', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/#/writing')
  await startWork(page)
  const form = page.getByRole('dialog')
  await page.setViewportSize({ width: 375, height: 320 })
  await form.locator('.work-optional summary').click()
  const synopsis = form.getByLabel('作品简介', { exact: true })
  await synopsis.fill('在离岸之前。')
  await reachable(form.getByRole('button', { name: '创建小说' }))
  await form.locator('.work-optional summary').click()
  await form.locator('.work-optional summary').click()
  await expect(synopsis).toHaveValue('在离岸之前。')
  await page.keyboard.press('Escape')
  await expect(form).toBeHidden()
  await expect(page.locator('.book-card')).toHaveCount(0)
})
