import { test, expect } from './app-test.mjs'
import { seedBrief } from './brief-fixture.mjs'

const brief = page => page.locator('.chapter-brief')
const text = page => page.locator('.editor-paper .novel-body').first()
async function start(page, options) {
  await page.goto('/')
  await expect(page.locator('.heat-cell.today')).toBeAttached()
  const data = await page.evaluate(seedBrief, options)
  await page.goto('/' + data.middle)
  await expect(text(page)).toHaveText(data.current)
  if (!await brief(page).isVisible()) await page.locator('.nav-toggle').click()
  return data
}
async function open(page) {
  const area = brief(page)
  await area.locator('summary').click()
  await expect(area.locator('.brief-current')).toBeVisible()
  return area
}

test('接着写不提前显示后文、全书计划或其他版本，用户可主动查看标题并回到原文证据 @webkit @firefox', async ({ page }) => {
  const data = await start(page)
  const sent = []
  page.on('request', request => { if (/^https?:/u.test(request.url()) && request.resourceType() !== 'font') sent.push(request.url()) })
  const section = await open(page)
  await expect(section).toContainText('初稿 · 截至第 2 章')
  await expect(section).toContainText('钥匙留在大衣口袋。')
  await expect(section).toContainText(data.firstLine)
  await expect(section).toContainText('截至此章未见后续回收位置')
  const markup = await section.evaluate(element => element.outerHTML)
  expect(markup).not.toMatch(/FUTURE|other draft|Old name|门后的秘密|核对黄铜|已标回收|回收 ·/)
  await section.getByRole('button', { name: /查看作者标题/ }).first().click()
  await expect(section).toContainText(data.task)
  await section.getByRole('button', { name: '核对原文位置' }).click()
  await expect(text(page)).toHaveText(data.firstLine)
  await expect.poll(() => page.evaluate(() => getSelection().toString())).toBe(data.firstLine.slice(0, 5))
  await page.getByRole('button', { name: '返回《过江夜船》' }).click()
  await expect(text(page)).toHaveText(data.current)
  await expect(text(page)).toBeFocused()
  expect(sent).toEqual([])
})

test('接着写复核失效选区，绝不高亮已经改写的正文', async ({ page }) => {
  const data = await start(page, { stale: true })
  // An older writing session may have selected another passage in that chapter.
  await page.evaluate(({ work, editionId, chapters }) => {
    const key = 'new-world:editor-places'
    const places = JSON.parse(localStorage.getItem(key))
    places.chapters[[work.library, work.bookId, editionId, chapters[0].id].join('/')] =
      { from: 2, to: 5, scroll: 0, offset: 0, top: 1, at: Date.now() }
    localStorage.setItem(key, JSON.stringify(places))
  }, data)
  const section = await open(page)
  await section.getByRole('button', { name: '核对原文位置' }).click()
  await expect(page.getByText(/正文已变化，原位置可能失效/)).toBeVisible()
  await expect(text(page)).toHaveText(data.firstLine)
  await expect(text(page)).toBeFocused()
  expect(await text(page).evaluate(node => node.editor.state.selection.empty)).toBe(true)
  expect(await page.evaluate(() => getSelection().toString())).toBe('')
})

test('同名章节副本严格隔离版本，卡片只指到本版本状态生效处', async ({ page }) => {
  const data = await start(page)
  await page.goto('/' + data.copied)
  await expect(page).toHaveURL(new RegExp(data.copyId + '$'))
  const section = await open(page)
  await expect(section).toContainText('other draft only')
  await expect(section).not.toContainText(/钥匙留在|线索回看|待办|FUTURE/)
  await page.evaluate(() => { window.open = url => { window.lastStory = url.href } })
  await section.getByRole('button', { name: '查看全书卡片' }).click()
  await expect.poll(() => page.evaluate(() => window.lastStory)).toContain(
    '#/story-settings/original/' + data.work.bookId + '?edition=' + data.copyId + '&chapter=' + data.chapters[1].id + '&card=' + data.cardId)
})

test('其他窗口重排章节后旧简报拒绝跳转，重新打开后按新序显示 @firefox', async ({ page }) => {
  const data = await start(page)
  const section = await open(page)
  await page.evaluate(async ({ work, editionId }) => {
    const db = await new Promise(resolve => { const req = indexedDB.open('new-world-library'); req.onsuccess = () => resolve(req.result) })
    const tx = db.transaction('editions', 'readwrite')
    const store = tx.objectStore('editions')
    const get = store.get([work.library, work.bookId, editionId])
    get.onsuccess = () => {
      const row = get.result
      row.chapters = [row.chapters[0], row.chapters[2], row.chapters[1]]
      store.put(row) // Same revision; an external restore can reuse a revision.
    }
    await new Promise(resolve => { tx.oncomplete = resolve })
    db.close()
  }, data)
  await section.getByRole('button', { name: '埋设 · 窗台的钥匙' }).click()
  await expect(section.getByRole('alert')).toContainText('目录已变化')
  await expect(text(page)).toHaveText(data.current)
  await page.goto('/' + data.middle)
  await page.reload()
  await expect(text(page)).toHaveText(data.current)
  await open(page)
  await expect(section).toContainText('截至第 3 章')
  await expect(section).toContainText('FUTURE unlocked')
  await expect(section).toContainText('已标回收位置')
})

test('英文窄屏接着写可键盘展开、关闭及回到主编辑器 @webkit', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await page.addInitScript(() => localStorage.setItem('new-world:language', 'en'))
  const data = await start(page, { english: true })
  const area = brief(page)
  const toggle = area.locator('summary')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(area).toContainText('First draft · Through chapter 2')
  await expect(area).toContainText('Carries a key')
  await expect(area).not.toContainText(/FUTURE|other draft/)
  expect(await area.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(area.locator('.brief-current')).toHaveCount(0)
  await expect(toggle).toBeFocused()
  await open(page)
  await area.getByRole('button', { name: 'Return to writing' }).click()
  await expect(text(page)).toBeFocused()
  await expect(text(page)).toHaveText(data.current)
  await expect(page.locator('.nav-toggle')).toHaveAttribute('aria-expanded', 'false')
})

test('章序与线索表只显示截至本章的标记，筛选不会提前曝光标题，键盘返回证据 @webkit', async ({ page }) => {
  const data = await start(page)
  const area = await open(page)
  await area.getByRole('button', { name: '章序与线索表' }).click()
  const dialog = page.getByRole('dialog', { name: '章序与线索表' })
  await expect(dialog).toBeVisible()
  const table = dialog.getByRole('table')
  await expect(table.getByRole('columnheader')).toHaveCount(3)
  for (const button of await table.getByRole('button').all()) {
    const visible = (await button.innerText()).replace(/\s+/g, ' ')
    expect(await button.getAttribute('aria-label')).toContain(visible)
    expect((await button.textContent()).replace(/\s+/g, ' ')).toBe(visible)
  }
  await expect(table).toContainText('钥匙留在大衣口袋。')
  expect(await dialog.evaluate(el => el.innerHTML)).not.toMatch(/FUTURE|other draft|门后的秘密/)
  await dialog.getByRole('combobox', { name: '显示内容' }).selectOption('open')
  await expect(table.locator('tbody tr')).toHaveCount(1)
  const search = dialog.getByRole('searchbox')
  await search.fill('门后')
  await expect(table).toBeHidden()
  await dialog.getByRole('checkbox').check()
  await expect(table).toContainText('门后的秘密')
  await dialog.getByRole('checkbox').uncheck()
  await expect(table).toBeHidden()
  await dialog.getByRole('button', { name: '重置筛选' }).click()
  const source = table.getByRole('button', { name: /伏笔 1 · 埋设/ })
  await source.focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(text(page)).toHaveText(data.firstLine)
  await expect(text(page)).toBeFocused()
  await page.getByRole('button', { name: '返回《过江夜船》' }).click()
  await expect(text(page)).toHaveText(data.current)
})

test('大量关联按行列分页，英文窄屏可直接定位到早期记录，关闭后焦点返回 @webkit @firefox', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('new-world:language', 'en'))
  const data = await start(page, { english: true, length: 30, large: true })
  await page.goto('/' + data.latest)
  await expect(text(page)).toHaveText('FUTURE text')
  const area = await open(page)
  const control = area.getByRole('button', { name: 'Chapter map' })
  await control.click()
  const modal = page.getByRole('dialog', { name: 'Chapter map' })
  const table = modal.getByRole('table')
  await expect(table.locator('tbody tr')).toHaveCount(10)
  await expect(table.getByRole('columnheader')).toHaveCount(8)
  await modal.getByRole('button', { name: 'Next rows' }).click()
  await expect(modal.getByRole('status')).toContainText('Rows 11–20')
  await page.setViewportSize({ width: 375, height: 667 })
  await expect(table.getByRole('columnheader')).toHaveCount(2)
  await expect.poll(() => modal.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  await modal.getByRole('searchbox').fill('Imogen')
  await expect(modal.getByRole('status')).toHaveText('Row 1 of 1')
  await modal.getByRole('button', { name: /Find the last entry for/ }).click()
  await expect(modal.locator('.map-nav:not(.map-row-nav) .map-range')).toHaveText('Chapter 3 of 30')
  await expect(table.getByRole('button', { name: /Open chapter 3/ })).toBeFocused()
  await modal.getByRole('combobox', { name: 'Find chapter' }).selectOption('0')
  await expect(table.getByRole('button', { name: /Open chapter 1,/ })).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(table.getByRole('columnheader')).toHaveCount(8)
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await expect(control).toBeFocused()
})

test('编辑栏已有卡片和待办数字时，语音操作可按可见文字找到按钮', async ({ page }) => {
  await start(page, { large: true, length: 30 })
  for (const selector of ['.story-toggle', '.side-toggle']) {
    const button = page.locator(selector)
    const count = button.locator('.trash-count')
    await expect(count).toHaveText(/^\d+$/)
    expect(await button.getAttribute('aria-label')).toContain(await count.innerText())
    expect(await button.getAttribute('aria-label')).toContain((await button.textContent()).trim())
  }
})
