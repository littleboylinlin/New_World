import { readFile } from 'node:fs/promises'
import { test, expect, withoutRelease, pastFirstVisit } from './app-test.mjs'
import { file } from './fixtures.mjs'
import { chapterTitles, editorAction } from './editor-helpers.mjs'
import { expectOriginalBytes, manuscript, openSource } from './text-import-helpers.mjs'

async function downloadText(page) {
  await editorAction(page, '导出')
  const dialog = page.getByRole('dialog', { name: '导出编辑稿' })
  await dialog.getByRole('radio', { name: 'TXT', exact: true }).check()
  const downloaded = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '开始导出', exact: true }).click()
  return readFile(await (await downloaded).path(), 'utf8')
}

const long = Array.from({ length: 30 }, (_, i) => [
  'Chapter ' + (i + 1),
  ...Array.from({ length: 100 }, (_, j) => `Mira kept a lantern near the window. At dusk, she read note ${String(j + 1).padStart(3, '0')} and marked page ${String(i + 1).padStart(2, '0')}. The small boat passed the tower again while she watched the tide turn.`),
])
const mixed = [['', '第一章', '', '旅人到了码头。', '', '  ', '', '***', '', '他停了下来。', ''], ['Chapter 2', 'She said “Hello”.', '', '', '* * *', 'The end.', '']]
for (const [label, chapters] of [['三千段英文稿', long], ['中英混排、首尾空行和场景分隔', mixed]]) {
  test(label + ' 连续三个 TXT 往返不增减空段', async ({ browser }) => {
    const canonical = chapters.flat().join('\n')
    let text = canonical.replaceAll('\n', '\r\n')
    for (let round = 1; round <= 3; round++) {
      const context = await pastFirstVisit(await withoutRelease(await browser.newContext({ locale: 'zh-CN' })))
      try {
        const page = await context.newPage()
        await openSource(page, file('Nightwatch.txt', text))
        await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
        await expect(manuscript(page)).toBeVisible()
        expect(await chapterTitles(page)).toEqual(chapters.map(lines => lines.find(Boolean)))
        const counts = await page.evaluate(async () => {
          const db = await new Promise(resolve => { const q = indexedDB.open('new-world-library'); q.onsuccess = () => resolve(q.result) })
          const tx = db.transaction(['chapters', 'editions'])
          const all = name => new Promise(resolve => { const q = tx.objectStore(name).getAll(); q.onsuccess = () => resolve(q.result) })
          const [[edition], records] = await Promise.all([all('editions'), all('chapters')])
          db.close()
          return edition.chapters.map(({ id }) => records.find(record => record.id === id).content.content.length)
        })
        expect(counts, 'blocks in round ' + round).toEqual(chapters.map(lines => lines.length))
        text = await downloadText(page)
        expect(text.length, 'file length in round ' + round).toBe(canonical.length)
        expect(text).toBe(canonical)
      } finally { await context.close() }
    }
  })
}

test('可预览空行与场景分隔，按段间空行分段时保留段内换行和额外空白', async ({ page }, info) => {
  const source = file('段落.txt', '第一章\n\n最初一行\n同一段第二行\n\n\n***\n\n结尾。')
  await openSource(page, source)
  const layout = page.getByRole('combobox', { name: 'TXT 分段方式' })
  await expect(layout).toHaveValue('lines')
  const hint = page.locator('.txt-spacing-preview')
  await expect(hint).toContainText('4 行空白')
  await expect(hint).toContainText('***')
  await layout.selectOption('paragraphs')
  await expect(hint).toContainText('保留 1 行空白')
  await page.screenshot({ path: info.outputPath('spacing.png') })
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page).locator(':scope > p')).toHaveCount(4)
  await expect(manuscript(page).locator(':scope > p').first().locator('br')).toHaveCount(1)
  expect(await downloadText(page)).toBe('第一章\n最初一行\n同一段第二行\n\n***\n结尾。')
  await expectOriginalBytes(page, source)
})

const txtBody = dialog => dialog.getByRole('checkbox', { name: 'TXT 不另加目录章名', exact: true })

async function downloadBody(page, setup) {
  await editorAction(page, '导出')
  const dialog = page.getByRole('dialog', { name: '导出编辑稿' })
  await expect(txtBody(dialog)).not.toBeChecked()
  await txtBody(dialog).check()
  await setup?.(dialog)
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: '开始导出', exact: true }).click()])
  return readFile(await download.path(), 'utf8')
}

test('TXT 只用正文标题，保留手写续章名、未分章的前言、超长行和空行，连续往返三轮', async ({ browser }) => {
  // Open a short, untitled preface. The full selection still crosses both
  // automatic split limits, including a literal author-written continuation.
  const canonical = ['前言是作者写的。', '', 'Chapter 1', ...Array.from({ length: 1203 }, (_, i) => '第 ' + i + ' 行。'),
    '正文（续 1）', 'Chapter 2', 'a'.repeat(159999) + '🌊航行', '', 'End.', ''].join('\n')
  let text = canonical.replaceAll('\n', '\r\n')
  for (let round = 0; round < 3; round++) {
    const context = await pastFirstVisit(await withoutRelease(await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' })))
    try {
      const page = await context.newPage()
      const input = file('Nightwatch.txt', text)
      await openSource(page, input)
      await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
      await expect(manuscript(page)).toContainText('前言是作者写的。')
      expect(await chapterTitles(page)).toEqual(['正文', 'Chapter 1', 'Chapter 1（续 1）', 'Chapter 2', 'Chapter 2（续 1）'])
      text = await downloadBody(page, async dialog => {
        await expect(dialog.locator('.export-plain')).toContainText('前言是作者写的。')
        await expect(dialog.locator('.export-plain')).not.toContainText('正文')
        await dialog.getByRole('radio', { name: 'HTML', exact: true }).check()
        await expect(txtBody(dialog)).toBeHidden()
        await dialog.getByRole('radio', { name: 'TXT', exact: true }).check()
        await expect(txtBody(dialog)).toBeChecked()
        if (round === 1) await dialog.getByRole('checkbox', { name: '匿名审阅副本', exact: true }).check()
      })
      expect(text.length).toBe(canonical.length)
      expect(text).toBe(canonical)
      await expectOriginalBytes(page, input)
    } finally { await context.close() }
  }
})

test('TXT 不另加章名时只交付所选的当前正文，默认仍保留目录中的标题', async ({ page }) => {
  await openSource(page, file('Harbour.txt', 'Old preface.\nChapter 1\nDo not send.'))
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toContainText('Old preface.')
  await manuscript(page).fill('Revised preface.')
  const onlyFirst = await downloadBody(page, dialog => dialog.getByRole('checkbox', { name: 'Chapter 1', exact: true }).uncheck())
  expect(onlyFirst).toBe('Revised preface.')
  expect(await downloadText(page)).toBe('正文\nRevised preface.\nChapter 1\nDo not send.')
})
