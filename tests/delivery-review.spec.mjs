import { readFile } from 'node:fs/promises'
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js'
import { test, expect } from './app-test.mjs'
import { editWorkInformation, editorAction } from './editor-helpers.mjs'
import { startWork } from './navigation-helpers.mjs'
import { databaseSnapshot } from './project-fixture.mjs'
import { manuscript, openSource } from './text-import-helpers.mjs'
import { file } from './fixtures.mjs'

const lines = [
  'Chapter One', 'The colour of the harbor, the color of the harbour.', '', '', '“It’s almost midnight.',
  'Chapter II', 'He said "Good night." By Marina Bell.', 'A grey sky above the gray sea.',
  'Epilogue', 'The theatre, the theater.',
]
const review = page => page.getByRole('dialog', { name: '交稿检查', exact: true })
const output = page => page.getByRole('dialog', { name: '导出编辑稿', exact: true })
const check = page => output(page).getByRole('button', { name: '交稿检查', exact: true })
const metadata = page => page.getByRole('dialog', { name: '编辑作品信息' })
const source = file('The Lookout.txt', lines.join('\n'))

async function prepare(page) {
  await openSource(page, source)
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toContainText('The colour')
  await editWorkInformation(page)
  await metadata(page).getByLabel('书稿语言', { exact: true }).selectOption('en')
  await metadata(page).getByLabel('作者', { exact: true }).fill('Marina Bell')
  await metadata(page).getByLabel('作品简介', { exact: true }).fill('The signal has gone.')
  await metadata(page).locator('.work-exceptions summary').click()
  await metadata(page).getByLabel('拼法例外', { exact: true }).fill('grey\nÉlodie\nO’Neill')
  await metadata(page).getByRole('button', { name: '保存作品信息', exact: true }).click()
  await expect(metadata(page)).toBeHidden()
  await page.reload()
  await expect(manuscript(page)).toContainText('The colour')
}

test('交稿检查只读所选章节。定位空行、引号、拼法、正文署名，预览实际嵌入字段', async ({ page }, info) => {
  await prepare(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const before = await page.evaluate(databaseSnapshot)
  expect(before.books[0].metadata.spellingExceptions).toEqual(['grey', 'Élodie', 'O’Neill'])
  await editorAction(page, '导出')
  await output(page).getByRole('radio', { name: 'EPUB', exact: true }).check()
  await output(page).getByRole('checkbox', { name: 'Epilogue', exact: true }).uncheck()
  await check(page).focus()
  await page.keyboard.press('Enter')
  const report = review(page)
  await expect(report).toContainText('Chapter One')
  await expect(report).toContainText('Chapter II')
  await expect(report).not.toContainText('Epilogue')
  await expect(report).toContainText('Marina Bell')
  await expect(report).toContainText('The signal has gone.')
  await expect(report).toContainText('第 3 行起连续 2 行空白')
  await expect(report).toContainText('第 5 行附近的引号')
  await expect(report).toContainText('直双引号和弯双引号')
  await expect(report).toContainText('正文第 2 行含作者名')
  await expect(report).toContainText('Élodie')
  const variants = report.locator('.delivery-variants')
  await expect(variants).toContainText('colour')
  await expect(variants).toContainText('color')
  await expect(variants).toContainText('harbour')
  await expect(variants).not.toContainText('gray')
  await expect(variants).not.toContainText('theatre')
  await report.screenshot({ path: info.outputPath('delivery-review.png') })
  await page.keyboard.press('Escape')
  await expect(check(page)).toBeFocused()
  await output(page).getByRole('checkbox', { name: '匿名审阅副本', exact: true }).check()
  await check(page).click()
  await expect(report).toContainText('Review copy.epub')
  await expect(report).toContainText('正文第 2 行含作者名')
  await expect(report).not.toContainText('The signal has gone.')
  await report.getByRole('button', { name: '返回导出选项' }).click()
  const all = output(page).getByRole('checkbox', { name: '全选', exact: true })
  await all.check()
  await all.uncheck()
  await expect(check(page)).toBeDisabled()
  await output(page).getByRole('checkbox', { name: 'Epilogue', exact: true }).check()
  await check(page).click()
  await expect(report).toContainText('Epilogue')
  await expect(variants).toContainText('theatre')
  await expect(variants).not.toContainText('colour')
  await page.keyboard.press('Escape')
  const after = await page.evaluate(databaseSnapshot)
  for (const key of ['books', 'chapters', 'editions']) expect(after[key]).toEqual(before[key])
})

test('无效拼法例外不改作品，修正后生效并可清除', async ({ page }) => {
  await prepare(page)
  const before = await page.evaluate(databaseSnapshot)
  await editWorkInformation(page)
  await metadata(page).locator('.work-exceptions summary').click()
  const words = metadata(page).getByLabel('拼法例外', { exact: true })
  const save = metadata(page).getByRole('button', { name: '保存作品信息', exact: true })
  await expect(words).toHaveValue('grey\nÉlodie\nO’Neill')
  await words.fill('one two')
  await save.click()
  await expect(metadata(page).getByRole('alert')).toContainText('每行一个词')
  await words.fill('a'.repeat(65))
  await save.click()
  await expect(metadata(page).getByRole('alert')).toContainText('64')
  expect((await page.evaluate(databaseSnapshot)).books).toEqual(before.books)
  await words.fill('')
  await save.click()
  await expect(metadata(page)).toBeHidden()
  expect((await page.evaluate(databaseSnapshot)).books[0].metadata).toEqual({ language: 'en', author: 'Marina Bell', synopsis: 'The signal has gone.' })
  await editorAction(page, '导出')
  await check(page).click()
  await expect(review(page).locator('.delivery-variants')).toContainText('gray')
})

test('DOCX 的 12 pt 双倍行距只作用于 DOCX，实际样式、页边距和原文可解包验证', async ({ page }, info) => {
  await openSource(page, source)
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toContainText('The colour')
  await editorAction(page, '导出')
  const dialog = output(page)
  const style = dialog.getByLabel('导出样式', { exact: true })
  await dialog.getByRole('radio', { name: 'DOCX', exact: true }).check()
  await style.selectOption('doubleSpaced')
  await expect(dialog.locator('.export-paper')).toHaveCSS('font-size', '16px')
  await expect(dialog.locator('.export-paper')).toHaveCSS('line-height', '32px')
  await dialog.getByRole('radio', { name: 'HTML', exact: true }).check()
  await expect(style).toHaveValue('standard')
  await expect(style.locator('[value=doubleSpaced]')).toBeDisabled()
  await dialog.getByRole('radio', { name: 'DOCX', exact: true }).check()
  await style.selectOption('doubleSpaced')
  await dialog.getByRole('checkbox', { name: '匿名审阅副本', exact: true }).check()
  await expect(dialog.locator('.export-paper')).toContainText('The colour')
  await dialog.screenshot({ path: info.outputPath('docx-double-spaced.png') })
  const downloaded = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '开始导出', exact: true }).click()
  const download = await downloaded
  expect(download.suggestedFilename()).toBe('Review copy.docx')
  const bytes = await readFile(await download.path())
  const zip = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  try {
    const files = await zip.getEntries()
    const contents = name => files.find(entry => entry.filename === name).getData(new TextWriter())
    const styles = await contents('word/styles.xml')
    const defaults = styles.match(/<w:docDefaults>(.*?)<\/w:docDefaults>/s)[1]
    expect(defaults).toContain('w:sz w:val="24"')
    expect(defaults).toContain('w:line="480"')
    expect(defaults).toContain('w:after="0"')
    const doc = await contents('word/document.xml')
    for (const side of ['top', 'bottom', 'left', 'right']) expect(doc).toContain('w:' + side + '="1440"')
    expect(doc).toContain('“It’s almost midnight.')
    expect(doc).toContain('By Marina Bell.')
    expect(doc).toContain('The colour of the harbor, the color of the harbour.')
  } finally { await zip.close() }
  await openSource(page, file('Review copy.docx', bytes))
  const reopened = page.getByRole('article')
  await expect(reopened).toBeVisible()
  await expect(reopened).toContainText('The colour of the harbor, the color of the harbour.')
  await expect(reopened).toContainText('By Marina Bell.')
  await page.screenshot({ path: info.outputPath('docx-reopened.png') })
})

test.describe('English review on a narrow screen', () => {
  test.use({ locale: 'en-US', colorScheme: 'dark', viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  test('keyboard and mobile navigation preserve the selection, spelling and original voice', async ({ page }, info) => {
    await page.goto('/#/original')
    await startWork(page)
    const form = page.getByRole('dialog')
    await form.getByLabel('Work title', { exact: true }).fill('Harbor Light')
    await form.getByRole('button', { name: 'Create novel', exact: true }).click()
    const text = '“Élodie’s café,” she said. I can’t tell the colour of the harbor, the color of the harbour.'
    const body = page.getByRole('textbox', { name: 'Chapter text', exact: true })
    await body.fill(text)
    await editorAction(page, 'Export')
    await page.getByRole('checkbox', { name: 'Anonymous review copy', exact: true }).check()
    const inspect = page.getByRole('button', { name: 'Submission check', exact: true })
    await inspect.focus()
    await page.keyboard.press('Space')
    const report = page.getByRole('dialog', { name: 'Submission check', exact: true })
    await expect(report).toContainText('Chapter 1')
    await expect(report).toContainText('Review copy.txt')
    await expect(report).toContainText('harbour')
    await expect(report).toContainText('colour')
    await expect(report).not.toContainText('Harbor Light')
    expect(await report.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('submission-check-dark.png') })
    await page.keyboard.press('Escape')
    await expect(inspect).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(body).toHaveText(text)
  })
})

test('打开导出后选中的章节被移除，检查和导出均拒绝悄悄丢章', async ({ page }) => {
  await openSource(page, source)
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toContainText('The colour')
  await editorAction(page, '导出')
  await expect(output(page).getByRole('checkbox', { name: 'Epilogue' })).toBeChecked()
  await page.evaluate(async () => {
    const db = await new Promise(resolve => { const q = indexedDB.open('new-world-library'); q.onsuccess = () => resolve(q.result) })
    const tx = db.transaction(['editions', 'chapters'], 'readwrite')
    const editions = tx.objectStore('editions')
    const q = editions.getAll()
    q.onsuccess = () => {
      const [edition] = q.result
      const removed = edition.chapters.pop()
      edition.revision++
      editions.put(edition)
      tx.objectStore('chapters').delete([edition.library, edition.bookId, edition.id, removed.id])
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  })
  const downloads = []
  page.on('download', item => downloads.push(item.suggestedFilename()))
  await check(page).click()
  await expect(review(page).getByRole('alert')).toHaveText('所选章节已移除，请重新选择。')
  await page.keyboard.press('Escape')
  await output(page).getByRole('button', { name: '开始导出', exact: true }).click()
  await expect(output(page).getByRole('alert')).toHaveText('所选章节已移除，请重新选择。')
  expect(downloads).toEqual([])
  await output(page).getByRole('checkbox', { name: 'Epilogue' }).uncheck()
  await check(page).click()
  await expect(review(page)).toContainText('Chapter II')
  await expect(review(page)).not.toContainText('Epilogue')
})

async function changeExportSource(page, action) {
  await page.evaluate(async action => {
    const db = await new Promise(resolve => { const q = indexedDB.open('new-world-library'); q.onsuccess = () => resolve(q.result) })
    const tx = db.transaction(['editions', 'chapters'], 'readwrite')
    const editions = tx.objectStore('editions')
    const chapters = tx.objectStore('chapters')
    const q = editions.getAll()
    q.onsuccess = () => {
      const [edition] = q.result
      const id = edition.chapters[action === 'other' ? 1 : 0].id
      const key = [edition.library, edition.bookId, edition.id, id]
      if (action === 'removed') {
        edition.chapters.shift()
        chapters.delete(key)
      } else if (action === 'reordered') edition.chapters.reverse()
      else if (action === 'retitled') edition.chapters[1].title = 'New title'
      else {
        const read = chapters.get(key)
        read.onsuccess = () => {
          const record = read.result
          // A restore can replace the content under identical ids and counters.
          record.content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'By Marina Bell. “Confidential' }] }] }
          chapters.put(record)
        }
        return
      }
      edition.revision++
      editions.put(edition)
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  }, action)
}

for (const change of ['removed', 'reordered', 'retitled', 'current']) {
  test('选章后书稿变动不能混用旧预览和新正文 · ' + change, async ({ page }) => {
    await openSource(page, source)
    await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
    await expect(manuscript(page)).toContainText('The colour')
    await editorAction(page, '导出')
    const dialog = output(page)
    if (change === 'removed') {
      await dialog.getByRole('checkbox', { name: 'Chapter II' }).uncheck()
      await dialog.getByRole('checkbox', { name: 'Epilogue' }).uncheck()
    }
    await expect(dialog.locator('.export-preview-page')).toContainText('The colour')
    await changeExportSource(page, change)
    const downloads = []
    page.on('download', file => downloads.push(file.suggestedFilename()))
    await check(page).click()
    const reason = change === 'removed' ? '所选章节已移除' : '重新打开'
    await expect(review(page).getByRole('alert')).toContainText(reason)
    await page.keyboard.press('Escape')
    await dialog.getByRole('button', { name: '开始导出', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText(reason)
    expect(downloads).toEqual([])
    await expect(manuscript(page)).toContainText('The colour')
  })
}

test('交稿检查后另一窗口换稿，重复提交和改格式不能绕过，重新检查后才导出新正文', async ({ page }, info) => {
  await prepare(page)
  await editorAction(page, '导出')
  const dialog = output(page)
  await dialog.getByRole('checkbox', { name: '匿名审阅副本', exact: true }).check()
  await check(page).click()
  await expect(review(page)).toContainText('正文第 2 行含作者名')
  await page.keyboard.press('Escape')
  await changeExportSource(page, 'other')
  const downloads = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  const submit = dialog.getByRole('button', { name: '开始导出', exact: true })
  await submit.click()
  await expect(dialog.getByRole('alert')).toContainText('重新检查')
  await dialog.getByRole('radio', { name: 'HTML', exact: true }).check()
  await submit.click()
  await expect(dialog.getByRole('alert')).toContainText('重新检查')
  expect(downloads).toEqual([])
  await check(page).click()
  await expect(review(page)).toContainText('正文第 1 行含作者名')
  await expect(review(page)).not.toContainText('正文第 2 行含作者名')
  await page.keyboard.press('Escape')
  const [download] = await Promise.all([page.waitForEvent('download'), submit.click()])
  const path = info.outputPath('reviewed.html')
  await download.saveAs(path)
  const text = await readFile(path, 'utf-8')
  expect(text).toContain('Confidential')
  expect(text).not.toContain('Good night.')
  expect(downloads).toEqual(['Review copy.html'])
})

test('首个勾选的是其他章节时，未检查的导出也不会跳过已变化的预览', async ({ page }, info) => {
  await openSource(page, source)
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toContainText('The colour')
  await editorAction(page, '导出')
  const dialog = output(page)
  await dialog.getByRole('checkbox', { name: 'Chapter One' }).uncheck()
  await expect(dialog.locator('.export-preview-page')).toContainText('Good night.')
  const downloads = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  await changeExportSource(page, 'other')
  const submit = dialog.getByRole('button', { name: '开始导出', exact: true })
  await submit.click()
  await expect(dialog.getByRole('alert')).toContainText('预览已更新')
  await expect(dialog.locator('.export-preview-page')).toContainText('Confidential')
  expect(downloads).toEqual([])
  const [download] = await Promise.all([page.waitForEvent('download'), submit.click()])
  const path = info.outputPath('updated.txt')
  await download.saveAs(path)
  const text = await readFile(path, 'utf-8')
  expect(text).toContain('Confidential')
  expect(text).not.toContain('Good night.')
  expect(text).not.toContain('The colour')
})
