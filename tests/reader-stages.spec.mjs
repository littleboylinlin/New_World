import { pastFirstVisit, withoutRelease, expect, test as appTest } from './app-test.mjs'
import { seedTextWork } from './split-helpers.mjs'
import { measureReader } from './tauri/reader-timings.mjs'

// Playwright's ephemeral WebKit profile can reject binary IndexedDB records.
const test = appTest.extend({
  page: async ({ page, browserName, browser, baseURL }, use) => {
    if (browserName !== 'webkit') return use(page)
    const persistent = await browser.browserType().launchPersistentContext('', { baseURL, locale: 'zh-CN' })
    try {
      await pastFirstVisit(await withoutRelease(persistent))
      await use(await persistent.newPage())
    } finally { await persistent.close() }
  },
})

// Same manuscript shapes as the native benchmark, exercised without claiming
// that a Playwright WebKit session measures the macOS application.
const paragraph = '窗外落了一夜的雨。清晨，街角的铺子卷起竹帘，热气沿着屋檐散开。\n\n远处有人敲了两下门，又静下来，仿佛在等屋内的脚步声。\n\n'
for (const [kind, sample] of [['连续', 'x'], ['分段', paragraph]]) {
  test('原件长文的读取、解码、首帧、首尾选区和全文逐字核对 · ' + kind + ' @webkit', async ({ page }, info) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.goto('/#/writing')
    await expect(page.locator('.empty-shelf')).toBeVisible()
    const text = '跨引擎的正文' + sample.repeat(Math.ceil(300_000 / sample.length)).slice(0, 300_000) + '尾'
    const id = await seedTextWork(page, '旧库手稿', text, 'reference')
    await page.goto('/#/reference/' + id)
    const open = page.getByRole('link', { name: '查看原文 旧库手稿', exact: true })
    const timing = await open.evaluate(measureReader)
    await info.attach('reader-stages.json', { body: JSON.stringify(timing), contentType: 'application/json' })
    for (const field of ['fileRequestMs', 'blobMs', 'decodeMs', 'decodedMs', 'frameMs', 'selectionMs']) {
      expect(timing[field], field).toBeGreaterThanOrEqual(0)
    }
    expect(timing.layoutMs).toBeGreaterThanOrEqual(timing.readerMs)
    expect(timing.height).toBeGreaterThan(768)
    expect(await page.locator('.reading-text').evaluate((node, text) => node.textContent === text, text)).toBe(true)
  })
}

test('网页冷开原文优先读稿，正文就绪后仍会预载编辑器 @webkit @firefox', async ({ page }) => {
  await page.goto('/#/writing')
  await expect(page.locator('.empty-shelf')).toBeVisible()
  const text = paragraph.repeat(1200)
  const id = await seedTextWork(page, '留给明天', text, 'reference')
  await page.addInitScript(bytes => {
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = async function () {
      if (this.size === bytes) {
        // Hold only the manuscript. Simulate a slow disk while the page is idle.
        await new Promise(resolve => { window.finishRead = resolve })
      }
      return read.call(this)
    }
    const observe = new MutationObserver(() => {
      if (document.querySelector('.reading-text')) {
        window.readyAt = performance.now()
        observe.disconnect()
      }
    })
    observe.observe(document, { subtree: true, childList: true })
  }, Buffer.byteLength(text))
  const editor = /\/assets\/editor-view-[\w-]+\.(js|css)$/
  // A full navigation, not a hash change in the already warmed tab.
  await page.goto('/?reader#/reference/' + id + '/original')
  await page.waitForFunction(() => typeof window.finishRead === 'function')
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
    window.finishRead()
    done()
  }))))
  expect(await page.locator('.reading-text').evaluate((el, source) => el.textContent === source, text)).toBe(true)
  const requests = () => page.evaluate(pattern => performance.getEntriesByType('resource')
    .filter(entry => new RegExp(pattern).test(entry.name))
    .map(entry => entry.startTime), editor.source)
  await expect.poll(requests).toHaveLength(2)
  const ready = await page.evaluate(() => window.readyAt)
  for (const start of await requests()) expect(start).toBeGreaterThanOrEqual(ready)
})
