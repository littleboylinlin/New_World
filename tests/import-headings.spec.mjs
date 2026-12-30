import { test, expect } from './app-test.mjs'
import { file } from './fixtures.mjs'
import { chapterTitles } from './editor-helpers.mjs'
import { expectOriginalBytes, manuscript, openSource } from './text-import-helpers.mjs'

test('英文序章、数词、罗马数字、阿拉伯数字、尾声与中文卷章混排。正文提及章号时保持原段落', async ({ page }, info) => {
  const titles = ['Prologue', 'Chapter One', 'Chapter II', 'CHAPTER 3: Morning', 'Chapter 4', 'Epilogue', '第一卷 星海', '第十章 归航', '尾声']
  const source = file('Nightwatch.txt', titles.flatMap((title, index) => [title, 'Body ' + index + '.', 'Chapter One was missing.', 'He turned to Chapter 3.', 'Chapter 4 begins here.']).join('\r\n'))
  await openSource(page, source)
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toBeVisible()
  expect(await chapterTitles(page)).toEqual(titles)
  await expect(manuscript(page)).toContainText('Chapter 4 begins here.')
  await page.getByRole('button', { name: 'Chapter II', exact: true }).click()
  await expect(manuscript(page)).toContainText('Body 2.')
  await expect(manuscript(page)).toContainText('Chapter One was missing.')
  await page.screenshot({ path: info.outputPath('english-toc.png') })
  await expectOriginalBytes(page, source)
})

test('无空格的中文编号章名在试排和一键转稿中一致，正文提及章号不截断', async ({ page }, info) => {
  const titles = ['序章', '卷一雾港', '第一章风起', '第２章接班', 'Chapter III', '第十回歸途', '第十一章冬日·归航', '尾声']
  const source = file('归航.txt', titles.flatMap((title, index) => [title, '第' + (index + 1) + '章的灯塔下有两个人。', '第1章先说，后来再说。']).join('\r\n'))
  await openSource(page, source)
  await page.getByRole('button', { name: '分章试排', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: '分章试排' })
  await expect(sheet.getByRole('list', { name: '预计目录' }).locator('strong')).toHaveText(titles)
  await expect(sheet.getByRole('checkbox')).toHaveCount(titles.length)
  await sheet.screenshot({ path: info.outputPath('compact-chinese-outline.png') })
  await sheet.getByRole('searchbox').fill('灯塔下')
  await expect(sheet.getByRole('checkbox')).toHaveCount(titles.length)
  await expect(sheet.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await sheet.getByRole('searchbox').clear()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toBeVisible()
  expect(await chapterTitles(page)).toEqual(titles)
  await page.getByRole('button', { name: '第一章风起', exact: true }).click()
  await expect(manuscript(page)).toContainText('第3章的灯塔下有两个人。')
  await expect(manuscript(page)).toContainText('第1章先说，后来再说。')
  await expectOriginalBytes(page, source)
})

test('空 Markdown 标题不产生无法取消的分章，仍识别有内容的二级标题', async ({ page }) => {
  const source = file('起航.md', '## 码头\n\n她站在海边。\n\n#\n\n船到了。\n\n## 船上\n\n天亮了。')
  await openSource(page, source)
  await page.getByRole('button', { name: '分章试排', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: '分章试排' })
  await expect(sheet.getByRole('list', { name: '预计目录' }).locator('strong')).toHaveText(['码头', '船上'])
  await expect(sheet.getByRole('checkbox', { checked: true })).toHaveCount(2)
  await sheet.getByRole('button', { name: '按预览转换', exact: true }).click()
  await expect(manuscript(page)).toContainText('她站在海边。')
  await expect(manuscript(page)).toContainText('船到了。')
  expect(await chapterTitles(page)).toEqual(['码头', '船上'])
  await expectOriginalBytes(page, source)
})
