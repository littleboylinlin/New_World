import { readFile } from 'node:fs/promises'
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js'
import { test as base, expect, pastFirstVisit, withoutRelease } from './app-test.mjs'
import { chapterAction, chapterHeading, chapterTitles, editorAction } from './editor-helpers.mjs'
import { file } from './fixtures.mjs'
import { expectOriginalBytes, manuscript, openSource } from './text-import-helpers.mjs'

// WebKit's ephemeral IndexedDB may refuse File values. These tests need the
// real original bytes. An empty profile path creates a disposable local profile.
const test = base.extend({
  page: async ({ page, browser, browserName, baseURL }, use) => {
    if (browserName !== 'webkit') return use(page)
    const profile = await browser.browserType().launchPersistentContext('', { baseURL, locale: 'zh-CN' })
    try {
      await pastFirstVisit(await withoutRelease(profile))
      await use(await profile.newPage())
    } finally { await profile.close() }
  },
})

async function outline(page, source) {
  await openSource(page, source)
  await page.getByRole('button', { name: '分章试排', exact: true }).click()
  return page.getByRole('dialog', { name: '分章试排' })
}

async function exported(page, format) {
  await editorAction(page, '导出')
  const dialog = page.getByRole('dialog', { name: '导出编辑稿' })
  await dialog.getByRole('radio', { name: format, exact: true }).check()
  const preview = dialog.locator('.export-preview-page')
  await expect(preview).not.toHaveAttribute('aria-busy', 'true')
  await expect(preview).toContainText('At dawn.')
  expect((await preview.textContent()).match(/Chapter One/g)).toHaveLength(1)
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '开始导出', exact: true }).click()
  const bytes = await readFile(await (await download).path())
  if (!['DOCX', 'EPUB'].includes(format)) return bytes.toString('utf8')
  const name = format === 'DOCX' ? 'word/document.xml' : 'OEBPS/chapters/chapter-001.xhtml'
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  try {
    const entry = (await reader.getEntries()).find(item => item.filename === name)
    const xml = await entry.getData(new TextWriter())
    return format === 'DOCX' ? xml : xml.slice(xml.indexOf('<body'))
  } finally { await reader.close() }
}

test('英文数字章名可带句点，首章前留白不挤掉试排正文，普通句子仍在正文中 @webkit @firefox', async ({ page }, info) => {
  const titles = ['Chapter One.', 'CHAPTER II.', 'Chapter 3.', 'Epilogue.']
  const source = file('Headings.txt', ['', ' ', '', '', '', ...titles.flatMap((title, i) =>
    [title, 'At dawn. ' + i, 'Chapter One was missing.'])].join('\r\n'))
  const sheet = await outline(page, source)
  const toc = sheet.getByRole('list', { name: '预计目录' })
  await expect(toc.locator('strong')).toHaveText(titles)
  await expect(toc.locator('p').first()).toHaveText('At dawn. 0 Chapter One was missing.')
  await expect(sheet.getByRole('checkbox')).toHaveCount(titles.length)
  await sheet.screenshot({ path: info.outputPath('full-stop-outline.png') })
  await sheet.getByRole('button', { name: '按预览转换' }).click()
  await expect(manuscript(page)).toContainText('Chapter One was missing.')
  expect(await chapterTitles(page)).toEqual(titles)
  await expect(manuscript(page).locator(':scope > h1:nth-child(6)')).toHaveText('Chapter One.')
  await expectOriginalBytes(page, source)
})

test('开头空白原样保留，五种导出格式预览及文件中只出现一次原章名', async ({ page }) => {
  const original = '\n \n\nChapter One\nAt dawn.'
  const source = file('White space.txt', original)
  await openSource(page, source)
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toContainText('At dawn.')
  expect(await exported(page, 'TXT')).toBe(original)
  for (const format of ['HTML', 'Markdown', 'EPUB', 'DOCX']) {
    const body = await exported(page, format)
    expect(body.match(/Chapter One/g), format).toHaveLength(1)
    expect(body, format).toContain('At dawn.')
  }
  await expectOriginalBytes(page, source)
})

test('Markdown 开头与章末的场景分隔线都保留，分章不会生成空白前言或重复标题', async ({ page }, info) => {
  const source = file('Scenes.md', '***\n\n# Chapter One\n\nAt dawn.\n\n***\n\n# Chapter Two\n\nAt night.')
  const sheet = await outline(page, source)
  const contents = sheet.getByRole('list', { name: '预计目录' })
  await expect(contents.locator('strong')).toHaveText(['Chapter One', 'Chapter Two'])
  await expect(contents.locator('p').first()).toContainText('At dawn.')
  await sheet.getByRole('button', { name: '按预览转换' }).click()
  const text = manuscript(page)
  await expect(text.locator(':scope > hr')).toHaveCount(2)
  await expect(text.locator(':scope > hr:first-child + h1')).toHaveText('Chapter One')
  const txt = await exported(page, 'TXT')
  expect(txt.match(/Chapter One/g)).toHaveLength(1)
  expect(txt).toMatch(/——\s+Chapter One\s+At dawn\.\s+——\s+Chapter Two\s+At night\./)
  const html = await exported(page, 'HTML')
  expect(html.match(/Chapter One/g)).toHaveLength(1)
  expect(html.match(/<hr>/g)).toHaveLength(2)
  await expect(page.getByRole('dialog', { name: '导出编辑稿' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('markdown-scene-breaks.png') })
  await expectOriginalBytes(page, source)
})

test('重命名章节后，交稿检查仍能找到首行空白之后的原稿标题', async ({ page }) => {
  const source = file('Two names.txt', '\n\nChapter One\nAt dawn.')
  await openSource(page, source)
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toContainText('At dawn.')
  await chapterAction(page, 'Chapter One', '重命名章节')
  await page.getByRole('textbox', { name: '章节名' }).fill('Low Tide')
  await page.getByRole('button', { name: '保存章节名' }).click()
  await expect(chapterHeading(page)).toHaveText('Low Tide')
  await editorAction(page, '导出')
  await page.getByRole('button', { name: '交稿检查' }).click()
  const review = page.getByRole('dialog', { name: '交稿检查' })
  await expect(review).toContainText('正文首个标题为“Chapter One”，与章名不同。')
  await expect(review).toContainText('第 1 行起连续 2 行空白')
})
