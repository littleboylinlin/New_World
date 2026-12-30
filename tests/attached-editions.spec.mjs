import { expect, test } from './app-test.mjs'
import { editorAction } from './editor-helpers.mjs'
import { bookAction } from './fixtures.mjs'

const work = 'bdcad983-eb20-403b-bfbf-c2c8e22cd87b'
const source = '8a1702aa-6015-4c9d-9b95-5c47cd981523'
const oldEdition = '32baefe1-fba5-4654-b24c-36462076c4eb'
const workPath = '/#/reference/' + work
const oldPath = '/#/reference/' + source + '/' + oldEdition
const text = 'The tide turned at seven.'
const dialog = page => page.getByRole('dialog')

// A library from before the local bridge rejected editions owned directly
// by a secondary source. Insert the old edition separately to simulate a
// concurrent restore while a delete or export dialog is already open.
function library(page, mode = 'read') {
  return page.evaluate(async ({ mode, work, source, oldEdition, text }) => {
    const request = r => new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    const db = await request(indexedDB.open('new-world-library'))
    try {
      const library = 'reference'
      const stores = ['books', 'files', 'editions', 'chapters', 'trash']
      const blob = new Blob(['A strip of coast.'], { type: 'text/plain' })
      const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
      const digest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
      const tx = db.transaction(stores, mode === 'read' ? 'readonly' : 'readwrite')
      const done = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
      if (mode === 'init' || mode === 'swapped') {
        const [parent, child] = mode === 'init' ? [work, source] : [source, work]
        tx.objectStore('books').put({ library, id: parent, title: 'Harbor', format: 'draft', importedAt: 1 })
        tx.objectStore('books').put({ library, id: child, workId: parent, title: 'Coast', originalName: 'Coast.txt',
          format: 'txt', size: blob.size, digest, importedAt: 2 })
        tx.objectStore('files').delete([library, parent])
        tx.objectStore('files').put({ library, id: child, blob })
      }
      if (mode === 'legacy') {
        const id = '263e85bf-042f-4161-925b-f12152951af9'
        tx.objectStore('editions').add({ library, bookId: source, id: oldEdition, name: 'Twilight', notes: ['Old import note'],
          chapters: [{ id, title: 'Opening' }], createdAt: 3, revision: 1, source: 'blank' })
        tx.objectStore('chapters').add({ library, bookId: source, editionId: oldEdition, id, revision: 1,
          content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } })
      }
      const entries = await Promise.all(stores.map(async name => [name, await request(tx.objectStore(name).getAll())]))
      await done
      const data = Object.fromEntries(entries)
      for (const file of [...data.files, ...data.trash.flatMap(entry => entry.files)]) {
        file.blob = [...new Uint8Array(await file.blob.arrayBuffer())]
      }
      return data
    } finally { db.close() }
  }, { mode, work, source, oldEdition, text })
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { window.showSaveFilePicker = undefined })
  await page.goto('/#/settings/backup')
  await expect(page.getByRole('button', { name: '立即备份' })).toBeVisible()
  await library(page, 'init')
})

for (const action of ['移除原文', '删除作品', '导出工程']) {
  test('附加原件在确认期间恢复了旧稿，安全阻止' + action, async ({ page }) => {
    const downloads = []
    page.on('download', file => downloads.push(file.suggestedFilename()))
    if (action === '删除作品') {
      await page.goto('/#/reference')
      await bookAction(page, '删除', 'Harbor')
    } else {
      await page.goto(workPath)
      await page.getByRole('button', { name: action === '移除原文' ? '移除原文' : /导出 New_World 工程/ }).click()
    }
    await expect(dialog(page)).toBeVisible()
    const before = await library(page, 'legacy')
    const submit = { '移除原文': '确认移除原文', '删除作品': '确认删除', '导出工程': '保存工程' }[action]
    await dialog(page).getByRole('button', { name: submit, exact: true }).click()
    await expect(dialog(page).getByRole('alert')).toContainText('旧稿')
    await expect(dialog(page).getByRole('alert')).toContainText('全库备份')
    expect(await library(page)).toEqual(before)
    expect(downloads).toEqual([])
  })
}

test('续写项目可以找到原文旧稿，明确复制到父作品后原稿、原件均保留', async ({ page }, info) => {
  const before = await library(page, 'legacy')
  await page.goto(workPath)
  const list = page.getByRole('list', { name: '原文旧稿' })
  await expect(list).toContainText('Coast')
  await page.locator('.continuation-lists').screenshot({ path: info.outputPath('legacy-zh.png'), animations: 'disabled' })
  await list.getByRole('link', { name: /Twilight/ }).click()
  await expect(page).toHaveURL(oldPath)
  const editor = page.getByRole('textbox', { name: '章节正文' })
  await expect(editor).toHaveText(text)
  expect(await library(page)).toEqual(before)
  await editorAction(page, '复制到续写列表')
  await expect(dialog(page)).toContainText('保留原稿')
  await expect(dialog(page)).toContainText('批注、历史版本')
  await dialog(page).screenshot({ path: info.outputPath('legacy-copy.png'), animations: 'disabled' })
  await dialog(page).getByRole('textbox').fill('Evening')
  await dialog(page).getByRole('button', { name: '复制到续写列表' }).click()
  await expect(page).toHaveURL(new RegExp(workPath + '/[a-f0-9-]{36}$'))
  await expect(editor).toHaveText(text)
  const after = await library(page)
  expect(after.books).toEqual(before.books)
  expect(after.files).toEqual(before.files)
  expect(after.trash).toEqual([])
  expect(after.editions).toHaveLength(2)
  expect(after.editions).toContainEqual(before.editions[0])
  const copy = after.editions.find(e => e.bookId === work)
  expect(copy).toMatchObject({ name: 'Evening', copiedFrom: oldEdition, originalId: source, notes: [] })
  expect(after.chapters).toHaveLength(2)
  expect(after.chapters).toContainEqual(before.chapters[0])
  expect(after.chapters.find(c => c.bookId === work)).toMatchObject({
    editionId: copy.id, id: copy.chapters[0].id, content: before.chapters[0].content,
  })
  await page.goto(oldPath)
  await expect(page.locator('.work-name')).toContainText('Coast')
  await expect(editor).toHaveText(text)
  await editorAction(page, '删除版本')
  await dialog(page).getByRole('button', { name: '确认删除版本' }).click()
  await expect(page).toHaveURL(workPath)
  await expect(page.getByRole('link', { name: 'Evening' })).toBeVisible()
  await expect(list).toHaveCount(0)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page).toHaveURL(oldPath)
  await expect(editor).toHaveText(text)
  expect(await library(page)).toEqual(after)
})

test('英文窄屏能辨认旧稿和保留原稿的操作说明', async ({ page }, info) => {
  await library(page, 'legacy')
  await page.setViewportSize({ width: 390, height: 740 })
  await page.evaluate(() => localStorage.setItem('new-world:language', 'en'))
  await page.reload()
  await page.goto(workPath)
  const list = page.getByRole('list', { name: 'Legacy source drafts' })
  await expect(list.getByRole('link', { name: /Twilight/ })).toBeVisible()
  await expect(page.getByText(/full library backup/i)).toBeVisible()
  await page.locator('.legacy-source-drafts').screenshot({ path: info.outputPath('legacy-en.png'), animations: 'disabled' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('新建续写提交前父作品已变为附加原文，拒绝把新版本写在原文下', async ({ page }) => {
  await page.goto(workPath)
  await page.getByRole('button', { name: '新建续写' }).click()
  await dialog(page).getByRole('textbox').fill('Evening')
  const replaced = await library(page, 'swapped')
  await dialog(page).getByRole('button', { name: '开始续写' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('请在续写项目内创建版本')
  expect(await library(page)).toEqual(replaced)
})

test('原文旧稿和原件先后移入回收站时，停用有缺项的工程导出，全库备份仍可试恢复', async ({ page }, info) => {
  const before = await library(page, 'legacy')
  await page.goto(oldPath)
  await expect(page.getByRole('textbox', { name: '章节正文' })).toHaveText(text)
  await editorAction(page, '删除版本')
  await dialog(page).getByRole('button', { name: '确认删除版本' }).click()
  await page.getByRole('button', { name: '移除原文', exact: true }).click()
  await dialog(page).getByRole('button', { name: '确认移除原文' }).click()
  await expect(page.getByText('当前没有原文。')).toBeVisible()
  const removed = await library(page)
  expect(removed.trash).toHaveLength(2)
  expect(removed.trash.find(entry => entry.kind === 'edition')).toMatchObject({
    bookId: source, editions: before.editions, chapters: before.chapters,
  })
  expect(removed.trash.find(entry => entry.kind === 'original')).toMatchObject({
    bookId: work, files: before.files,
  })
  await page.getByRole('button', { name: /导出 New_World 工程/ }).click()
  await dialog(page).getByRole('button', { name: '保存工程' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('全库备份')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await page.goto('/#/settings/backup')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '立即备份' }).click()
  const path = info.outputPath('legacy.zip')
  await (await download).saveAs(path)
  const file = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '备份体检…' }).click()
  await (await file).setFiles(path)
  await dialog(page).getByRole('button', { name: '在临时空库试恢复' }).click()
  await expect(dialog(page).getByRole('status')).toContainText('已回读全部记录并删除临时库')
  expect(await library(page)).toEqual(removed)
})
