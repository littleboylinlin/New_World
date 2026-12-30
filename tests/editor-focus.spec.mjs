import { test, expect } from './app-test.mjs'
import { startWork } from './navigation-helpers.mjs'
import { chapterHeading, editorAction } from './editor-helpers.mjs'
import { chapterText } from './writing-motion-helpers.mjs'

test.beforeEach(async ({ page }) => {
  await page.goto('/#/original')
  await startWork(page)
})

test.describe('English desktop', () => {
  test.use({ locale: 'en-US', viewport: { width: 1366, height: 768 } })

  test('新建后无需点击即可输入，重载旧稿时用跳转链接进入正文 @webkit', async ({ page }, info) => {
    await page.getByRole('textbox', { name: 'Work title' }).fill('The lighthouse')
    await page.getByRole('button', { name: 'Create novel' }).click()
    const text = page.getByRole('textbox', { name: 'Chapter text', exact: true })
    await expect(text).toBeFocused()
    await page.keyboard.type('The star rose.')
    await expect(text).toHaveText('The star rose.')
    await expect(page.locator('.save-status')).toHaveText('Saved')
    await page.screenshot({ path: info.outputPath('first-sentence.png') })
    await page.reload()
    await expect(text).toHaveText('The star rose.')
    await expect(text).not.toBeFocused()
    await page.locator('.skip-link').focus()
    await page.keyboard.press('Enter')
    await expect(text).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('tab', { selected: true }).first()).toBeFocused()
  })
})

test('键盘创建空书和空章后直接中文组字，切回已有章时保留用户焦点', async ({ page, context }) => {
  const title = page.getByRole('textbox', { name: '作品名' })
  await title.fill('码头')
  await title.press('Enter')
  const text = chapterText(page)
  await expect(text).toBeFocused()
  const cdp = await context.newCDPSession(page)
  try {
    await cdp.send('Input.imeSetComposition', { text: 'dengta', selectionStart: 6, selectionEnd: 6 })
    await cdp.send('Input.insertText', { text: '灯塔' })
  } finally { await cdp.detach() }
  await expect(text).toHaveText('灯塔')
  await page.getByRole('button', { name: '新建章节', exact: true }).click()
  const chapter = page.getByRole('textbox', { name: '章节名' })
  await chapter.fill('第二章')
  await chapter.press('Enter')
  await expect(chapterHeading(page)).toHaveText('第二章')
  await expect(text).toBeFocused()
  await page.keyboard.insertText('铜钥匙')
  await expect(text).toHaveText('铜钥匙')
  await page.getByRole('button', { name: '第一章', exact: true }).click()
  await expect(text).toHaveText('灯塔')
  await expect(text).not.toBeFocused()
  await editorAction(page, '阅读模式')
  await page.locator('.skip-link').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#main')).toBeFocused()
})

test('加载新稿期间有其他焦点操作，编辑器就绪后不抢回 @webkit', async ({ page }) => {
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.reader-page')) return
      observer.disconnect()
      document.querySelector('.skip-link').focus()
    })
    observer.observe(document.querySelector('#main'), { childList: true, subtree: true })
  })
  await page.getByRole('textbox', { name: '作品名' }).fill('已切换焦点')
  await page.getByRole('button', { name: '创建小说' }).click()
  await expect(chapterText(page)).toBeVisible()
  await expect(page.locator('.skip-link')).toBeFocused()
})

test.describe('触屏', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 760 } })
  test('触屏创建后不主动弹出软键盘 @webkit', async ({ page }) => {
    await page.getByRole('textbox', { name: '作品名' }).fill('手写')
    await page.getByRole('button', { name: '创建小说' }).tap()
    await expect(chapterText(page)).toBeVisible()
    await expect(chapterText(page)).not.toBeFocused()
  })
})
