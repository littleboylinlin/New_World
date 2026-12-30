import { expect, test } from './app-test.mjs'
import { seedBrief } from './brief-fixture.mjs'
import { startWork } from './navigation-helpers.mjs'
import { newWritingNovel } from './writing-motion-helpers.mjs'

const tabs = (page) => page.locator('.editor-side-tabs > .shell-tablist')
const tab = (page, name) => tabs(page).getByRole('tab', { name, exact: true })
const allPanels = (page) => page.getByRole('button', { name: 'All side panels' })

function fullyVisible(locator) {
  return locator.evaluate((node) => {
    const item = node.getBoundingClientRect()
    const strip = node.parentElement.getBoundingClientRect()
    return item.width > 0 && item.left >= strip.left - 1 && item.right <= strip.right + 1
      && node.contains(document.elementFromPoint(item.left + item.width / 2, item.top + item.height / 2))
  })
}

test.describe('English editor', () => {
  test.use({ locale: 'en-US', viewport: { width: 1366, height: 768 } })
  test.beforeEach(async ({ page }) => {
    await page.goto('/#/original')
    await startWork(page)
    await page.getByRole('textbox', { name: 'Work title' }).fill('River station')
    await page.getByRole('button', { name: 'Create novel' }).click()
    await expect(page.locator('.novel-body')).toBeVisible()
  })

  test('单复数适用于 0、1、2 个词、全书匹配和书架 @webkit', async ({ page }) => {
    const body = page.getByRole('textbox', { name: 'Chapter text', exact: true })
    for (const [text, count] of [['', '0 words'], ['star', '1 word'], ['star light', '2 words']]) {
      await body.fill(text)
      await expect(page.locator('.word-count')).toHaveText('Chapter: ' + count)
      await expect(page.locator('.word-total')).toHaveText('Book: ' + count)
    }
    await page.keyboard.press('ControlOrMeta+f')
    await page.getByRole('searchbox', { name: 'Find text' }).fill('star')
    await page.getByRole('button', { name: 'Whole book' }).click()
    await expect(page.locator('.find-total')).toHaveText('1 match in book')
    await page.keyboard.press('Escape')
    await page.locator('#writing-link').click()
    await expect(page.locator('.list-count')).toHaveText('Works: 1')
  })

  test('常用宽度可见 Clues 且区分灵感、任务与批注 @webkit', async ({ page }, info) => {
    for (const [width, height] of [[1366, 768], [1920, 1080], [1280, 720]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => fullyVisible(tab(page, 'Clues'))).toBe(true)
      await expect.poll(() => tabs(page).evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    }
    await expect(tab(page, 'Ideas & tasks')).toBeVisible()
    await expect(tab(page, 'Ideas & tasks')).toHaveText('Ideas & tasks')
    await expect(tab(page, 'AI Chat')).toBeVisible()
    await expect(tab(page, 'Annotations')).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Ideas', exact: true })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Tasks', exact: true })).toBeVisible()
    await expect(allPanels(page)).toBeHidden()
    await page.screenshot({ path: info.outputPath('side-tabs.png') })
  })

  test('窄栏和字体放大时提供面板菜单，键盘选中的标签随焦点移动 @webkit', async ({ page }, info) => {
    await page.evaluate(() => { document.documentElement.style.fontSize = '22px' })
    await expect(allPanels(page)).toBeVisible()
    await allPanels(page).focus()
    await page.keyboard.press('ArrowDown')
    const menu = page.getByRole('menu', { name: 'All side panels' })
    await expect(menu.getByRole('menuitemradio', { name: 'Clues' })).toBeVisible()
    await page.keyboard.press('End')
    await page.screenshot({ path: info.outputPath('side-menu.png') })
    await page.keyboard.press('Enter')
    await expect(tab(page, 'Clues')).toBeFocused()
    await expect(tab(page, 'Clues')).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => fullyVisible(tab(page, 'Clues'))).toBe(true)
    await page.keyboard.press('Home')
    await expect(tab(page, 'Ideas & tasks')).toBeFocused()
    await expect.poll(() => fullyVisible(tab(page, 'Ideas & tasks'))).toBe(true)
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => fullyVisible(tab(page, 'Clues'))).toBe(true)
    await page.evaluate(() => { document.documentElement.style.fontSize = '' })
    await expect(allPanels(page)).toBeHidden()
    await expect.poll(() => fullyVisible(tab(page, 'Clues'))).toBe(true)
  })
})

test('中文默认侧栏完整显示，压窄后仍能用键盘选择伏笔 @webkit', async ({ page }) => {
  await page.goto('/')
  await newWritingNovel(page)
  await expect.poll(() => fullyVisible(tab(page, '伏笔'))).toBe(true)
  await expect.poll(() => tabs(page).evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await page.evaluate(() => { document.documentElement.style.fontSize = '24px' })
  const menu = page.getByRole('button', { name: '全部侧栏面板' })
  await expect(menu).toBeVisible()
  await menu.click()
  await page.getByRole('menuitemradio', { name: '伏笔' }).click()
  await expect(tab(page, '伏笔')).toBeFocused()
  await expect.poll(() => fullyVisible(tab(page, '伏笔'))).toBe(true)
})

test.describe('English touch drawer', () => {
  test.use({ locale: 'en-US', viewport: { width: 375, height: 720 }, isMobile: true, hasTouch: true })

  test('触屏抽屉在放大字号时可由菜单打开 Clues @webkit', async ({ page }, info) => {
    await page.goto('/#/original')
    await startWork(page)
    await page.getByRole('textbox', { name: 'Work title' }).fill('The crossing')
    await page.getByRole('button', { name: 'Create novel' }).tap()
    await expect(page.locator('.novel-body')).toBeVisible()
    const find = page.locator('.find-toggle')
    const more = page.locator('.more-toggle')
    await expect(page.locator('.side-toggle')).toBeHidden()
    await expect(find).toBeVisible()
    await page.evaluate(() => { document.documentElement.style.fontSize = '22px' })
    await expect(find).toBeHidden()
    await expect(more).toBeInViewport({ ratio: 0.99 })
    await more.tap()
    await page.getByRole('menuitem', { name: 'Find / replace' }).tap()
    await expect(page.getByRole('searchbox', { name: 'Find text' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('searchbox', { name: 'Find text' })).toBeHidden()
    if (await page.locator('.side-toggle').isVisible()) await page.locator('.side-toggle').tap()
    else {
      await page.locator('.more-toggle').tap()
      await page.getByRole('menuitemcheckbox', { name: 'Side panel' }).tap()
    }
    await allPanels(page).tap()
    await page.getByRole('menuitemradio', { name: 'Clues' }).tap()
    await expect(tab(page, 'Clues')).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => fullyVisible(tab(page, 'Clues'))).toBe(true)
    await expect.poll(() => page.locator('.toolbar-row').evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    await expect(page.locator('.nav-toggle')).toBeInViewport({ ratio: 0.99 })
    await page.screenshot({ path: info.outputPath('side-touch.png'), animations: 'disabled' })
    await page.evaluate(() => { document.documentElement.style.fontSize = '' })
    await expect(find).toBeVisible()
    await expect(more).toBeInViewport({ ratio: 0.99 })
  })
})

test.describe('Counted English side tabs', () => {
  test.use({ locale: 'en-US', viewport: { width: 1366, height: 768 }, colorScheme: 'dark' })

  test('已有待办数字时侧栏不露出半个标签，键盘和菜单都能切换 @webkit @firefox', async ({ page }, info) => {
    await page.goto('/')
    await page.locator('.heat-cell.today').waitFor()
    const { middle } = await page.evaluate(seedBrief, { english: true })
    await page.goto('/' + middle)
    await expect(tabs(page).locator('[data-tab="ideas"] .shell-tab-count')).toHaveText('2')
    const labels = tabs(page).getByRole('tab')
    await expect(labels).toHaveCount(5)
    const checkStrip = async name => {
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
      await expect.poll(() => labels.evaluateAll(items => {
        const strip = items[0].parentElement.getBoundingClientRect()
        return items.filter(item => {
          const box = item.getBoundingClientRect()
          return box.width < 1 || box.right > strip.right + 1 || box.left < strip.left - 1
            || box.top < strip.top - 1 || box.bottom > strip.bottom + 1
            || item.scrollWidth > item.clientWidth + 1
        }).map(item => item.dataset.tab)
      })).toEqual([])
    }
    await checkStrip('counted-tabs')
    await page.evaluate(() => { document.documentElement.style.fontSize = '22px' })
    await checkStrip('large-counted-tabs')
    await allPanels(page).click()
    await page.getByRole('menuitemradio', { name: 'Clues' }).click()
    await expect(tab(page, 'Clues')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(tab(page, 'Compare')).toBeFocused()
    await expect(tab(page, 'Compare')).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => fullyVisible(tab(page, 'Compare'))).toBe(true)
    await checkStrip('counted-tabs-compare')
  })
})
