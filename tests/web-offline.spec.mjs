import { test, expect } from './app-test.mjs'
import { startWork } from './navigation-helpers.mjs'
import { saveNow } from './editor-helpers.mjs'

const editorModule = /\/assets\/editor-view-[\w-]+\.js$/
const editorStyles = /\/assets\/editor-view-[\w-]+\.css$/

async function create(page) {
  await startWork(page)
  await page.getByRole('textbox', { name: /^(作品名|Work title)$/ }).fill('灯塔 · Lost Signal')
  await page.getByRole('button', { name: /^(创建小说|Create novel)$/ }).click()
}

async function titles(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('new-world-library')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('books').objectStore('books').getAll()
        request.onsuccess = () => resolve(request.result.map(book => book.title))
        request.onerror = () => reject(request.error)
      })
    } finally { db.close() }
  })
}

test('断网首开编辑器保留书籍，重试前先检查网络，恢复后打开同一稿件 @webkit @firefox', async ({ page, context }) => {
  // The editor has not loaded in this tab. A data-saving connection skips the idle warmup.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: '新建作品', exact: true })).toBeVisible()
  await context.setOffline(true)
  await create(page)
  const panel = page.locator('.editor-load-problem')
  await expect(panel.getByRole('alert')).toContainText('无需重新建书')
  await expect(panel.getByRole('link', { name: '返回书库' })).toHaveAttribute('href', '#/original')
  const url = page.url()
  const retry = panel.getByRole('button', { name: '刷新并重试' })
  await retry.click()
  await expect(panel.getByRole('status')).toContainText('未能连接')
  await expect(retry).toBeEnabled()
  expect(await titles(page)).toEqual(['灯塔 · Lost Signal'])
  await context.setOffline(false)
  await retry.click()
  const editor = page.getByRole('textbox', { name: '章节正文', exact: true })
  await expect(editor).toBeVisible()
  await expect(page).toHaveURL(url)
  await context.setOffline(true)
  await editor.fill('Saved locally · 离线一段')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await context.setOffline(false)
  await page.reload()
  await expect(editor).toHaveText('Saved locally · 离线一段')
  expect(await titles(page)).toEqual(['灯塔 · Lost Signal'])
})

test('旧版本编辑器样式链接失效可返回书库，迟到的重试响应不能刷新其他页面', async ({ page }) => {
  await page.route(editorStyles, route => route.fulfill({ status: 404, body: 'stale stylesheet' }))
  await page.goto('/')
  await create(page)
  const panel = page.locator('.editor-load-problem')
  await expect(panel.getByRole('alert')).toContainText('编辑器')
  const url = page.url()
  let verify
  const checking = new Promise(resolve => { verify = resolve })
  await page.route('**/version.json', route => { verify(route) })
  await panel.getByRole('button', { name: '刷新并重试' }).click()
  const request = await checking
  await panel.getByRole('link', { name: '返回书库' }).click()
  await expect(page).toHaveURL(/#\/writing$/)
  await expect(page.locator('.book-card')).toHaveCount(1)
  await page.evaluate(() => { window.noReload = true })
  await request.fulfill({ status: 200, json: { build: 'fresh' } })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await page.evaluate(() => window.noReload)).toBe(true)
  await page.unroute(editorStyles)
  await page.goto(url)
  await page.reload()
  await expect(page.locator('.novel-body').first()).toBeVisible()
  expect(await titles(page)).toEqual(['灯塔 · Lost Signal'])
})

test.describe('Web recovery', () => {
  test.use({ locale: 'en-US', viewport: { width: 375, height: 667 } })

  test('a stale JS module can be retried. A non-app response never reloads the editor', async ({ page }) => {
    await page.route(editorModule, route => route.abort())
    await page.goto('/')
    await create(page)
    const panel = page.locator('.editor-load-problem')
    await expect(panel.getByRole('alert')).toContainText('already in your library')
    await expect(panel.getByRole('link', { name: 'Back to library' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const retry = panel.getByRole('button', { name: 'Reload and retry' })
    await page.route('**/version.json', route => route.fulfill({ status: 200, contentType: 'text/html', body: 'captive portal' }))
    await retry.click()
    await expect(panel.getByRole('status')).toContainText('Could not connect')
    await page.unroute('**/version.json')
    await page.unroute(editorModule)
    await retry.click()
    await expect(page.getByRole('textbox', { name: 'Chapter text', exact: true })).toBeVisible()
    expect(await titles(page)).toEqual(['灯塔 · Lost Signal'])
  })

  test('a missing startup chunk presents a working retry instead of a blank shell', async ({ page }) => {
    const app = /\/assets\/app-[\w-]+\.js$/
    await page.route(app, route => route.abort())
    await page.goto('/#/writing')
    await expect(page.getByRole('alert')).toContainText('Unable to load New World')
    await page.unroute(app)
    await page.getByRole('button', { name: 'Reload and retry' }).click()
    await expect(page.getByRole('heading', { name: 'Writing', exact: true })).toBeVisible()
    expect(await titles(page)).toEqual([])
  })
})

test('首页空闲预载编辑器后，掉线仍可第一次打开和保存', async ({ page, context }) => {
  const resources = Promise.all([editorModule, editorStyles].map(pattern => page.waitForResponse(response => pattern.test(response.url()) && response.ok())))
  await page.goto('/')
  await expect(page.getByRole('button', { name: '新建作品', exact: true })).toBeVisible()
  await Promise.all((await resources).map(response => response.finished()))
  await context.setOffline(true)
  await create(page)
  const editor = page.getByRole('textbox', { name: '章节正文', exact: true })
  await editor.fill('灯塔已亮')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await context.setOffline(false)
  await page.reload()
  await expect(editor).toHaveText('灯塔已亮')
  expect(await titles(page)).toEqual(['灯塔 · Lost Signal'])
})

test('首次语言包未加载时断网重试也保留页面，重新联网后恢复原入口', async ({ page, context }) => {
  const pack = '**/New-World-lang-zh-CN.json'
  await page.route(pack, route => route.abort())
  await page.goto('/#/writing')
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('无法加载语言包')
  const retry = alert.getByRole('button', { name: 'Retry / 重试', exact: true })
  await context.setOffline(true)
  await retry.click()
  await expect(alert).toContainText('未能连接')
  await expect(retry).toBeEnabled()
  await context.setOffline(false)
  await page.unroute(pack)
  await retry.click()
  await expect(page).toHaveURL(/#\/writing$/)
  await expect(page.getByRole('button', { name: '新建作品', exact: true })).toBeVisible()
  expect(await titles(page)).toEqual([])
})
