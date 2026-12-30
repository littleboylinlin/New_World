import { test, expect } from './app-test.mjs'
import { editorAction, moveChapter, openChapterList, saveNow, workAction } from './editor-helpers.mjs'
import { chapterText, newWritingNovel } from './writing-motion-helpers.mjs'
import { openCompareTab, paragraph, reachable, seedChapters, seedEdition } from './split-helpers.mjs'
import { databaseSnapshot, projectFixture, seedProject } from './project-fixture.mjs'
import { pixel } from './fixtures.mjs'

const handoff = page => page.getByRole('dialog', { name: '改稿交接', exact: true })
const view = page => page.getByRole('dialog', { name: '正文对照', exact: true })
const run = page => handoff(page).getByRole('button', { name: '开始对照', exact: true })
const rows = page => handoff(page).locator('.handoff-row')
const summary = page => handoff(page).locator('.handoff-summary')
const old = [
  ['开场', [paragraph('The seawall was quiet.')]],
  ['灯塔', [paragraph('The old lamp.'), paragraph('A thin beam crossed the water.'), paragraph('The end.')]],
  ['回声', [paragraph('Echo by the river.')]],
  ['回声', [paragraph('Echo by the wood.')]],
  ['归航', [paragraph('Back at sea.')]],
  ['删去的尾声', [paragraph('An old ending.')]],
]
const next = [
  ['新增序章', [paragraph('A new prologue.')]],
  ['归航', [paragraph('Back at sea.')]],
  ['灯塔', [paragraph('The new lamp.'), paragraph('A thin beam crossed the water.'), paragraph('Moon.'), paragraph('The end.')]],
  ['重逢', [paragraph('The seawall was quiet.')]],
  ['回声', [paragraph('Echo by the wood.')]],
  ['回声', [paragraph('Echo by the river.')]],
]

async function versions(page, before = old, after = next) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await seedChapters(page, before, '北海航线')
  await seedEdition(page, '交稿版', after)
}

async function open(page) {
  await workAction(page, '改稿交接')
  await expect(run(page)).toBeEnabled()
  await run(page).click()
  await expect(summary(page)).toBeVisible()
}

test('交接页仅从同书选择已保存版本，精确配对与相对顺序、重名、增删候选都可检查且不改库', async ({ page }, info) => {
  await versions(page)
  await page.evaluate(seedProject, projectFixture('original', pixel.toString('base64')))
  const before = await page.evaluate(databaseSnapshot)
  expect(before.editions.length).toBeGreaterThan(2)
  await open(page)
  const dialog = handoff(page)
  await expect(dialog).toContainText('仅使用已保存')
  await expect(dialog.getByRole('combobox', { name: '前稿', exact: true }).locator('option')).toHaveText(['编辑稿', '交稿版'])
  await expect(dialog.getByRole('combobox', { name: '后稿', exact: true }).locator('option')).toHaveText(['编辑稿', '交稿版'])
  await expect(dialog).not.toContainText('旧稿中的灯塔')
  await expect(dialog).not.toContainText('A thin beam crossed the water.')
  await expect(dialog.locator('[contenteditable=true]')).toHaveCount(0)
  await expect(summary(page)).toContainText('已配对 2')
  await expect(summary(page)).toContainText('新增候选 4')
  await expect(dialog.locator('.handoff-columns')).toContainText('编辑稿 · 6 章 · 29 字')
  await expect(dialog.locator('.handoff-columns')).toContainText('交稿版 · 6 章 · 30 字 (+1)')
  await expect(summary(page)).toContainText('删除候选 4')
  await expect(summary(page)).toContainText('顺序变化 2')
  await expect(rows(page)).toHaveCount(10)
  await expect(rows(page).filter({ hasText: '重逢' })).toContainText('改名')
  await expect(rows(page).filter({ hasText: '重名' })).toHaveCount(4)
  await expect(rows(page).filter({ hasText: '灯塔' })).toHaveCount(2)
  await page.screenshot({ path: info.outputPath('handoff-summary.png') })
  const filter = dialog.getByRole('combobox', { name: '查看范围' })
  await filter.selectOption('moved')
  await expect(rows(page)).toHaveCount(2)
  await filter.selectOption('removed')
  await expect(rows(page)).toHaveCount(4)
  const search = dialog.getByRole('searchbox', { name: '搜索章名' })
  await search.fill('尾声')
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page)).toContainText('删去的尾声')
  await rows(page).getByRole('button', { name: '查看正文' }).click()
  await expect(view(page)).toContainText('An old ending.')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
})

test('手动配对先看纯文本差异，逐处核对、解除和重置都只影响这次交接', async ({ page }, info) => {
  await versions(page)
  const panel = await openCompareTab(page)
  const openButton = panel.getByRole('button', { name: '改稿交接', exact: true })
  await openButton.focus()
  await page.keyboard.press('Enter')
  await run(page).click()
  const dialog = handoff(page)
  const before = await page.evaluate(databaseSnapshot)
  const lamp = rows(page).filter({ hasText: '灯塔' })
  await lamp.first().getByRole('button', { name: '配对…' }).click()
  const right = dialog.getByRole('combobox', { name: '后稿未配对章' })
  await expect(right).toBeFocused()
  const pair = dialog.getByRole('button', { name: '确认配对' })
  await expect(pair).toBeDisabled()
  await right.selectOption({ label: '03 · 灯塔' })
  await dialog.getByRole('button', { name: '先看正文' }).click()
  await expect(view(page)).toContainText('The old lamp.')
  await expect(view(page)).toContainText('The new lamp.')
  await expect(view(page).locator('mark')).toHaveCount(2)
  await expect(view(page).locator('mark').first()).toHaveText('The old lamp.')
  await view(page).getByRole('button', { name: '下一处' }).click()
  await expect(view(page).locator('mark')).toHaveText('Moon.')
  await view(page).getByRole('button', { name: '上一处' }).click()
  await view(page).screenshot({ path: info.outputPath('handoff-text.png') })
  await view(page).getByRole('button', { name: '全文' }).click()
  await expect(view(page).locator('mark')).toHaveCount(0)
  await expect(view(page)).toContainText('Moon.')
  await page.keyboard.press('Escape')
  await expect(lamp).toHaveCount(2)
  await pair.click()
  await expect(lamp).toHaveCount(1)
  await expect(lamp).toContainText('手动配对')
  await expect(lamp).toContainText('正文有变')
  await expect(lamp).toContainText('12 字 (+1)')
  await expect(summary(page)).toContainText('已配对 3')
  await lamp.getByRole('button', { name: '解除配对' }).click()
  await expect(lamp).toHaveCount(2)
  await rows(page).filter({ hasText: '重逢' }).getByRole('button', { name: '解除配对' }).click()
  await expect(summary(page)).toContainText('已配对 1')
  await dialog.getByRole('button', { name: '还原自动配对' }).click()
  await expect(summary(page)).toContainText('已配对 2')
  await page.keyboard.press('Escape')
  await expect(openButton).toBeFocused()
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
})

async function alterRecord(page, change) {
  await page.evaluate(async change => {
    const db = await new Promise(resolve => { const q = indexedDB.open('new-world-library'); q.onsuccess = () => resolve(q.result) })
    const stores = ['editions', 'chapters']
    async function read(name) {
      return new Promise(resolve => {
        const q = db.transaction(name).objectStore(name).getAll()
        q.onsuccess = () => resolve(q.result)
      })
    }
    const versions = (await read('editions')).sort((a, b) => a.createdAt - b.createdAt)
    const record = (await read('chapters')).find(item => item.editionId === versions[1].id && item.id === versions[1].chapters[0].id)
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(record.content)))
    const sourceHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
    const tx = db.transaction(stores, 'readwrite')
    const chapters = tx.objectStore('chapters')
    const key = [record.library, record.bookId, record.editionId, record.id]
    if (change === 'deleteVersion') tx.objectStore('editions').delete(key.slice(0, 3))
    else if (change === 'deleteChapter') chapters.delete(key)
    else {
      if (change === 'edit') record.content.content[0].content[0].text = 'A different paragraph.'
      if (change === 'sameRevisionNotes') record.readingAnnotations.items[0].anchor.quote = 'B'
      if (change === 'corrupt') record.content = { type: 'invented' }
      if (change === 'notes') {
        const anchor = { version: 1, kind: 'document', from: 1, to: 2, sourceHash, quote: 'A' }
        const variants = [anchor, { ...anchor, sourceHash: '0'.repeat(64) }, { ...anchor, quote: 'B' }, { ...anchor, to: 1000000 }]
        record.readingAnnotations = { revision: 7, items: variants.map(data => ({
          id: crypto.randomUUID(), text: 'CONFIDENTIAL ANNOTATION', color: '#a1b2c3', collapsed: false,
          display: 'inline', createdAt: 100000000, anchor: data,
        })) }
      }
      if (change === 'badNotes') record.readingAnnotations = { revision: 1, items: [{ anchor: 'damaged', text: 'PRIVATE' }] }
      chapters.put(record)
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  }, change)
}

test('用锚点、原文和范围识别失效批注，任何时候都不显示批注内容或图片数据', async ({ page }) => {
  await versions(page)
  await alterRecord(page, 'notes')
  const before = await page.evaluate(databaseSnapshot)
  await open(page)
  await handoff(page).getByRole('combobox', { name: '查看范围' }).selectOption('annotations')
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page)).toContainText('有效批注 1')
  await expect(rows(page)).toContainText('失效批注 3')
  await expect(handoff(page)).not.toContainText('CONFIDENTIAL')
  await rows(page).getByRole('button', { name: '查看正文' }).click()
  await expect(view(page)).toContainText('A new prologue.')
  await expect(view(page)).not.toContainText('CONFIDENTIAL')
  await expect(view(page).locator('img,iframe,script')).toHaveCount(0)
  await page.keyboard.press('Escape')
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
  await page.keyboard.press('Escape')
  await alterRecord(page, 'badNotes')
  await open(page)
  await expect(rows(page).filter({ hasText: '新增序章' })).toContainText('批注数据无法读取')
  await expect(handoff(page)).not.toContainText('PRIVATE')
})

test('打开正文前复核版本和章节，内容改变或版本删除时停止并允许重新读取', async ({ page }) => {
  await versions(page)
  await open(page)
  await alterRecord(page, 'edit') // A damaged concurrent writer did not increment the revision.
  await rows(page).filter({ hasText: '新增序章' }).getByRole('button', { name: '查看正文' }).click()
  await expect(handoff(page).getByRole('alert')).toContainText('已变化')
  await expect(view(page)).toHaveCount(0)
  await expect(rows(page)).toHaveCount(0)
  await handoff(page).getByRole('button', { name: '刷新版本' }).click()
  await run(page).click()
  await rows(page).filter({ hasText: '新增序章' }).getByRole('button', { name: '查看正文' }).click()
  await expect(view(page)).toContainText('A different paragraph.')
  await page.keyboard.press('Escape')
  await alterRecord(page, 'deleteVersion')
  const before = await page.evaluate(databaseSnapshot)
  await rows(page).first().getByRole('button', { name: '正文对照' }).click()
  await expect(handoff(page).getByRole('alert')).toContainText('已变化')
  await handoff(page).getByRole('button', { name: '刷新版本' }).click()
  await expect(handoff(page)).toContainText('至少两个')
  await expect(run(page)).toBeDisabled()
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
})

test('恢复稿沿用正文和批注修订号但锚点已失效，不能继续使用旧批注计数 @webkit', async ({ page }) => {
  await versions(page)
  await alterRecord(page, 'notes')
  await open(page)
  const row = rows(page).filter({ hasText: '新增序章' })
  await expect(row).toContainText('有效批注 1')
  await alterRecord(page, 'sameRevisionNotes')
  const restored = await page.evaluate(databaseSnapshot)
  await row.getByRole('button', { name: '查看正文' }).click()
  await expect(handoff(page).getByRole('alert')).toContainText('已变化')
  await expect(view(page)).toHaveCount(0)
  await expect(rows(page)).toHaveCount(0)
  await run(page).click()
  await expect(row).toContainText('失效批注 4')
  await expect(handoff(page)).not.toContainText('CONFIDENTIAL')
  expect(await page.evaluate(databaseSnapshot)).toEqual(restored)
})

test('另一窗口改写交接中未展开的一章，关掉旧正文和概览，其他作品的保存不打断交接 @webkit @firefox', async ({ page, context }) => {
  await versions(page)
  const peer = await context.newPage()
  await peer.goto('/')
  await newWritingNovel(peer, '另一本书')
  await open(page)
  await rows(page).filter({ hasText: '开场' }).getByRole('button', { name: '正文对照' }).click()
  await expect(view(page)).toContainText('The seawall was quiet.')
  await chapterText(peer).fill('Unrelated manuscript.')
  await saveNow(peer)
  await expect(peer.locator('.save-status')).toHaveText('已保存')
  await peer.goto(page.url())
  await expect(chapterText(peer)).toHaveText('The seawall was quiet.')
  await openChapterList(peer)
  await peer.getByRole('button', { name: '灯塔', exact: true }).click()
  await expect(chapterText(peer)).toContainText('The old lamp.')
  await expect(view(page)).toBeVisible()
  await chapterText(peer).fill('The new lamp in the first draft.')
  await saveNow(peer)
  await expect(peer.locator('.save-status')).toHaveText('已保存')
  await expect(view(page)).toHaveCount(0)
  await expect(rows(page)).toHaveCount(0)
  await expect(handoff(page).getByRole('alert')).toContainText('已变化')
  await run(page).click()
  await rows(page).filter({ hasText: '灯塔' }).first().getByRole('button', { name: '查看正文' }).click()
  await expect(view(page)).toContainText('The new lamp in the first draft.')
})

test('另一窗口只重排章序也使交接失效，刷新后采用新的编号 @webkit', async ({ page, context }) => {
  await versions(page)
  await open(page)
  await expect(rows(page).first()).toContainText('01 · 开场')
  const peer = await context.newPage()
  await peer.goto(page.url())
  await expect(chapterText(peer)).toHaveText('The seawall was quiet.')
  await openChapterList(peer)
  await moveChapter(peer, '灯塔', 'up')
  await expect(peer.locator('.chapter-title').first()).toHaveText('灯塔')
  await expect(handoff(page).getByRole('alert')).toContainText('已变化')
  await expect(rows(page)).toHaveCount(0)
  await handoff(page).getByRole('button', { name: '刷新版本' }).click()
  await run(page).click()
  await expect(rows(page).first()).toContainText('01 · 灯塔')
})

test('没有写入通知时回到交接，保留未变的手动配对并核对两边所有章节 @webkit @firefox', async ({ page }) => {
  await versions(page)
  await open(page)
  const dialog = handoff(page)
  await rows(page).filter({ hasText: '灯塔' }).first().getByRole('button', { name: '配对…' }).click()
  await dialog.getByRole('combobox', { name: '后稿未配对章' }).selectOption({ label: '03 · 灯塔' })
  await dialog.getByRole('button', { name: '确认配对' }).click()
  await expect(summary(page)).toContainText('已配对 3')
  await dialog.getByRole('searchbox').fill('灯塔')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await rows(page).getByRole('button', { name: '正文对照' }).click()
  await expect(view(page)).toContainText('The new lamp.')
  // Outside the search results, on the opposite side, with the same revision.
  await alterRecord(page, 'edit')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(view(page)).toHaveCount(0)
  await expect(rows(page)).toHaveCount(0)
  await expect(dialog.getByRole('alert')).toContainText('已变化')
})

async function pauseSummary(page) {
  await versions(page)
  await workAction(page, '改稿交接')
  await expect(run(page)).toBeEnabled()
  await page.evaluate(() => {
    const digest = SubtleCrypto.prototype.digest
    SubtleCrypto.prototype.digest = async function (...args) {
      const value = await digest.apply(this, args)
      if (new TextDecoder().decode(args[1]).includes('The seawall was quiet.')) {
        SubtleCrypto.prototype.digest = digest
        await new Promise(resolve => { window.resumeSummary = resolve })
      }
      return value
    }
  })
  await run(page).click()
  await expect.poll(() => page.evaluate(() => typeof window.resumeSummary)).toBe('function')
}

test('生成概览时失焦返回，不能挂上核对前的快照', async ({ page }) => {
  await pauseSummary(page)
  await alterRecord(page, 'edit')
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    window.resumeSummary()
  })
  await expect(handoff(page).getByRole('alert')).toContainText('已变化')
  await expect(rows(page)).toHaveCount(0)
})

test('关闭仍有待核对任务的交接，下次打开不受迟到的读取影响', async ({ page }) => {
  await pauseSummary(page)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await handoff(page).getByRole('button', { name: '关闭', exact: true }).click()
  await expect(handoff(page)).toHaveCount(0)
  await alterRecord(page, 'edit')
  await open(page)
  await page.evaluate(() => window.resumeSummary())
  await rows(page).filter({ hasText: '新增序章' }).getByRole('button', { name: '查看正文' }).click()
  await expect(view(page)).toContainText('A different paragraph.')
  await expect(handoff(page).getByRole('alert')).toBeHidden()
})

for (const problem of ['deleteChapter', 'corrupt']) {
  test('章节损坏或缺失不能假报增删 · ' + problem, async ({ page }) => {
    await versions(page)
    await alterRecord(page, problem)
    const before = await page.evaluate(databaseSnapshot)
    await workAction(page, '改稿交接')
    await run(page).click()
    await expect(handoff(page).getByRole('alert')).toContainText('章节')
    await expect(rows(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    expect(await page.evaluate(databaseSnapshot)).toEqual(before)
  })
}

test('仅一个版本时明确提示。长稿列表分页，筛选跨页查找，互换和重新选择清除旧结果', async ({ page }) => {
  const entries = Array.from({ length: 36 }, (_, i) => ['第 ' + (i + 1) + ' 章', [paragraph('Chapter ' + (i + 1) + '. ' + 'Harbour lights. '.repeat(900))]])
  await seedChapters(page, entries, '风灯')
  await workAction(page, '改稿交接')
  await expect(handoff(page)).toContainText('至少两个')
  await expect(run(page)).toBeDisabled()
  await page.keyboard.press('Escape')
  await seedEdition(page, '晚稿', [...entries, ['后来', [paragraph('Late.')]]])
  await open(page)
  const dialog = handoff(page)
  await expect(rows(page)).toHaveCount(16)
  await dialog.getByRole('button', { name: '下一页' }).click()
  await expect(rows(page).first()).toContainText('第 17 章')
  await dialog.getByRole('searchbox', { name: '搜索章名' }).fill('后来')
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page)).toContainText('新增候选')
  await dialog.getByRole('button', { name: '互换版本' }).click()
  await expect(rows(page)).toHaveCount(0)
  await run(page).click()
  await expect(summary(page)).toContainText('删除候选 1')
  await expect(dialog.locator('.handoff-columns')).toContainText('字 (−1)')
  const newer = dialog.getByRole('combobox', { name: '后稿', exact: true })
  await newer.selectOption({ label: '晚稿' })
  await expect(run(page)).toBeDisabled()
  await expect(rows(page)).toHaveCount(0)
})

test.describe('English handoff', () => {
  test.use({ locale: 'en-US', colorScheme: 'dark', reducedMotion: 'reduce', viewport: { width: 390, height: 844 } })
  test('only saved chapters from this work are shown, with a keyboard-accessible mobile comparison', async ({ page }, info) => {
    await page.goto('/#/writing')
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeVisible()
    const sample = await page.evaluate(seedProject, projectFixture('original', pixel.toString('base64')))
    await page.goto('/#/original/' + sample.root + '/' + sample.firstEdition)
    await expect(page.getByRole('textbox', { name: 'Chapter text', exact: true })).toBeVisible()
    await workAction(page, 'Draft handoff')
    const sheet = page.getByRole('dialog', { name: 'Draft handoff', exact: true })
    const compare = sheet.getByRole('button', { name: 'Compare drafts', exact: true })
    await expect(compare).toBeEnabled()
    await compare.focus()
    await page.keyboard.press('Space')
    await expect(sheet.locator('.handoff-row')).toHaveCount(2)
    await expect(sheet).not.toContainText('开篇的地点')
    await expect(sheet).not.toContainText('港口插图')
    await expect(sheet).not.toContainText('灯塔亮了')
    expect(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    const text = sheet.getByRole('button', { name: 'Compare text', exact: true })
    await expect.poll(() => reachable(text)).toBe(true)
    await page.screenshot({ path: info.outputPath('handoff-dark.png') })
    await text.focus()
    await page.keyboard.press('Enter')
    const detail = page.getByRole('dialog', { name: 'Compare text', exact: true })
    await expect(detail).toContainText('灯塔亮了')
    await expect(detail).toContainText('[Image omitted]')
    await expect(detail).not.toContainText('港口插图')
    await expect(detail).not.toContainText('开篇的地点')
    await expect(detail.locator('[contenteditable=true], img, iframe, script')).toHaveCount(0)
    expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(text).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
  })
})

test('实际另存独立版本后，即使只改一个词且章名不变，也要人工确认。打开交接不写库或联网', async ({ page }) => {
  await page.goto('/')
  await newWritingNovel(page, 'Harbor Light')
  const original = page.url()
  await chapterText(page).fill('The lighthouse opened at dawn.')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await editorAction(page, '另存为独立版本')
  await page.getByRole('textbox', { name: '版本名' }).fill('修订')
  await page.getByRole('button', { name: '保存独立版本' }).click()
  await expect.poll(() => page.url()).not.toBe(original)
  await expect(chapterText(page)).toHaveText('The lighthouse opened at dawn.')
  await chapterText(page).fill('The lighthouse opened at dusk.')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  const before = await page.evaluate(databaseSnapshot)
  const parent = before.editions.find(edition => edition.name === '编辑稿')
  expect(before.editions.find(edition => edition.name === '修订').copiedFrom).toBe(parent.id)
  const requests = []
  const origin = new URL(page.url()).origin
  page.on('request', request => { if (new URL(request.url()).origin !== origin) requests.push(request.url()) })
  await open(page)
  const dialog = handoff(page)
  await expect(dialog.getByRole('combobox', { name: '前稿', exact: true })).toHaveValue(parent.id)
  await expect(summary(page)).toContainText('已配对 0')
  await expect(rows(page)).toHaveCount(2)
  await rows(page).first().getByRole('button', { name: '配对…' }).click()
  await dialog.getByRole('combobox', { name: '后稿未配对章' }).selectOption({ label: '01 · 第一章' })
  await dialog.getByRole('button', { name: '确认配对' }).click()
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page)).toContainText('正文有变')
  await rows(page).getByRole('button', { name: '正文对照' }).click()
  await expect(view(page).locator('mark')).toHaveText(['The lighthouse opened at dawn.', 'The lighthouse opened at dusk.'])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(chapterText(page)).toHaveText('The lighthouse opened at dusk.')
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
  expect(requests).toEqual([])
  await open(page)
  await expect(summary(page)).toContainText('已配对 0')
})

test('只读事务中断后可重试，不泄漏未完成的报告或改变任何记录', async ({ page }) => {
  await versions(page)
  await workAction(page, '改稿交接')
  await expect(run(page)).toBeEnabled()
  const before = await page.evaluate(databaseSnapshot)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.evaluate(() => {
    const read = IDBIndex.prototype.getAll
    IDBIndex.prototype.getAll = function (...args) {
      const request = read.apply(this, args)
      if (this.name === 'byEdition' && this.objectStore.name === 'chapters' && this.objectStore.transaction.mode === 'readonly') {
        IDBIndex.prototype.getAll = read
        const tx = this.objectStore.transaction
        queueMicrotask(() => tx.abort())
      }
      return request
    }
  })
  await run(page).click()
  await expect(handoff(page).getByRole('alert')).toContainText('请重试')
  await expect(rows(page)).toHaveCount(0)
  await run(page).click()
  await expect(rows(page)).toHaveCount(10)
  await expect(handoff(page).getByRole('alert')).toBeHidden()
  await page.keyboard.press('Escape')
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
  expect(errors).toEqual([])
})

test('文字相同而排版改变时要求手动配对，并标明纯文本视图的范围', async ({ page }) => {
  const plain = paragraph('A voice in the fog.')
  const styled = structuredClone(plain)
  styled.content[0].marks = [{ type: 'italic' }]
  await versions(page, [['初稿', [plain]]], [['改稿', [styled]]])
  await open(page)
  await expect(summary(page)).toContainText('已配对 0')
  await rows(page).first().getByRole('button', { name: '配对…' }).click()
  await handoff(page).getByRole('combobox', { name: '后稿未配对章' }).selectOption({ label: '01 · 改稿' })
  await handoff(page).getByRole('button', { name: '先看正文' }).click()
  await expect(view(page)).toContainText('样式、结构或插图有差异')
  await expect(view(page).locator('pre')).toHaveText(['A voice in the fog.', 'A voice in the fog.'])
  await expect(view(page).locator('mark')).toHaveCount(0)
})

test('分屏聚焦另一本书时只对照该书版本，原文件窗格不显示稿件交接', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 940 })
  await versions(page)
  await page.evaluate(seedProject, projectFixture('original', pixel.toString('base64')))
  await page.reload()
  await expect(chapterText(page)).toContainText('The seawall was quiet.')
  const menu = page.locator('.shell-layer[data-state="open"]')
  async function chooseBook() {
    await page.locator('.work-name').click()
    await menu.getByRole('menuitem', { name: '对照阅读' }).click()
    await menu.getByRole('menuitem', { name: /雾港 · 原创验收/ }).click()
  }
  await chooseBook()
  await menu.getByRole('menuitem', { name: /初稿/ }).click()
  await menu.getByRole('menuitem', { name: /第一章 · 雾港/ }).click()
  await expect(page.getByRole('document', { name: '对照正文' })).toContainText('灯塔亮了')
  await expect(page.locator('.reference-status')).toBeVisible()
  await open(page)
  const options = () => handoff(page).getByRole('combobox', { name: '前稿', exact: true }).locator('option')
  await expect(options()).toHaveText(['初稿', '修订稿'])
  await expect(handoff(page)).toContainText('雾港 · 原创验收')
  await expect(handoff(page)).not.toContainText('北海航线')
  await expect(handoff(page)).not.toContainText('交稿版')
  await page.keyboard.press('Escape')
  await chapterText(page).click()
  await open(page)
  await expect(options()).toHaveText(['编辑稿', '交稿版'])
  await expect(handoff(page)).toContainText('北海航线')
  await expect(handoff(page)).not.toContainText('雾港 · 原创验收')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '关闭对照' }).first().click()
  await chooseBook()
  await menu.getByRole('menuitem', { name: '原文件', exact: true }).click()
  await expect(page.locator('.reference-section')).toContainText('原始字节')
  await expect(page.locator('.reference-status')).toBeVisible()
  await page.locator('.work-name').click()
  await expect(menu.getByRole('menuitem', { name: '对照阅读' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: '改稿交接', exact: true })).toHaveCount(0)
})

test('长章可从任一差异定位两份全文，再回到刚才的差异。未添加额外字符', async ({ page }, info) => {
  const lines = Array.from({ length: 550 }, (_, i) => 'At the quay, hour ' + i + '.')
  const revised = [...lines]
  revised[40] = 'The harbour woke early.'
  revised[415] = 'The tide had turned.'
  revised.splice(510, 0, 'Another vessel arrived.')
  await versions(page, [['潮水', lines.map(paragraph)]], [['涨潮', revised.map(paragraph)]])
  await open(page)
  await rows(page).first().getByRole('button', { name: '配对…' }).click()
  await handoff(page).getByRole('combobox', { name: '后稿未配对章' }).selectOption({ label: '01 · 涨潮' })
  await handoff(page).getByRole('button', { name: '先看正文' }).click()
  const sheet = view(page)
  const text = sheet.locator('pre')
  const full = sheet.getByRole('button', { name: '全文' })
  await sheet.getByRole('button', { name: '下一处' }).click()
  await expect(sheet.locator('mark')).toHaveText([lines[415], revised[415]])
  await full.click()
  expect(await text.allTextContents()).toEqual([lines.join('\n'), revised.join('\n')])
  const located = () => text.evaluateAll(panes => panes.map(pane => {
    const target = pane.querySelector('.handoff-anchor')
    if (!target) return false
    const bounds = pane.getBoundingClientRect()
    const top = target.getBoundingClientRect().top
    return pane.scrollTop > 0 && top >= bounds.top && top < bounds.bottom
  }))
  await expect.poll(located).toEqual([true, true])
  await expect(sheet.locator('.handoff-anchor')).toHaveText([lines[415], revised[415]])
  await sheet.screenshot({ path: info.outputPath('handoff-location.png') })
  await sheet.getByRole('button', { name: '查看差异' }).click()
  await expect(sheet.locator('mark')).toHaveText([lines[415], revised[415]])
  await sheet.getByRole('button', { name: '下一处' }).click()
  await full.click()
  expect(await text.allTextContents()).toEqual([lines.join('\n'), revised.join('\n')])
  await expect.poll(located).toEqual([true, true])
  await expect(sheet.locator('.handoff-anchor')).toHaveText(['', revised[510]])
  await sheet.getByRole('button', { name: '上一处' }).click()
  await expect.poll(located).toEqual([true, true])
  await expect(sheet.locator('.handoff-anchor')).toHaveText([lines[415], revised[415]])
})

test('最后一个请求读到数据但整个只读事务随后中断，不显示未完成的交接', async ({ page }) => {
  await versions(page)
  await workAction(page, '改稿交接')
  await expect(run(page)).toBeEnabled()
  const before = await page.evaluate(databaseSnapshot)
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get
    let reads = 0
    IDBObjectStore.prototype.get = function (...args) {
      const request = get.apply(this, args)
      const tx = this.transaction
      if (this.name === 'editions' && tx.mode === 'readonly' && tx.objectStoreNames.contains('chapters') && ++reads === 2) {
        IDBObjectStore.prototype.get = get
        request.addEventListener('success', () => tx.abort(), { once: true })
      }
      return request
    }
  })
  await run(page).click()
  await expect(handoff(page).getByRole('alert')).toContainText('已中断')
  await expect(rows(page)).toHaveCount(0)
  await run(page).click()
  await expect(rows(page)).toHaveCount(10)
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
})

test('同一稿的保存通知在对照期间到达，旧正文和概览一起失效，刷新后仍可核对', async ({ page }) => {
  await versions(page)
  await page.evaluate(() => {
    const send = EventTarget.prototype.dispatchEvent
    EventTarget.prototype.dispatchEvent = function (event) {
      if (event.type !== 'save' || !event.detail?.chapterId) return send.call(this, event)
      EventTarget.prototype.dispatchEvent = send
      window.deliverSave = () => send.call(this, event)
      return true
    }
  })
  await chapterText(page).fill('A new morning.')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  const before = await page.evaluate(databaseSnapshot)
  await open(page)
  await rows(page).filter({ hasText: '开场' }).getByRole('button', { name: '查看正文' }).click()
  await expect(view(page)).toContainText('A new morning.')
  await page.evaluate(() => window.deliverSave())
  await expect(view(page)).toHaveCount(0)
  await expect(rows(page)).toHaveCount(0)
  await expect(handoff(page).getByRole('alert')).toContainText('已变化')
  await handoff(page).getByRole('button', { name: '刷新版本' }).click()
  await run(page).click()
  await expect(summary(page)).toContainText('已配对 1')
  await expect(handoff(page).getByRole('alert')).toBeHidden()
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
})

test('导入空行与编辑后相同空段应自动配对，格式差异仍需确认', async ({ page }) => {
  await versions(page, [
    ['岸边', [paragraph('Same words.'), { type: 'paragraph', content: [] }, paragraph('After the gap.')]],
    ['灯塔', [paragraph('The same lamp.')]],
  ], [
    ['岸边', [paragraph('Same words.'), { type: 'paragraph' }, paragraph('After the gap.')]],
    ['灯塔', [{ type: 'paragraph', content: [{ type: 'text', text: 'The same lamp.', marks: [{ type: 'italic' }] }] }]],
  ])
  const before = await page.evaluate(databaseSnapshot)
  await open(page)
  await expect(summary(page)).toContainText('已配对 1')
  await expect(rows(page).filter({ hasText: '岸边' })).toHaveCount(1)
  await expect(rows(page).filter({ hasText: '灯塔' })).toHaveCount(2)
  await rows(page).filter({ hasText: '岸边' }).getByRole('button', { name: '正文对照' }).click()
  await expect(view(page)).toContainText('已保存的正文内容和结构相同')
  await page.keyboard.press('Escape')
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
})

test('全半角近似同名的编辑版本在选择、互换、统计与正文对照中始终能区分，原版名保持不变', async ({ page }) => {
  const entries = [['岸边', [paragraph('Same words.')]]]
  await seedChapters(page, entries, '北海航线')
  // Exact duplicates are disallowed by byName, but visually similar forms
  // pasted from different input methods can coexist.
  await page.evaluate(async () => {
    const db = await new Promise(resolve => { const r = indexedDB.open('new-world-library'); r.onsuccess = () => resolve(r.result) })
    const tx = db.transaction('editions', 'readwrite')
    const store = tx.objectStore('editions')
    const read = store.getAll()
    read.onsuccess = () => store.put({ ...read.result[0], name: 'Draft' })
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  })
  await seedEdition(page, 'Ｄｒａｆｔ', entries)
  const before = await page.evaluate(databaseSnapshot)
  await open(page)
  const source = handoff(page).getByRole('combobox', { name: '前稿', exact: true })
  await expect(source.locator('option')).toHaveText(['1 · 当前 · Draft', '2 · Ｄｒａｆｔ'])
  const stats = handoff(page).locator('.handoff-columns')
  await expect(stats).toContainText('1 · 当前 · Draft')
  await expect(stats).toContainText('2 · Ｄｒａｆｔ')
  await handoff(page).getByRole('button', { name: '互换版本', exact: true }).click()
  await expect(source.locator('option:checked')).toHaveText('2 · Ｄｒａｆｔ')
  await run(page).click()
  await rows(page).getByRole('button', { name: '正文对照' }).click()
  await expect(view(page)).toContainText('2 · Ｄｒａｆｔ')
  await expect(view(page)).toContainText('1 · 当前 · Draft')
  await page.keyboard.press('Escape')
  expect(await page.evaluate(databaseSnapshot)).toEqual(before)
})
