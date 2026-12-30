import { readFile } from 'node:fs/promises'
import { expect, test } from './app-test.mjs'
import { chapterHeading, editorAction, openVersion, saveNow } from './editor-helpers.mjs'
import { file } from './fixtures.mjs'
import { chooseImportType } from './navigation-helpers.mjs'
import { chapterText } from './writing-motion-helpers.mjs'
import { openCompareTab, referencePanes, referenceText, settle } from './split-helpers.mjs'

const home = (page) => page.locator('#home-link').click()
const shelf = (page) => page.locator('#writing-link').click()
const recent = (page, title) => page.locator('.recent-link').filter({ hasText: title })
const resume = (page, name) => page.getByRole('link', { name, exact: true })

// Simulate a library restore with no device-local editor preferences. All navigation
// below uses the actual work, version and chapter controls in this new browser context.
async function restoredBooks(page, books) {
  await page.goto('/#/original')
  await expect(page.locator('.empty-shelf')).toBeVisible()
  const first = await page.evaluate(async (books) => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('new-world-library')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    const tx = db.transaction(['books', 'editions', 'chapters'], 'readwrite')
    let first
    const library = 'original'
    for (const [title, versions] of books) {
      const bookId = crypto.randomUUID()
      tx.objectStore('books').add({ library, id: bookId, title, format: 'draft', importedAt: Date.now() })
      for (const [index, [name, entries]] of versions.entries()) {
        const editionId = crypto.randomUUID()
        first ??= '#/original/' + bookId + '/' + editionId
        const chapters = entries.map(([title, text]) => {
          const id = crypto.randomUUID()
          const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
          tx.objectStore('chapters').add({ library, bookId, editionId, id, content, revision: 0 })
          return { title, id }
        })
        tx.objectStore('editions').add({ library, bookId, id: editionId, name, chapters, notes: [], createdAt: index + 1, source: 'blank', revision: 0 })
      }
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
    return first
  }, books)
  await page.goto('/' + first)
  await expect(chapterText(page)).toBeVisible()
}

test.describe('English manuscript', () => {
  test.use({ locale: 'en-US', viewport: { width: 1366, height: 768 } })

  test('最近和写作书架直达编辑稿，原文件可取回，重复转稿有说明并保留各自内容 @firefox', async ({ page }, info) => {
    const source = 'Chapter 1\nI left the lighthouse.'
    const added = ' She found the key.'
    const body = page.getByRole('textbox', { name: 'Chapter text', exact: true })
    const manuscript = resume(page, 'Continue editing “Manuscript” · Chapter 1')
    const original = resume(page, 'View original file')
    await page.goto('/#/original')
    await page.locator('input[type=file]').setInputFiles(file('Last light.txt', source))
    await chooseImportType(page, 'original')
    await page.getByRole('link', { name: 'View Last light', exact: true }).click()
    await page.getByRole('button', { name: 'Convert to manuscript' }).click()
    await expect(body).toContainText('I left the lighthouse.')
    await body.focus()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(added)
    await saveNow(page)
    await expect(page.locator('.save-status')).toHaveText('Saved')
    await home(page)
    await expect(manuscript).toBeVisible()
    await expect(original).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: info.outputPath('recent.png') })
    await recent(page, 'Last light').click()
    await expect(body).toContainText('I left the lighthouse.' + added)
    await shelf(page)
    await expect(manuscript).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: info.outputPath('shelf.png') })
    await page.getByRole('link', { name: 'View Last light', exact: true }).click()
    await expect(body).toContainText(added)
    await shelf(page)
    await original.focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('.reader-panel')).toContainText('I left the lighthouse.')
    await expect(page.locator('.reader-panel')).not.toContainText(added)
    await expect(manuscript).toBeVisible()
    await expect(page.getByText(/Downloading this file excludes your edits/)).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: info.outputPath('original.png') })
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download original file' }).click(),
    ])
    expect(await readFile(await download.path())).toEqual(Buffer.from(source))
    await page.getByRole('button', { name: 'Create a new manuscript from the original' }).click()
    await expect(body).toContainText('I left the lighthouse.')
    await expect(body).not.toContainText(added)
    await home(page)
    await expect(resume(page, 'Continue editing “Manuscript 2” · Chapter 1')).toBeVisible()
    await original.click()
    await page.locator('.version-navigation').getByRole('link', { name: 'Manuscript', exact: true }).click()
    await expect(body).toContainText(added)
    await home(page)
    await manuscript.click()
    await expect(body).toContainText(added)
  })
})

test('跨书切换仍回到各自章和版本 @webkit @firefox', async ({ page }) => {
  await restoredBooks(page, [
    ['黎明', [['编辑稿', [['初稿一', '雾']]], ['校订稿', [['开篇', '海'], ['夜班', '夜航']]]]],
    ['古道', [['编辑稿', [['山口', '云'], ['归来', '桥']]]]],
  ])
  await openVersion(page, '校订稿')
  await page.getByRole('button', { name: '夜班', exact: true }).click()
  await expect(chapterText(page)).toHaveText('夜航')
  await shelf(page)
  await page.getByRole('link', { name: '查看 古道', exact: true }).click()
  await page.getByRole('button', { name: '归来', exact: true }).click()
  await expect(chapterText(page)).toHaveText('桥')
  await home(page)
  await page.reload()
  await expect(resume(page, '继续编辑《校订稿》· 夜班')).toBeVisible()
  await expect(resume(page, '继续编辑《编辑稿》· 归来')).toBeVisible()
  await recent(page, '黎明').click()
  await expect(chapterHeading(page)).toHaveText('夜班')
  await expect(chapterText(page)).toHaveText('夜航')
  await shelf(page)
  await page.getByRole('link', { name: '查看 古道', exact: true }).click()
  await expect(chapterText(page)).toHaveText('桥')
})

test('另一部作品旁只读对照同章后，保留滚动位置、写作选区和接着写摘录 @webkit @firefox', async ({ page }, info) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  const selected = '末尾灯火'
  const manuscript = '长夜开头。' + '雾沿着河岸散开。'.repeat(300) + selected
  await restoredBooks(page, [
    ['河口', [['编辑稿', [['长夜', manuscript]]]]],
    ['来信', [['编辑稿', [['片段', '信封']]]]],
  ])
  const selection = () => chapterText(page).evaluate(node => {
    const { doc, selection: { from, to } } = node.editor.state
    return { from, to, text: doc.textBetween(from, to) }
  })
  await chapterText(page).focus()
  await page.keyboard.press('ControlOrMeta+End')
  for (const _ of selected) await page.keyboard.press('Shift+ArrowLeft')
  const original = await selection()
  expect(original.text).toBe(selected)
  const bookId = new URL(page.url()).hash.split('/')[2]

  await shelf(page)
  await page.getByRole('link', { name: '查看 来信', exact: true }).click()
  await expect(chapterText(page)).toHaveText('信封')
  const panel = await openCompareTab(page)
  const reference = panel.locator('.compare-work').filter({ hasText: '河口' }).locator('.compare-work-entry .compare-entry-open')
  await reference.click()
  await expect(referenceText(page)).toContainText(selected)
  await settle(page)
  const scroll = referencePanes(page).locator('.reference-scroll')
  await scroll.evaluate(node => { node.scrollTop = 720 })
  await expect.poll(() => page.evaluate(id => {
    const { chapters } = JSON.parse(localStorage.getItem('new-world:editor-places'))
    return Object.entries(chapters).find(([key]) => key.split('/')[1] === id)?.[1].scroll
  }, bookId)).toBe(720)
  await page.getByRole('button', { name: '关闭对照' }).click()
  await expect(referencePanes(page)).toHaveCount(0)
  await reference.click()
  await expect(referenceText(page)).toContainText(selected)
  await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBeGreaterThan(680)
  await page.getByRole('button', { name: '关闭对照' }).click()

  await home(page)
  await resume(page, '继续编辑《编辑稿》· 长夜').click()
  await expect(chapterText(page)).toHaveText(manuscript)
  expect(await selection()).toEqual(original)
  const brief = page.locator('.chapter-brief')
  if (!await brief.isVisible()) await page.locator('.nav-toggle').click()
  await brief.locator('summary').click()
  await expect(brief.locator('.brief-current .brief-excerpt')).toContainText(selected)
  await page.screenshot({ path: info.outputPath('resume-after-reference.png'), animations: 'disabled' })
  await brief.getByRole('button', { name: '回到正文', exact: true }).click()
  await expect(chapterText(page)).toBeFocused()
  expect(await selection()).toEqual(original)
  await expect.poll(() => chapterText(page).evaluate(node => {
    const { view, state } = node.editor
    const caret = view.coordsAtPos(state.selection.head)
    const box = node.closest('.editor-scroll').getBoundingClientRect()
    return caret.top >= box.top && caret.bottom <= box.bottom
  })).toBe(true)
  await page.screenshot({ path: info.outputPath('resume-visible-cursor.png'), animations: 'disabled' })
})

test('从最近入口重开并删除版本后转到唯一有效稿 @webkit', async ({ page }) => {
  await restoredBooks(page, [
    ['黎明', [['编辑稿', [['初稿一', '雾']]], ['校订稿', [['开篇', '海'], ['夜班', '夜航']]]]],
  ])
  await openVersion(page, '校订稿')
  await page.getByRole('button', { name: '夜班', exact: true }).click()
  await expect(chapterText(page)).toHaveText('夜航')
  await home(page)
  await resume(page, '继续编辑《校订稿》· 夜班').click()
  await expect(chapterHeading(page)).toHaveText('夜班')
  await expect(chapterText(page)).toHaveText('夜航')
  await editorAction(page, '删除版本')
  await page.getByRole('button', { name: '确认删除版本' }).click()
  await expect(chapterText(page)).toHaveText('雾')
  await shelf(page)
  await expect(resume(page, '继续编辑《编辑稿》· 初稿一')).toBeVisible()
  await expect(resume(page, '继续编辑《校订稿》· 夜班')).toHaveCount(0)
})

test('恢复后章节 ID 失效时落到首章，多版本不明确时先选择 @webkit', async ({ page }) => {
  await restoredBooks(page, [
    ['风向', [['编辑稿', [['晨雾', '港口'], ['码头', '小船']]], ['复校', [['北岛', '潮汐']]]]],
  ])
  await page.getByRole('button', { name: '码头', exact: true }).click()
  await expect(chapterText(page)).toHaveText('小船')
  const [, library, bookId] = new URL(page.url()).hash.split('/')
  await home(page)
  await expect(resume(page, '继续编辑《编辑稿》· 码头')).toBeVisible()
  async function invalidate(property) {
    await page.evaluate(({ library, bookId, property }) => {
      const key = 'new-world:editor-places'
      const places = JSON.parse(localStorage.getItem(key))
      places.writing[library + '/' + bookId][property] = crypto.randomUUID()
      localStorage.setItem(key, JSON.stringify(places))
    }, { library, bookId, property })
    await page.reload()
  }
  await invalidate('chapterId')
  await resume(page, '继续编辑《编辑稿》· 晨雾').click()
  await expect(chapterText(page)).toHaveText('港口')
  await home(page)
  await invalidate('editionId')
  await recent(page, '风向').click()
  await expect(page.getByText('请选择要继续编辑的版本。')).toBeVisible()
  await expect(chapterText(page)).toHaveCount(0)
  await openVersion(page, '复校')
  await expect(chapterText(page)).toHaveText('潮汐')
})

test('同 ID 同修订的异文不沿用已失效的写作选区，重新起笔不会覆盖别人写的段落 @webkit @firefox', async ({ page }) => {
  await restoredBooks(page, [['河上', [['原稿', [['归途', '旧句留在河岸']]]]]])
  const body = chapterText(page)
  await expect(body).toHaveText('旧句留在河岸')
  await body.evaluate(node => node.editor.commands.setTextSelection({ from: 1, to: 3 }))
  const url = page.url()
  await home(page)
  await page.evaluate(async () => {
    const db = await new Promise(resolve => {
      const req = indexedDB.open('new-world-library')
      req.onsuccess = () => resolve(req.result)
    })
    const tx = db.transaction('chapters', 'readwrite')
    const store = tx.objectStore('chapters')
    const get = store.getAll()
    get.onsuccess = () => {
      const [row] = get.result
      row.content.content[0].content[0].text = '新句留在河岸'
      store.put(row)
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  })
  await page.goto(url)
  await expect(body).toHaveText('新句留在河岸')
  expect(await body.evaluate(node => node.editor.state.selection.empty)).toBe(true)
  await body.focus()
  await page.keyboard.insertText('。')
  expect((await body.textContent()).replace('。', '')).toBe('新句留在河岸')
})

test('阅读模式翻章不覆盖最后编辑章，最近封面同样保留入口 @webkit', async ({ page }, info) => {
  await restoredBooks(page, [
    ['万里星光', [['编辑稿', [['开头', '白塔'], ['接着写', '夜空']]]]],
  ])
  await page.getByRole('button', { name: '接着写', exact: true }).click()
  await expect(chapterText(page)).toHaveText('夜空')
  const work = new URL(page.url()).hash.split('/').slice(0, 3).join('/')
  await chapterText(page).evaluate(node => node.editor.commands.setTextSelection({ from: 1, to: 3 }))
  await editorAction(page, '阅读模式')
  await page.locator('.editor-paper .novel-body').first().evaluate(node => node.editor.commands.setTextSelection(1))
  await page.getByRole('button', { name: '开头', exact: true }).click()
  await expect(chapterHeading(page)).toHaveText('开头')
  await home(page)
  await page.goto('/' + work)
  await expect(chapterText(page)).toHaveText('夜空')
  expect(await chapterText(page).evaluate(node => node.editor.state.selection.to)).toBe(3)
  await home(page)
  await page.getByRole('button', { name: '封面', exact: true }).click()
  await expect(page.locator('.recent-covers')).toBeVisible()
  await page.setViewportSize({ width: 375, height: 720 })
  const entry = resume(page, '继续编辑《编辑稿》· 接着写')
  await expect(entry).toBeVisible()
  await entry.scrollIntoViewIfNeeded()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ animations: 'disabled', path: info.outputPath('recent-cover.png') })
  await entry.focus()
  await page.keyboard.press('Enter')
  await expect(chapterText(page)).toHaveText('夜空')
  await expect(chapterText(page)).not.toBeFocused()
})

test('从不带版本的旧作品链接删除唯一空白稿后显示可恢复的作品页 @webkit', async ({ page }) => {
  await restoredBooks(page, [
    ['渡口', [['编辑稿', [['第一章', '初稿']]]]],
  ])
  const work = new URL(page.url()).hash.split('/').slice(0, 3).join('/')
  await page.goto('/' + work)
  await page.reload()
  await expect(chapterText(page)).toHaveText('初稿')
  await editorAction(page, '删除版本')
  await page.getByRole('button', { name: '确认删除版本' }).click()
  await expect(page.getByRole('button', { name: '新建空白编辑稿', exact: true })).toBeVisible()
  await expect(chapterText(page)).toHaveCount(0)
  await page.getByRole('status').filter({ hasText: '移入回收站' }).getByRole('button', { name: '撤销' }).click()
  await expect(chapterText(page)).toHaveText('初稿')
})
