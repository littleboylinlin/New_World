import { startWork, chooseImportType, openDrawer } from './navigation-helpers.mjs'
import { expect, test } from './app-test.mjs'
import { saveNow } from './editor-helpers.mjs'

test.use({ locale: 'en-US' })

const languageRequests = (page) => {
  const requests = []
  page.on('request', (request) => {
    const match = request.url().match(/New-World-lang-(en|zh-CN)\.json$/)
    if (match) requests.push(match[1])
  })
  return requests
}

test('英语系统只获取英语，首页、导入错误和设置均为英文，缓存可离线重用', async ({ page }, testInfo) => {
  const requests = languageRequests(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Writing stats' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect(requests).toEqual(['en'])
  await page.screenshot({ path: testInfo.outputPath('home-english-mobile.png') })
  await openDrawer(page)
  await page.getByRole('link', { name: 'Writing', exact: true }).click()
  await page.locator('input[type=file]').setInputFiles({ name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) })
  await chooseImportType(page, 'original')
  await expect(page.locator('.import-notice')).toContainText('The file is empty.')
  await openDrawer(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  const settings = page.locator('.settings-page')
  await expect(settings).toBeVisible()
  await expect(settings.getByRole('navigation', { name: 'Settings categories' }).getByRole('link')).toHaveText([
    'General', 'Appearance', 'Quick capture', 'Storage', 'Backup & restore', 'AI integration', 'Updates & about',
  ])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('home-english-settings.png') })
  await settings.locator('.settings-back').click()
  await page.route('**/locales/New-World-lang-*.json', (route) => route.abort())
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Writing', exact: true })).toBeVisible()
  expect(requests).toEqual(['en'])
})

test('切换失败保留原语言，成功后保存正文、保留章节名称并记住选择', async ({ page }) => {
  const requests = languageRequests(page)
  await page.goto('/#/original')
  await startWork(page)
  await page.getByRole('textbox', { name: 'Work title' }).fill('My unchanged novel')
  await page.getByRole('button', { name: 'Create novel' }).click()
  const editor = page.getByRole('textbox', { name: 'Chapter text', exact: true })
  await editor.fill('Text saved before switching. 原文不翻译。')
  const url = page.url()
  await openDrawer(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  let settings = page.locator('.settings-page')
  await page.route('**/New-World-lang-zh-CN.json', (route) => route.fulfill({ status: 503, body: 'offline' }))
  await settings.getByRole('combobox', { name: 'Language', exact: true }).selectOption('zh-CN')
  await settings.getByRole('button', { name: 'Apply language' }).click()
  await expect(settings.getByRole('alert')).toContainText('Your current language has been kept.')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(settings.getByRole('combobox', { name: 'Language', exact: true })).toHaveValue('en')
  await page.unroute('**/New-World-lang-zh-CN.json')
  await settings.getByRole('combobox', { name: 'Language', exact: true }).selectOption('zh-CN')
  await Promise.all([page.waitForEvent('load'), settings.getByRole('button', { name: 'Apply language' }).click()])
  settings = page.locator('.settings-page')
  await expect(settings).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await settings.locator('.settings-back').click()
  await expect(page).toHaveURL(url)
  await expect(page.getByRole('textbox', { name: '章节正文', exact: true })).toHaveText('Text saved before switching. 原文不翻译。')
  await expect(page.locator('.chapter-jump').first()).toContainText('Chapter 1')
  await page.getByRole('link', { name: '设置', exact: true }).click()
  await settings.getByRole('combobox', { name: '语言', exact: true }).selectOption('en')
  await page.route('**/New-World-lang-en.json', (route) => route.abort())
  await Promise.all([page.waitForEvent('load'), settings.getByRole('button', { name: '应用语言' }).click()])
  await expect(page.locator('.settings-page')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect(requests).toEqual(['en', 'zh-CN', 'zh-CN'])
})

test('语言切换前保存失败时保留当前正文，且不请求另一种语言', async ({ page }) => {
  const requests = languageRequests(page)
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'chapters' && window.storageFull) throw new DOMException('test', 'QuotaExceededError')
      return put.apply(this, args)
    }
  })
  await page.goto('/#/original')
  await startWork(page)
  await page.getByRole('textbox', { name: 'Work title' }).fill('A protected draft')
  await page.getByRole('button', { name: 'Create novel' }).click()
  const editor = page.getByRole('textbox', { name: 'Chapter text', exact: true })
  await editor.fill('Saved text.')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('Saved')
  const url = page.url()
  await page.evaluate(() => { window.storageFull = true })
  await editor.fill('Unsaved text must remain.')
  await openDrawer(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL(url)
  await expect(page.locator('.save-status')).toContainText(/failed/i)
  expect(requests).toEqual(['en'])
  await expect(editor).toHaveText('Unsaved text must remain.')
})

test.describe('中文系统', () => {
  test.use({ locale: 'zh-TW' })
  test('匹配简体中文语言包而不获取英语', async ({ page }) => {
    const requests = languageRequests(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: '写作统计' })).toBeVisible()
    expect(requests).toEqual(['zh-CN'])
  })
})

test.describe('官网入口语言', () => {
  for (const [browserLocale, site, selected] of [['en-US', 'zh', 'zh-CN'], ['zh-CN', 'en', 'en']]) {
    test.describe(browserLocale, () => {
      test.use({ locale: browserLocale })
      test('首次继承官网手选，后续应用偏好优先 @webkit', async ({ page }) => {
        const requests = languageRequests(page)
        await page.addInitScript((value) => localStorage.setItem('nw-site-lang', value), site)
        await page.goto('/')
        await expect.poll(() => page.evaluate(() => localStorage.getItem('new-world:language'))).toBe(selected)
        await expect(page.locator('html')).toHaveAttribute('lang', selected)
        expect(requests).toEqual([selected])
        await page.goto('/?lang=' + (site === 'zh' ? 'en' : 'zh'))
        await expect(page.locator('#main')).toBeVisible()
        await expect(page.locator('html')).toHaveAttribute('lang', selected)
        expect(requests).toEqual([selected])
      })
    })
  }

  test('官网链接在无有效站点缓存时也能指定第一次显示的语言', async ({ page }) => {
    const requests = languageRequests(page)
    await page.addInitScript(() => localStorage.setItem('nw-site-lang', 'unsupported'))
    await page.goto('/?lang=zh')
    await expect.poll(() => page.evaluate(() => localStorage.getItem('new-world:language'))).toBe('zh-CN')
    expect(requests).toEqual(['zh-CN'])
  })

  test('未知官网语言按系统回退，永远只取已支持的语言包', async ({ page }) => {
    const requests = languageRequests(page)
    await page.addInitScript(() => localStorage.setItem('nw-site-lang', 'unsupported'))
    await page.goto('/?lang=fr')
    await expect.poll(() => page.evaluate(() => localStorage.getItem('new-world:language'))).toBe('en')
    expect(requests).toEqual(['en'])
  })
})
