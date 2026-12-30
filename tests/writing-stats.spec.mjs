import { startWork, openDrawer } from './navigation-helpers.mjs'
import { expect, test } from './app-test.mjs'
import { bookAction } from './fixtures.mjs'
import { editorAction, saveNow } from './editor-helpers.mjs'

const textArea = (page) => page.getByRole('textbox', { name: '章节正文' })
const total = (page) => page.locator('.stat-total .stat-value')
const streak = (page) => page.locator('.stat-streak .stat-value')
const tooltip = (page) => page.locator('.heat-tooltip')
const todayCell = (page) => page.locator('.heat-cell.today')

async function newNovel(page, name) {
  await startWork(page)
  await page.getByRole('textbox', { name: '作品名' }).fill(name)
  await page.getByRole('button', { name: '创建小说' }).click()
  await expect(textArea(page)).toBeVisible()
}

async function manualSave(page) {
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
}

async function goHome(page) {
  // The editor has no breadcrumbs; the sidebar's first link goes home.
  await page.locator('#app-nav a[href="#/"]').click()
  await ready(page)
}

// The grid is only painted once the database has opened, so 371 cells means the schema is ready to seed.
// The panel then rises into place after a short delay; hovering before that lands on another day.
async function ready(page) {
  await expect(page.locator('.writing-stats')).toBeVisible()
  await expect(page.locator('.heatmap-grid .heat-cell')).toHaveCount(371)
  await page.locator('.writing-stats').evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)))
}

// Write past days straight into the global history store, then nudge the panel to re-read it.
async function seedDays(page, offsets) {
  const rows = await page.evaluate(async (entries) => {
    const key = (offset) => {
      const date = new Date()
      date.setDate(date.getDate() + offset)
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    }
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('new-world-library')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction('writingDays', 'readwrite')
    const store = tx.objectStore('writingDays')
    const written = entries.map(([offset, words]) => {
      const date = key(offset)
      store.put({ date, words })
      return { date, words, offset }
    })
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
    return written
  }, offsets)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  return rows
}

test('写作后首页显示总字数、连续天数与当日悬浮提示', async ({ page }) => {
  await page.goto('/#/original')
  await newNovel(page, '晨雾来信')
  await textArea(page).fill('第一封信从雾里来。')
  await manualSave(page)
  await goHome(page)
  await expect(total(page)).toHaveText('9')
  await expect(streak(page)).toHaveText('1')
  await expect(page.locator('.stats-hint')).toBeHidden()
  await expect(todayCell(page)).toHaveAttribute('data-words', '9')
  await expect(todayCell(page)).toHaveAttribute('data-level', '4')
  await todayCell(page).scrollIntoViewIfNeeded()
  await todayCell(page).hover()
  await expect(tooltip(page)).toBeVisible()
  await expect(tooltip(page)).toContainText('今天')
  await expect(tooltip(page)).toContainText('写了 9 字')
  await page.mouse.move(0, 0)
  await expect(tooltip(page)).toBeHidden()
  await page.reload()
  await ready(page)
  await expect(total(page)).toHaveText('9')
  await expect(todayCell(page)).toHaveAttribute('data-words', '9')
})

test('恢复较短的章节后总字数下降，当天已写字数不倒扣', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-01T04:00:00Z'))
  await page.goto('/#/original')
  await newNovel(page, '两版潮汐')
  const earlier = '潮'.repeat(240)
  const later = '汐'.repeat(320)
  for (const text of [earlier, later]) {
    await textArea(page).fill(text)
    await manualSave(page)
  }
  await editorAction(page, '历史版本')
  const history = page.getByRole('dialog', { name: /历史版本/ })
  await expect(history.locator('.revision-preview-text')).toHaveText(earlier)
  await history.getByRole('button', { name: '恢复此版本' }).click()
  await expect(history).toBeHidden()
  await expect(textArea(page)).toHaveText(earlier)
  await goHome(page)
  await expect(total(page)).toHaveText('240')
  await expect(todayCell(page)).toHaveAttribute('data-words', '320')
  await expect(streak(page)).toHaveText('1')
})

test('旧库今天的负值不打断昨天的连续天数，首次新增字数从零累计', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-01T04:00:00Z'))
  await page.goto('/')
  await ready(page)
  await seedDays(page, [[0, -8], [-1, 4], [-2, 6], [-3, -1], [-4, 7]])
  await expect(streak(page)).toHaveText('2')
  await expect(todayCell(page)).toHaveAttribute('data-level', '0')
  await expect(todayCell(page)).toHaveAttribute('aria-label', /没有写作/)
  await page.goto('/#/original')
  await newNovel(page, '日出')
  await textArea(page).fill('天亮了')
  await manualSave(page)
  await goHome(page)
  await expect(todayCell(page)).toHaveAttribute('data-words', '3')
  await expect(streak(page)).toHaveText('3')
})

test('多日历史计算连续天数、峰值分级、过去日期提示与键盘导航', async ({ page }) => {
  await page.goto('/')
  await ready(page)
  const seeded = await seedDays(page, [[0, 10], [-1, 20], [-2, 30], [-4, 40]])
  await expect(streak(page)).toHaveText('3')
  await expect(total(page)).toHaveText('0')
  await expect(page.locator('.stats-hint')).toBeHidden()
  await expect(page.locator(`.heat-cell[data-date="${seeded[0].date}"]`)).toHaveAttribute('data-level', '1')
  await expect(page.locator(`.heat-cell[data-date="${seeded[1].date}"]`)).toHaveAttribute('data-level', '2')
  await expect(page.locator(`.heat-cell[data-date="${seeded[2].date}"]`)).toHaveAttribute('data-level', '3')
  const peak = page.locator(`.heat-cell[data-date="${seeded[3].date}"]`)
  await expect(peak).toHaveAttribute('data-words', '40')
  await expect(peak).toHaveAttribute('data-level', '4')
  await peak.hover()
  await expect(tooltip(page)).toContainText('写了 40 字')
  await expect(tooltip(page)).not.toContainText('今天')

  await page.mouse.move(0, 0)
  await todayCell(page).focus()
  await expect(tooltip(page)).toContainText('今天')
  const before = await todayCell(page).getAttribute('data-week')
  await page.keyboard.press('ArrowLeft')
  const active = await page.evaluate(() => ({ week: document.activeElement.dataset.week, date: document.activeElement.dataset.date }))
  expect(active.week).toBe(String(Number(before) - 1))
  expect(active.date).not.toBe(seeded[0].date)
  await expect(tooltip(page)).toBeVisible()
})

test('空库格子总数固定且没有高等级色块，不显示说明文字', async ({ page }) => {
  await page.goto('/')
  await ready(page)
  await expect(page.locator('.stats-hint')).toHaveCount(0)
  await expect(total(page)).toHaveText('0')
  await expect(streak(page)).toHaveText('0')
  await expect(todayCell(page)).toHaveAttribute('data-level', '0')
  await expect(page.locator('.heatmap-grid .heat-cell[data-level="4"]')).toHaveCount(0)
  const dow = await page.evaluate(() => (new Date().getDay() + 6) % 7)
  const future = page.locator('.heatmap-grid .heat-cell.future')
  await expect(future).toHaveCount(6 - dow)
  if (dow < 6) await expect(future.first()).toHaveAttribute('aria-hidden', 'true')
  await todayCell(page).hover()
  await expect(tooltip(page)).toContainText('没有写作')
  if (dow < 6) {
    await future.first().hover()
    await expect(tooltip(page)).toBeHidden()
  }
})

test('删除作品后总字数归零，但全局写作历史保留', async ({ page }) => {
  await page.goto('/#/original')
  await newNovel(page, '短暂的手稿')
  await textArea(page).fill('留下痕迹。')
  await manualSave(page)
  await goHome(page)
  await expect(total(page)).toHaveText('5')
  await expect(streak(page)).toHaveText('1')

  await page.goto('/#/original')
  await bookAction(page, '删除', '短暂的手稿')
  await page.getByRole('dialog', { name: '删除作品？' }).getByRole('button', { name: '确认删除' }).click()
  await expect(page.getByText('还没有原创作品')).toBeVisible()

  await page.goto('/')
  await ready(page)
  await expect(total(page)).toHaveText('0')
  await expect(streak(page)).toHaveText('1')
  await expect(todayCell(page)).toHaveAttribute('data-words', '5')
})

test('v3 老库升级后总字数保留并新增 writingDays 与 ideas 存储', async ({ page }) => {
  await page.route('**/fixture-v3', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>V3 fixture</title>' }))
  await page.goto('/fixture-v3')
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('new-world-library', 3)
      request.onupgradeneeded = () => {
        const database = request.result
        const books = database.createObjectStore('books', { keyPath: ['library', 'id'] })
        books.createIndex('byLibrary', 'library')
        books.createIndex('byLibraryDigest', ['library', 'digest'], { unique: true })
        database.createObjectStore('files', { keyPath: ['library', 'id'] })
        const editions = database.createObjectStore('editions', { keyPath: ['library', 'bookId', 'id'] })
        editions.createIndex('byBook', ['library', 'bookId'])
        editions.createIndex('byName', ['library', 'bookId', 'name'], { unique: true })
        const chapters = database.createObjectStore('chapters', { keyPath: ['library', 'bookId', 'editionId', 'id'] })
        chapters.createIndex('byBook', ['library', 'bookId'])
        chapters.createIndex('byEdition', ['library', 'bookId', 'editionId'])
        database.createObjectStore('trash', { keyPath: 'id' })
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction('chapters', 'readwrite')
    tx.objectStore('chapters').put({
      library: 'original', bookId: 'b1', editionId: 'e1', id: 'c1', revision: 1,
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '旧库带来的文字。' }] }] },
    })
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  })
  await page.goto('/')
  await ready(page)
  await expect(total(page)).toHaveText('8')
  const stores = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('new-world-library')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const names = Array.from(db.objectStoreNames)
    db.close()
    return names
  })
  expect(stores).toContain('writingDays')
  expect(stores).toContain('ideas')
})

test('英文界面显示英文统计文案与提示', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('new-world:language', 'en'))
  await page.goto('/')
  await ready(page)
  await expect(page.locator('.writing-stats')).toHaveAttribute('aria-label', 'Writing stats')
  await expect(page.locator('.stat-streak .stat-label')).toHaveText('Day streak')
  await expect(page.locator('.stat-total .stat-label')).toHaveText('Total words')
  await todayCell(page).hover()
  await expect(tooltip(page)).toContainText('Today · No writing')
})

test('英文正文按词计数，复用编辑器口径', async ({ page }) => {
  await page.goto('/#/original')
  await newNovel(page, 'English Draft')
  await textArea(page).fill('The quick brown fox jumps')
  await manualSave(page)
  await goHome(page)
  await expect(total(page)).toHaveText('5')
  await expect(todayCell(page)).toHaveAttribute('data-words', '5')
})

// Flush actual queued scroll/layout events, without sleeping past the hover/scroll race.
const layoutFrame = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

async function expectTipInFront(page) {
  await expect(tooltip(page)).toBeVisible()
  await expect.poll(() => tooltip(page).evaluate((node) => {
    const rect = node.getBoundingClientRect()
    // Hit testing ignores pointer-events:none. Temporarily include the tooltip to test actual clipping/stacking.
    node.style.pointerEvents = 'auto'
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    node.style.pointerEvents = ''
    const view = visualViewport
    return rect.left >= (view?.offsetLeft ?? 0) && rect.top >= (view?.offsetTop ?? 0)
      && rect.right <= (view ? view.offsetLeft + view.width : innerWidth)
      && rect.bottom <= (view ? view.offsetTop + view.height : innerHeight) && hit === node
  })).toBe(true)
}

test('横向滚动后静止指针下的新日期仍显示提示，移入间隙或移出时隐藏', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await ready(page)
  const cell = page.locator('.heatmap-grid .heat-cell[data-week="51"][data-row="0"]')
  await cell.hover()
  await expect(tooltip(page)).toHaveText(await cell.getAttribute('aria-label'))
  const point = await cell.evaluate((node) => {
    const r = node.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  const before = await cell.getAttribute('data-date')
  await page.locator('.heatmap-grid-wrap').evaluate(async (node) => {
    const scrolled = new Promise((resolve) => node.addEventListener('scroll', resolve, { once: true }))
    node.scrollLeft -= 16
    await scrolled
  })
  await layoutFrame(page)
  const underPointer = await page.evaluate(({ x, y }) => {
    const node = document.elementFromPoint(x, y)?.closest('.heat-cell[data-date]')
    return { date: node?.dataset.date, label: node?.getAttribute('aria-label') }
  }, point)
  expect(underPointer.date).toBeTruthy()
  expect(underPointer.date).not.toBe(before)
  await expect(tooltip(page)).toHaveText(underPointer.label)
  await expectTipInFront(page)
  await page.mouse.move(point.x + 8, point.y)
  await expect(tooltip(page)).toBeHidden()
  await cell.hover()
  await page.mouse.move(0, 0)
  await expect(tooltip(page)).toBeHidden()
})

test('键盘聚焦引发自动滚动后提示保留，窗口刷新保留焦点并更新字数', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await ready(page)
  await page.mouse.move(0, 0)
  const oldest = page.locator('.heatmap-grid .heat-cell[data-date]').first()
  await oldest.focus()
  await layoutFrame(page)
  await expect(oldest).toBeFocused()
  await expect(tooltip(page)).toHaveText(await oldest.getAttribute('aria-label'))
  await page.keyboard.press('ArrowRight')
  const focused = page.locator('.heatmap-grid .heat-cell:focus')
  await expect(focused).toHaveAttribute('data-week', '1')
  await expect(tooltip(page)).toHaveText(await focused.getAttribute('aria-label'))
  await todayCell(page).focus()
  await layoutFrame(page)
  await seedDays(page, [[0, 12345]])
  await expect(todayCell(page)).toHaveAttribute('data-words', '12345')
  await expect(todayCell(page)).toBeFocused()
  await expect(tooltip(page)).toHaveText('今天 · 写了 12,345 字')
  // A real library update also refreshes the panel; opening its dialog must not leave the tooltip on top.
  await page.keyboard.press('Control+Alt+KeyN')
  const dialog = page.getByRole('dialog', { name: '记灵感', exact: true })
  await expect(dialog).toBeVisible()
  await expect(tooltip(page)).toBeHidden()
  await dialog.getByRole('textbox', { name: '灵感', exact: true }).fill('刷新统计时保留日期焦点')
  await dialog.getByRole('textbox', { name: '灵感', exact: true }).press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(todayCell(page)).toBeFocused()
  await expect(tooltip(page)).toHaveText('今天 · 写了 12,345 字')
  await page.locator('.heatmap-grid-wrap').evaluate((node) => { node.scrollLeft = 0 })
  await layoutFrame(page)
  await expect(tooltip(page)).toBeHidden()
  await openDrawer(page)
  await page.getByRole('link', { name: '设置', exact: true }).focus()
  await expect(tooltip(page)).toBeHidden()
})

test('静止悬停时刷新数据更新提示并保留横向位置，离开首页清理提示', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await ready(page)
  const cell = page.locator('.heatmap-grid .heat-cell[data-week="10"][data-row="0"]')
  await cell.hover()
  const wrap = page.locator('.heatmap-grid-wrap')
  const left = await wrap.evaluate((node) => node.scrollLeft)
  await seedDays(page, [[0, 500]])
  await expect(todayCell(page)).toHaveAttribute('data-words', '500')
  expect(await wrap.evaluate((node) => node.scrollLeft)).toBe(left)
  await expect(tooltip(page)).toHaveText(await cell.getAttribute('aria-label'))
  await openDrawer(page)
  await page.getByRole('link', { name: '写作', exact: true }).click()
  await expect(tooltip(page)).toHaveCount(0)
  await expect(page.locator('.heat-tooltip:popover-open')).toHaveCount(0)
})

test('桌面滚动容器顶部的日期提示不会被标题栏裁切', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 900, height: 220 })
  await page.goto('/')
  await ready(page)
  await page.locator('html').evaluate((node) => node.classList.add('desktop'))
  const cell = page.locator('.heatmap-grid .heat-cell[data-week="51"][data-row="0"]')
  await cell.hover()
  await page.locator('.page').evaluate((node) => {
    const cell = document.querySelector('.heatmap-grid .heat-cell[data-week="51"][data-row="0"]')
    node.scrollTop += cell.getBoundingClientRect().top - node.getBoundingClientRect().top - 12
  })
  await cell.hover()
  await expect(tooltip(page)).toHaveText(await cell.getAttribute('aria-label'))
  await expectTipInFront(page)
  await page.screenshot({ path: info.outputPath('home-heatmap-desktop-top.png'), animations: 'disabled' })
})

test('首尾日期在缩放和窄视口中完整可见，视口变化后聚焦提示重新定位', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('new-world:language', 'en'))
  await page.goto('/')
  await ready(page)
  const session = await page.context().newCDPSession(page)
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 420 })
    for (const cell of [page.locator('.heatmap-grid .heat-cell[data-date]').first(), todayCell(page)]) {
      await cell.focus()
      await layoutFrame(page)
      await expect(tooltip(page)).toHaveText(await cell.getAttribute('aria-label'))
      await expectTipInFront(page)
    }
    // Zoom changes the CSS viewport and pixel density, without changing the app's layout styles.
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: Math.floor(width / 1.5), height: 420, deviceScaleFactor: 1.5, mobile: false,
    })
    await todayCell(page).scrollIntoViewIfNeeded()
    await layoutFrame(page)
    await expectTipInFront(page)
    await page.screenshot({ path: info.outputPath(`home-heatmap-zoom-${width}.png`), animations: 'disabled' })
    await session.send('Emulation.clearDeviceMetricsOverride')
  }
})

test('热力图在不同宽度下完整显示左侧月份标签', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.setFixedTime(new Date('2026-11-23T12:00:00Z'))
  const wrap = page.locator('.heatmap-grid-wrap')
  const firstVisibleMonthFits = () => wrap.evaluate((node) => {
    const bounds = node.getBoundingClientRect()
    for (const label of node.querySelectorAll('.month')) {
      if (!label.textContent || getComputedStyle(label).visibility === 'hidden') continue
      const range = document.createRange()
      range.selectNodeContents(label)
      const text = range.getBoundingClientRect()
      if (text.right > bounds.left && text.left < bounds.right) {
        return text.left >= bounds.left && text.right <= bounds.right
      }
    }
    return false
  })

  for (const width of [390, 804, 1280]) {
    await page.setViewportSize({ width, height: 740 })
    await page.goto('/')
    await ready(page)
    await page.evaluate(() => document.fonts.ready)
    await expect.poll(firstVisibleMonthFits).toBe(true)
    if (width < 1280) {
      // Place the scroll edge in the middle of a month label.
      await wrap.evaluate((node) => {
        const labels = Array.from(node.querySelectorAll('.month')).filter((label) => label.textContent)
        const range = document.createRange()
        range.selectNodeContents(labels[2])
        const text = range.getBoundingClientRect()
        node.scrollLeft += text.left + text.width / 2 - node.getBoundingClientRect().left
      })
      await expect.poll(firstVisibleMonthFits).toBe(true)
    }
    await wrap.evaluate((node) => { node.scrollLeft = 0 })
    const months = wrap.locator('.month')
    await expect(months.first()).toBeVisible()
    await expect(months.nth(1)).toBeVisible()
    const first = await months.first().boundingBox()
    const second = await months.nth(1).boundingBox()
    expect(first.x + first.width).toBeLessThanOrEqual(second.x)
    await expect.poll(firstVisibleMonthFits).toBe(true)
  }
})

test.describe('手机视口', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 })

  test('首页热力图无横向溢出，内部可横向滚动且点按显示提示', async ({ page }) => {
    await page.goto('/')
    await ready(page)
    await seedDays(page, [[0, 120], [-1, 80], [-2, 60]])
    await expect(streak(page)).toHaveText('3')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const wrap = page.locator('.heatmap-grid-wrap')
    expect(await wrap.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
    await todayCell(page).tap()
    await expect(tooltip(page)).toBeVisible()
    await expect(tooltip(page)).toContainText('写了 120 字')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
})

test.describe('本地日历边界', () => {
  test.use({ timezoneId: 'Asia/Shanghai' })

  test('跨年时不用重载，今日、连续天数、读屏标签及键盘同步更新 @webkit', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-31T23:59:05+08:00') })
    await page.goto('/')
    await ready(page)
    await seedDays(page, [[0, 9], [-1, 6]])
    await expect(streak(page)).toHaveText('2')
    await todayCell(page).focus()
    await page.clock.fastForward(60_000)
    await expect(todayCell(page)).toHaveAttribute('data-date', '2027-01-01')
    await expect(todayCell(page)).toBeFocused()
    await expect(todayCell(page)).toHaveAttribute('role', 'img')
    await expect(todayCell(page)).toHaveAttribute('aria-current', 'date')
    await expect(todayCell(page)).toHaveAttribute('aria-description', /2027年1月1日/)
    const last = page.locator('.heat-cell[data-date="2026-12-31"]')
    await expect(last).toHaveAttribute('aria-label', /2026年12月31日.*9/)
    await expect(streak(page)).toHaveText('2')
    await page.clock.fastForward(24 * 3600_000)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(streak(page)).toHaveText('0')
    await expect(todayCell(page)).toHaveAttribute('data-date', '2027-01-02')
  })

  test('从周日进入周一重建 53 周，键盘留在选中的历史日期', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-27T23:59:05+08:00') })
    await page.goto('/')
    await ready(page)
    const old = page.locator('.heat-cell[data-date="2026-12-20"]')
    await old.focus()
    await expect(old).toHaveAttribute('data-week', '51')
    await page.clock.fastForward(60_000)
    await expect(todayCell(page)).toHaveAttribute('data-date', '2026-12-28')
    await expect(old).toBeFocused()
    await expect(old).toHaveAttribute('data-week', '50')
    await expect(page.locator('.heatmap-grid .heat-cell')).toHaveCount(371)
    await expect(page.locator('.heatmap-grid [tabindex="0"]')).toHaveCount(1)
    await expect(page.locator('.heat-cell.future')).toHaveCount(6)
  })
})

test('切换时区后重新获得焦点，统计和日期采用新时区，历史不被改写', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Changing the timezone in an already open context requires CDP')
  await page.clock.setFixedTime(new Date('2027-01-01T03:30:00Z'))
  await page.goto('/')
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' })
  await ready(page)
  await seedDays(page, [[0, 2], [-1, 11]])
  await expect(todayCell(page)).toHaveAttribute('data-date', '2027-01-01')
  await expect(streak(page)).toHaveText('2')
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(todayCell(page)).toHaveAttribute('data-date', '2026-12-31')
  await expect(todayCell(page)).toHaveAttribute('data-words', '11')
  await expect(streak(page)).toHaveText('1')
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' })
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(todayCell(page)).toHaveAttribute('data-date', '2027-01-01')
  await expect(todayCell(page)).toHaveAttribute('data-words', '2')
})

test('同日重新聚焦先核对写作数据，数值未变不再遍历整年日格 @webkit @firefox', async ({ page }) => {
  await page.goto('/')
  await ready(page)
  const refresh = () => page.locator('.heatmap-grid').evaluate(async grid => {
    const query = grid.querySelectorAll
    const getAll = IDBObjectStore.prototype.getAll
    let visited = 0
    grid.querySelectorAll = function (selector) {
      const result = query.call(this, selector)
      if (selector.includes('heat-cell')) visited += result.length
      return result
    }
    try {
      await new Promise((resolve, reject) => {
        IDBObjectStore.prototype.getAll = function (...args) {
          const results = getAll.apply(this, args)
          if (this.name === 'writingDays') {
            this.transaction.addEventListener('complete', resolve, { once: true })
            this.transaction.addEventListener('abort', () => reject(this.transaction.error), { once: true })
          }
          return results
        }
        window.dispatchEvent(new Event('focus'))
      })
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      return visited
    } finally {
      IDBObjectStore.prototype.getAll = getAll
      delete grid.querySelectorAll
    }
  })
  expect(await refresh()).toBe(0)
  await seedDays(page, [[0, 23], [-1, 87]])
  await expect(todayCell(page)).toHaveAttribute('data-words', '23')
  await todayCell(page).focus()
  expect(await refresh()).toBe(0)
  // A different distribution with the same sum, peak and number of dates is still a change.
  await seedDays(page, [[0, 87], [-1, 23]])
  await expect(todayCell(page)).toHaveAttribute('data-words', '87')
  await expect(todayCell(page)).toBeFocused()
  await expect(tooltip(page)).toHaveText('今天 · 写了 87 字')
  expect(await refresh()).toBe(0)
})
