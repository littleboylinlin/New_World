import { readFile } from 'node:fs/promises'
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js'
import { test, expect } from './app-test.mjs'
import { startWork } from './navigation-helpers.mjs'
import { pixel } from './fixtures.mjs'
import { databaseSnapshot } from './project-fixture.mjs'
import { editorAction, saveNow } from './editor-helpers.mjs'

const author = 'Private Pen Name'
const synopsis = 'SPOILER private note'
const title = 'Nightwatch'
const body = 'I found the key.'

async function newWork(page) {
  await page.goto('/#/original')
  await startWork(page)
  const form = page.getByRole('dialog')
  await form.getByLabel('作品名', { exact: true }).fill(title)
  await form.locator('.work-optional summary').click()
  await form.getByLabel('作者', { exact: true }).fill(author)
  await form.getByLabel('作品简介', { exact: true }).fill(synopsis)
  await form.getByRole('button', { name: '创建小说', exact: true }).click()
  await page.getByRole('textbox', { name: '章节正文', exact: true }).fill(body)
}

async function downloadExport(page, dialog) {
  const downloaded = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '开始导出', exact: true }).click()
  const file = await downloaded
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) }
}

async function archiveContents(bytes) {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  const contents = new Map()
  try {
    for (const entry of await reader.getEntries()) {
      if (!entry.directory) contents.set(entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter())).toString())
    }
    return contents
  } finally { await reader.close() }
}

test('取消扉页信息仍明确提示 EPUB 的非匿名字段，和实际 OPF、NCX 一致', async ({ page }, testInfo) => {
  await newWork(page)
  await editorAction(page, '导出')
  const dialog = page.getByRole('dialog', { name: '导出编辑稿' })
  const metadata = dialog.getByRole('region', { name: 'EPUB 内嵌信息' })
  await expect(metadata).toBeHidden()
  await dialog.getByRole('radio', { name: 'EPUB', exact: true }).check()
  await expect(metadata).toContainText('非匿名')
  for (const value of [title, author, synopsis]) await expect(metadata).toContainText(value)
  await dialog.screenshot({ path: testInfo.outputPath('epub-disclosure.png') })
  const box = dialog.getByRole('checkbox', { name: '作者', exact: true })
  await box.check()
  await expect(dialog.locator('.export-preview-page')).toContainText(author)
  await box.uncheck()
  await expect(dialog.locator('.export-preview-page')).not.toContainText(author)
  await expect(metadata).toContainText(author)
  await dialog.getByRole('radio', { name: 'HTML', exact: true }).check()
  await expect(metadata).toBeHidden()
  await dialog.getByRole('radio', { name: 'EPUB', exact: true }).check()
  await expect(metadata).toContainText(synopsis)
  const contents = await archiveContents((await downloadExport(page, dialog)).bytes)
  expect(contents.has('OEBPS/titlepage.xhtml')).toBe(false)
  expect(contents.get('OEBPS/content.opf')).toContain(`<dc:creator>${author}</dc:creator>`)
  expect(contents.get('OEBPS/content.opf')).toContain(`<dc:description>${synopsis}</dc:description>`)
  expect(contents.get('OEBPS/toc.ncx')).toContain(`<docAuthor><text>${author}</text></docAuthor>`)
  expect(contents.get('OEBPS/chapters/chapter-001.xhtml')).toContain(body)
})

const exportDialog = page => page.getByRole('dialog', { name: '导出编辑稿' })
const anonymous = page => exportDialog(page).getByRole('checkbox', { name: '匿名审阅副本', exact: true })
const format = (page, name) => exportDialog(page).getByRole('radio', { name, exact: true })

async function withIllustration(page) {
  await newWork(page)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '插图', exact: true }).click()
  await (await chooser).setFiles({ name: 'Private-Portrait.png', mimeType: 'image/png', buffer: pixel })
  await expect(page.getByRole('textbox', { name: '章节正文', exact: true }).locator('img')).toBeVisible()
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
}

function privateFieldsAbsent(text) {
  for (const value of [title, author, synopsis, 'Private-Portrait', 'Private-Cover', pixel.toString('base64')]) expect(text).not.toContain(value)
}

test('EPUB 内嵌作者和简介可以单独关闭，扉页上的署名仍按选择保留', async ({ page }) => {
  await newWork(page)
  await editorAction(page, '导出')
  const dialog = exportDialog(page)
  await format(page, 'EPUB').check()
  await dialog.getByRole('checkbox', { name: '作者', exact: true }).check()
  const embedded = dialog.getByRole('region', { name: 'EPUB 内嵌信息' })
  await expect(embedded).toContainText(author)
  const creator = embedded.getByRole('checkbox', { name: '内嵌作者', exact: true })
  await expect(creator).toBeChecked()
  await creator.uncheck()
  await expect(embedded).not.toContainText(author)
  await expect(embedded).toContainText(synopsis)
  await embedded.getByRole('checkbox', { name: '内嵌简介', exact: true }).uncheck()
  await expect(embedded).not.toContainText(synopsis)
  await expect(dialog.locator('.export-preview-page')).toContainText(author)
  const contents = await archiveContents((await downloadExport(page, dialog)).bytes)
  expect(contents.get('OEBPS/titlepage.xhtml')).toContain(author)
  expect(contents.get('OEBPS/content.opf')).not.toMatch(/dc:creator|dc:description/)
  expect(contents.get('OEBPS/toc.ncx')).not.toContain('docAuthor')
  expect(contents.get('OEBPS/content.opf')).toContain(title)
})

for (const ext of ['epub', 'docx']) {
  test('匿名 ' + ext + ' 隐去封面、插图来源和文档属性，保留实际正文与原作品', async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await withIllustration(page)
    await page.goto('/#/original')
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: '「Nightwatch」的操作' }).click()
    await page.getByRole('menuitem', { name: '更换封面…' }).click()
    await (await chooser).setFiles({ name: 'Private-Cover.png', mimeType: 'image/png', buffer: pixel })
    await expect(page.getByRole('list', { name: '全部作品' }).locator('.book-cover img')).toBeVisible()
    await page.getByRole('link', { name: '查看 Nightwatch', exact: true }).click()
    await expect(page.getByRole('textbox', { name: '章节正文', exact: true }).locator('img')).toBeVisible()
    const before = await page.evaluate(databaseSnapshot)
    expect(before.books[0].cover.blob.length).toBeGreaterThan(0)
    await editorAction(page, '导出')
    const dialog = exportDialog(page)
    await format(page, ext.toUpperCase()).check()
    for (const input of await dialog.locator('.export-work-options input').all()) await input.check()
    await expect(dialog.locator('.export-preview-page')).toContainText(author)
    await anonymous(page).focus()
    await page.keyboard.press('Space')
    await expect(anonymous(page)).toBeChecked()
    await expect(dialog).toContainText('章名和正文')
    await expect(dialog).toContainText('原书不变')
    await expect(dialog).toContainText('Review copy.' + ext)
    await expect(dialog.locator('.export-preview-page')).toContainText('插图已略')
    await expect(dialog.locator('.export-preview-page img')).toHaveCount(0)
    await expect(dialog.locator('.export-preview-page')).not.toContainText(author)
    if (ext === 'epub') {
      await expect(dialog.locator('.export-metadata')).not.toContainText(author)
      await expect(dialog.locator('.export-metadata')).not.toContainText('非匿名')
    }
    await expect(format(page, 'PDF')).toBeDisabled()
    await dialog.screenshot({ path: testInfo.outputPath('anonymous-' + ext + '.png') })
    const file = await downloadExport(page, dialog)
    expect(file.name).toBe('Review copy.' + ext)
    const contents = await archiveContents(file.bytes)
    privateFieldsAbsent([...contents.entries()].flat().join('\n'))
    expect([...contents.keys()].filter(name => /images\/|media\/|titlepage|cover\./i.test(name))).toEqual([])
    const actual = contents.get(ext === 'epub' ? 'OEBPS/chapters/chapter-001.xhtml' : 'word/document.xml')
    expect(actual).toContain(body)
    expect(actual).toContain('插图已略')
    expect(actual).toContain('第一章')
    if (ext === 'epub') {
      expect(contents.get('OEBPS/content.opf')).toContain('<dc:title>Review copy</dc:title>')
      expect(contents.get('OEBPS/content.opf')).not.toMatch(/dc:creator|dc:description|cover-image/)
      expect(contents.get('OEBPS/toc.ncx')).not.toContain('docAuthor')
      expect(contents.get('OEBPS/toc.ncx')).toContain('<docTitle><text>Review copy</text></docTitle>')
    } else {
      expect(contents.get('docProps/core.xml')).toContain('<dc:title>Review copy</dc:title>')
      expect(contents.get('docProps/core.xml')).not.toMatch(/dc:creator|dc:description|cp:lastModifiedBy|Un-named/)
    }
    const after = await page.evaluate(databaseSnapshot)
    for (const key of ['books', 'chapters', 'editions']) expect(after[key]).toEqual(before[key])
  })
}

for (const [name, ext] of [['TXT', 'txt'], ['Markdown', 'md'], ['HTML', 'html']]) {
  test('匿名 ' + name + ' 的文件名及渲染内容和预览匹配', async ({ page }, testInfo) => {
    await withIllustration(page)
    await editorAction(page, '导出')
    const dialog = exportDialog(page)
    await format(page, name).check()
    await expect(anonymous(page)).not.toBeChecked()
    const authorBox = dialog.getByRole('checkbox', { name: '作者', exact: true })
    await authorBox.check()
    await anonymous(page).check()
    await expect(dialog.locator('.export-preview-page')).toContainText('插图已略')
    await anonymous(page).uncheck()
    await expect(authorBox).toBeChecked()
    await expect(dialog.locator('.export-preview-page')).toContainText(author)
    await anonymous(page).check()
    const file = await downloadExport(page, dialog)
    expect(file.name).toBe('Review copy.' + ext)
    const text = file.bytes.toString()
    privateFieldsAbsent(text)
    expect(text).toContain('第一章')
    expect(text).toContain(body)
    expect(text).toContain('插图已略')
    if (ext === 'html') {
      const viewer = await page.context().newPage()
      await viewer.setContent(text)
      await expect(viewer).toHaveTitle('Review copy')
      await expect(viewer.locator('article')).toContainText(body)
      await expect(viewer.locator('article')).toContainText('插图已略')
      await expect(viewer.locator('img,meta[name=author],meta[name=description]')).toHaveCount(0)
      await viewer.screenshot({ path: testInfo.outputPath('anonymous-render.png') })
      await viewer.close()
    }
  })
}

test('PDF 明示系统属性范围，不能误选匿名导出', async ({ page }) => {
  await newWork(page)
  await editorAction(page, '导出')
  await format(page, 'PDF').check()
  await expect(anonymous(page)).toBeDisabled()
  await expect(exportDialog(page)).toContainText('系统')
})

test('发现匿名 EPUB 隐含属性异常时禁止保存，并允许检查后重试', async ({ page }) => {
  await newWork(page)
  await editorAction(page, '导出')
  const dialog = exportDialog(page)
  await format(page, 'EPUB').check()
  await anonymous(page).check()
  const saved = []
  page.on('download', file => saved.push(file.suggestedFilename()))
  await page.evaluate(() => {
    const parse = DOMParser.prototype.parseFromString
    DOMParser.prototype.parseFromString = function (text, type) {
      if (text.includes('<package xmlns=')) {
        DOMParser.prototype.parseFromString = parse
        text = text.replace('</metadata>', '<dc:creator>Private Pen Name</dc:creator></metadata>')
      }
      return parse.call(this, text, type)
    }
  })
  await dialog.getByRole('button', { name: '开始导出', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('匿名副本核验失败')
  expect(saved).toEqual([])
  const file = await downloadExport(page, dialog)
  expect(file.name).toBe('Review copy.epub')
  expect(saved).toEqual(['Review copy.epub'])
})

for (const [formatName, tag, expected] of [
  ['EPUB', 'Alice-Bell', 'en'], ['DOCX', 'Tolkien', 'en'], ['HTML', 'en-Lily-GB', 'en-GB'],
  ['EPUB', 'zh-Hant-TW-x-Anna', 'zh-Hant-TW'], ['DOCX', 'en-GB-x-private', 'en-GB'],
]) {
  test('匿名交稿不会透传旧工程语言字段里的姓名 · ' + formatName + ' ' + tag, async ({ page }) => {
    await newWork(page)
    await saveNow(page)
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.evaluate(async language => {
      const db = await new Promise(resolve => { const r = indexedDB.open('new-world-library'); r.onsuccess = () => resolve(r.result) })
      const tx = db.transaction('books', 'readwrite')
      const store = tx.objectStore('books')
      const request = store.getAll()
      request.onsuccess = () => {
        const book = request.result[0]
        book.metadata.language = language
        store.put(book)
      }
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
      db.close()
    }, tag)
    await page.reload()
    await expect(page.getByRole('textbox', { name: '章节正文', exact: true })).toHaveText(body)
    await editorAction(page, '导出')
    await format(page, formatName).check()
    await anonymous(page).check()
    const exported = await downloadExport(page, exportDialog(page))
    const archive = formatName === 'HTML' ? new Map([['file', exported.bytes.toString()]]) : await archiveContents(exported.bytes)
    const text = [...archive.values()].join('\n')
    expect(text).toContain(body)
    expect(text).not.toMatch(/alice-bell|tolkien|lily|x-anna|x-private/i)
    privateFieldsAbsent(text)
    if (formatName === 'EPUB') {
      expect(archive.get('OEBPS/content.opf')).toContain('<dc:language>' + expected + '</dc:language>')
      expect(archive.get('OEBPS/chapters/chapter-001.xhtml')).toContain('xml:lang="' + expected + '"')
    } else if (formatName === 'DOCX') {
      expect(archive.get('word/styles.xml')).toContain('w:lang w:val="' + expected + '"')
    } else expect(text).toContain('<html lang="' + expected + '"')
    expect((await page.evaluate(databaseSnapshot)).books[0].metadata.language).toBe(tag)
  })
}

for (const kind of ['EPUB', 'DOCX']) {
  test('匿名交稿阻止成品中未声明的语言标记 · ' + kind, async ({ page }) => {
    await newWork(page)
    await editorAction(page, '导出')
    const dialog = exportDialog(page)
    await format(page, kind).check()
    await anonymous(page).check()
    const saved = []
    page.on('download', file => saved.push(file.suggestedFilename()))
    await page.evaluate(() => {
      const parse = DOMParser.prototype.parseFromString
      DOMParser.prototype.parseFromString = function (text, type) {
        if (text.includes('<ncx ') || text.includes('<w:styles ')) {
          DOMParser.prototype.parseFromString = parse
          // w:eastAsia on w:rFonts names a font. Only w:lang is a
          // language declaration, and both appear in this document.
          text = text.replace(/(xml:lang|<w:lang\b[^>]*?w:eastAsia)="[^"]*"/, '$1="en-x-pen-name"')
        }
        return parse.call(this, text, type)
      }
    })
    await dialog.getByRole('button', { name: '开始导出', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('匿名副本核验失败')
    expect(saved).toEqual([])
    expect((await downloadExport(page, dialog)).name).toBe('Review copy.' + kind.toLowerCase())
  })
}

test('旧工程非文字节点的多余 text 字段不能替换普通或匿名交稿中的可见正文', async ({ page }) => {
  await newWork(page)
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await page.evaluate(async () => {
    const db = await new Promise(resolve => { const q = indexedDB.open('new-world-library'); q.onsuccess = () => resolve(q.result) })
    const tx = db.transaction(['editions', 'chapters'], 'readwrite')
    const editions = tx.objectStore('editions')
    const all = editions.getAll()
    all.onsuccess = () => {
      const [edition] = all.result
      const id = crypto.randomUUID()
      edition.chapters.push({ id, title: 'Chapter 2' })
      editions.put(edition)
      tx.objectStore('chapters').add({
        library: edition.library, bookId: edition.bookId, editionId: edition.id, id, revision: 0,
        content: { type: 'doc', content: [
          { type: 'paragraph', text: 'Private synthetic note', content: [{ type: 'text', text: 'Visible synthetic prose.' }] },
          { type: 'codeBlock', text: 'Private synthetic note', content: [{ type: 'text', text: 'Visible code.' }] },
        ] },
      })
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  })
  await page.reload()
  await expect(page.getByRole('textbox', { name: '章节正文', exact: true })).toContainText(body)
  for (const [kind, review] of [['TXT', false], ['TXT', true], ['EPUB', false], ['EPUB', true]]) {
    await editorAction(page, '导出')
    await format(page, kind).check()
    if (review) await anonymous(page).check()
    const { bytes } = await downloadExport(page, exportDialog(page))
    const text = kind === 'TXT' ? bytes.toString() : [...(await archiveContents(bytes)).values()].join('\n')
    expect(text).not.toContain('Private synthetic note')
    expect(text).toContain('Visible synthetic prose.')
    expect(text).toContain('Visible code.')
  }
})

test('普通 EPUB 交稿检查列出插图说明中的文件名，匿名检查与成品均不含该说明', async ({ page }) => {
  await withIllustration(page)
  await editorAction(page, '导出')
  await format(page, 'EPUB').check()
  const inspect = exportDialog(page).getByRole('button', { name: '交稿检查', exact: true })
  const review = page.getByRole('dialog', { name: '交稿检查', exact: true })
  await inspect.click()
  await expect(review).toContainText('插图说明')
  await expect(review).toContainText('Private-Portrait.png')
  await expect(review).toContainText('拍摄地点')
  await page.keyboard.press('Escape')
  await anonymous(page).check()
  await inspect.click()
  await expect(review).toContainText('Review copy.epub')
  await expect(review).not.toContainText('Private-Portrait.png')
  await expect(review).not.toContainText('拍摄地点')
  await page.keyboard.press('Escape')
  const contents = await archiveContents((await downloadExport(page, exportDialog(page))).bytes)
  privateFieldsAbsent([...contents.values()].join('\n'))
})
