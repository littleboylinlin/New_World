import { test, expect } from './app-test.mjs'
import { seedBrief } from './brief-fixture.mjs'
import { newWritingNovel } from './writing-motion-helpers.mjs'
import { saveNow } from './editor-helpers.mjs'

const value = page => page.locator('.stat-total .stat-value')
const body = page => page.locator('.editor-paper .novel-body').first()

async function counted(page) {
  await page.addInitScript(() => {
    window.traffic = { batches: 0, counters: 0, lookups: 0 }
    const getAll = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'chapters') window.traffic.batches++
      if (this.name === 'writingDays') window.traffic.lookups++
      return getAll.apply(this, args)
    }
    const Worker = window.Worker
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args)
        if (args[1]?.name === 'count-worker') window.traffic.counters++
      }
    }
  })
  await page.goto('/')
  await expect(value(page)).toHaveText('0')
  const data = await page.evaluate(seedBrief, { length: 52 })
  await page.reload()
  // Both versions count. Each has 12 + 22 Chinese characters plus 50 two-word chapters.
  await expect(value(page)).toHaveText('268')
  return data
}

test('未经修改的书库重新获得焦点不读取全库章节，跨标签保存后合计和热力图更新 @webkit @firefox', async ({ page, context }) => {
  const data = await counted(page)
  const before = await page.evaluate(() => window.traffic)
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => page.evaluate(() => window.traffic.lookups)).toBeGreaterThan(before.lookups + i)
  }
  const focused = await page.evaluate(() => window.traffic)
  expect(focused.batches).toBe(before.batches)
  expect(focused.counters).toBe(before.counters)
  const editor = await context.newPage()
  await editor.goto('/' + data.middle)
  await expect(body(editor)).toHaveText(data.current)
  await body(editor).fill('星'.repeat(27))
  await saveNow(editor)
  await expect(editor.locator('.save-status')).toHaveText('已保存')
  await page.bringToFront()
  await expect(value(page)).toHaveText('273')
  await expect(page.locator('.heat-cell.today')).toHaveAttribute('data-words', '5')
  await editor.close()
})

test('单章保存使用已提交修订的计数，不重新打开全库正文', async ({ page }) => {
  const data = await counted(page)
  const before = await page.evaluate(() => window.traffic)
  await page.goto('/' + data.middle)
  await expect(body(page)).toHaveText(data.current)
  await body(page).fill('Two words')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await page.goto('/#/')
  await expect(value(page)).toHaveText('248')
  const after = await page.evaluate(() => window.traffic)
  expect(after.batches).toBe(before.batches)
  expect(after.counters).toBe(before.counters)
})

test('无法创建后台线程时按批次重建，完整首页及最近作品先可用', async ({ page }) => {
  await page.addInitScript(() => {
    const Worker = window.Worker
    window.Worker = class extends Worker {
      constructor(...args) {
        if (args[1]?.name === 'count-worker') throw new Error('offline worker')
        super(...args)
      }
    }
  })
  await counted(page)
  const stats = await page.evaluate(() => window.traffic)
  expect(stats.batches).toBeGreaterThan(1)
  await expect(page.locator('.heat-cell.today')).toBeVisible()
  await expect(page.locator('.recent-projects')).toBeVisible()
})

test('首页隐藏时暂缓统计，重新显示后读取跨窗口最新字数', async ({ page, context }) => {
  const data = await counted(page)
  const before = await page.evaluate(() => {
    // Headless browsers can keep both pages visible. Follow a real save through
    // its message, even when the hidden page deliberately skips rendering it.
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    const channel = new BroadcastChannel('new-world:chapter-count-generation')
    channel.onmessage = ({ data }) => {
      if (data.row?.words !== 31) return
      window.receivedCount = true
      channel.close()
    }
    return window.traffic.lookups
  })
  const editor = await context.newPage()
  await editor.goto('/' + data.middle)
  await expect(body(editor)).toHaveText(data.current)
  await body(editor).fill('潮'.repeat(31))
  await saveNow(editor)
  await expect(editor.locator('.save-status')).toHaveText('已保存')
  await expect.poll(() => page.evaluate(() => window.receivedCount)).toBe(true)
  expect(await page.evaluate(() => window.traffic.lookups)).toBe(before)
  await page.bringToFront()
  await page.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(value(page)).toHaveText('277')
  await expect(page.locator('.heat-cell.today')).toHaveAttribute('data-words', '9')
  await editor.close()
})

test('字数统计随应用加载，打开书库时无需额外下载脚本且由后台完成 @webkit @firefox', async ({ page }) => {
  const external = [], errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (request.url().includes('count-worker') && /^https?:/.test(request.url())) external.push(request.url())
  })
  await counted(page)
  const { counters, batches } = await page.evaluate(() => window.traffic)
  expect(external).toEqual([])
  expect(counters).toBeGreaterThan(0)
  expect(batches).toBe(0)
  expect(errors).toEqual([])
})

test('新书保存后返回首页不再启动计数线程，立即刷新后统计仍正确 @webkit @firefox', async ({ page }) => {
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto('/')
  await newWritingNovel(page, '渡口')
  await body(page).fill('渡口的风')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await page.evaluate(() => {
    window.newScans = 0
    const Worker = window.Worker
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args)
        if (args[1]?.name === 'count-worker') window.newScans++
      }
    }
  })
  await page.locator('#home-link').click()
  await expect(value(page)).toHaveText('4')
  expect(await page.evaluate(() => window.newScans)).toBe(0)
  await page.reload()
  await expect(value(page)).toHaveText('4')
  expect(errors).toEqual([])
})
