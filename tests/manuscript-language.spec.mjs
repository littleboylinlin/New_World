import { readFile } from 'node:fs/promises'
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js'
import { test, expect } from './app-test.mjs'
import { startWork } from './navigation-helpers.mjs'
import { chapterHeading, editWorkInformation, editorAction } from './editor-helpers.mjs'
import { databaseSnapshot } from './project-fixture.mjs'
import { manuscript, openSource } from './text-import-helpers.mjs'
import { file } from './fixtures.mjs'

async function createWork(page, title, language) {
  await page.goto('/#/original')
  await startWork(page)
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('作品名', { exact: true }).fill(title)
  const field = dialog.getByLabel('书稿语言', { exact: true })
  await expect(field).toHaveValue('')
  if (language) await field.selectOption(language)
  await dialog.getByRole('button', { name: '创建小说', exact: true }).click()
  await expect(manuscript(page)).toBeVisible()
}

async function changeLanguage(page, language) {
  await editWorkInformation(page)
  const dialog = page.getByRole('dialog', { name: '编辑作品信息' })
  await dialog.getByLabel('书稿语言', { exact: true }).selectOption(language)
  await dialog.getByRole('button', { name: '保存作品信息', exact: true }).click()
  await expect(dialog).toBeHidden()
}

async function exported(page, format) {
  await editorAction(page, '导出')
  const dialog = page.getByRole('dialog', { name: '导出编辑稿' })
  await dialog.getByRole('radio', { name: format, exact: true }).check()
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '开始导出', exact: true }).click()
  return readFile(await (await download).path())
}

async function archivedText(bytes, name) {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  try { return await (await reader.getEntries()).find(entry => entry.filename === name).getData(new TextWriter()) }
  finally { await reader.close() }
}

test('按书设置语言，中文界面可创建英文书。编辑器、TXT、HTML、EPUB 和 DOCX 一致', async ({ page }) => {
  await createWork(page, '夜航灯', 'en')
  await expect(chapterHeading(page)).toHaveText('Chapter 1')
  await expect(manuscript(page)).toHaveAttribute('lang', 'en')
  await manuscript(page).fill('雾港门前的第一盏灯。')
  await page.keyboard.press('Control+s')
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await page.reload()
  await expect(manuscript(page)).toHaveAttribute('lang', 'en')
  expect((await exported(page, 'TXT')).toString()).toBe('Chapter 1\n雾港门前的第一盏灯。')
  expect((await exported(page, 'HTML')).toString()).toContain('<html lang="en"')
  const epub = await exported(page, 'EPUB')
  expect(await archivedText(epub, 'OEBPS/content.opf')).toContain('<dc:language>en</dc:language>')
  expect(await archivedText(epub, 'OEBPS/chapters/chapter-001.xhtml')).toContain('xml:lang="en" lang="en"')
  expect(await archivedText(epub, 'OEBPS/toc.ncx')).toContain('xml:lang="en"')
  expect(await archivedText(await exported(page, 'DOCX'), 'word/styles.xml')).toContain('w:val="en"')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
})

test('更换书稿语言仅影响新标题和元数据，不重写既有标题，其他作品默认值不变', async ({ page }) => {
  await createWork(page, 'Nightwatch', 'en')
  await manuscript(page).fill('I found the key.')
  await changeLanguage(page, 'zh-CN')
  await expect(manuscript(page)).toHaveAttribute('lang', 'zh-CN')
  await expect(chapterHeading(page)).toHaveText('Chapter 1')
  expect((await exported(page, 'HTML')).toString()).toContain('<html lang="zh-CN"')
  expect(await archivedText(await exported(page, 'EPUB'), 'OEBPS/content.opf')).toContain('<dc:language>zh-CN</dc:language>')
  await createWork(page, 'Next')
  await expect(chapterHeading(page)).toHaveText('第一章')
  await manuscript(page).fill('The lamp at the end of the pier.')
  expect((await exported(page, 'HTML')).toString()).toContain('<html lang="en"')
  expect(await archivedText(await exported(page, 'EPUB'), 'OEBPS/content.opf')).toContain('<dc:language>en</dc:language>')
  const { books } = await page.evaluate(databaseSnapshot)
  expect(books.find(book => book.title === 'Nightwatch').metadata).toEqual({ language: 'zh-CN' })
  expect(books.find(book => book.title === 'Next')).not.toHaveProperty('metadata')
})

test('导入原件上设置语言后立即新建空白稿，清除语言不改变已有正文和标题', async ({ page }) => {
  await openSource(page, file('Harbor.txt', 'The original.'))
  await changeLanguage(page, 'en')
  await page.getByRole('button', { name: '新建空白编辑稿', exact: true }).click()
  await expect(chapterHeading(page)).toHaveText('Chapter 1')
  await manuscript(page).fill('The draft.')
  await changeLanguage(page, '')
  await expect(chapterHeading(page)).toHaveText('Chapter 1')
  await expect(manuscript(page)).toHaveText('The draft.')
  expect((await page.evaluate(databaseSnapshot)).books[0]).not.toHaveProperty('metadata')
})

test('英文界面可独立选择中文书稿，键盘可操作，深色窄屏内容不横向溢出', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('new-world:language', 'en'))
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/original')
  await startWork(page)
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Work title', { exact: true }).fill('Sea glass')
  const language = dialog.getByLabel('Manuscript language', { exact: true })
  await language.focus()
  await page.keyboard.press('ArrowDown')
  await expect(language).toHaveValue('zh-CN')
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('manuscript-language.png') })
  await dialog.getByRole('button', { name: 'Create novel', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Chapter text', exact: true })).toHaveAttribute('lang', 'zh-CN')
  await expect(chapterHeading(page)).toHaveText('第一章')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
})
