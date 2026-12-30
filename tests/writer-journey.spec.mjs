import { readFile } from 'node:fs/promises'
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js'
import { test, expect, pastFirstVisit, withoutRelease } from './app-test.mjs'
import { startWork } from './navigation-helpers.mjs'
import { editorAction, saveNow } from './editor-helpers.mjs'

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const backup = page => page.locator('.settings-panel[data-category="backup"]')
const dialog = page => page.getByRole('dialog')
const body = page => page.locator('.editor-paper .novel-body').first()

async function pick(page, action, path) {
  const event = page.waitForEvent('filechooser')
  await button(backup(page), action).click()
  await (await event).setFiles(path)
}

async function download(page, control, path) {
  const event = page.waitForEvent('download')
  await control.click()
  const file = await event
  await file.saveAs(path)
  expect(await file.failure()).toBeNull()
  return file.suggestedFilename()
}

async function checkReview(path, confidential, text, language) {
  const file = new ZipReader(new Uint8ArrayReader(await readFile(path)), { useWebWorkers: false })
  try {
    const contents = new Map()
    for (const entry of await file.getEntries()) {
      if (entry.directory) continue
      const value = await entry.getData(new TextWriter(), { checkSignature: true })
      for (const field of confidential) expect(entry.filename + value).not.toContain(field)
      contents.set(entry.filename, value)
    }
    const opf = contents.get('OEBPS/content.opf')
    expect(opf).toContain('<dc:language>' + language + '</dc:language>')
    expect(opf).not.toMatch(/dc:creator|dc:description/)
    expect(contents.get('OEBPS/chapters/chapter-001.xhtml')).toContain(text)
  } finally { await file.close() }
}

// Only interact with the real browser controls. The recipient's IndexedDB,
// storage, language preferences and cookies are all new.
for (const en of [false, true]) {
  const locale = en ? 'en-US' : 'zh-CN'
  const language = en ? 'en' : 'zh-CN'
  const title = en ? 'The December Ferry' : '岁末的渡船'
  const author = en ? 'A. K. North' : '北桥旧客'
  const text = en ? 'Élan opened the door. A silver key fell.' : '冬夜，银色的钥匙掉落在船头。'

  test.describe(locale + ' 写作与交付', () => {
    test.use({ locale, viewport: { width: 1280, height: 720 }, colorScheme: en ? 'dark' : 'light' })
    test('新建起笔、重开、匿名交稿和独立设备体检恢复 @webkit @firefox', async ({ page, browser }, info) => {
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      await page.goto('/')
      await startWork(page)
      const form = dialog(page)
      await form.getByLabel(en ? 'Work title' : '作品名', { exact: true }).fill(title)
      await form.getByLabel(en ? 'Manuscript language' : '书稿语言', { exact: true }).selectOption(language)
      await form.locator('.work-optional summary').click()
      await form.getByLabel(en ? 'Author' : '作者', { exact: true }).fill(author)
      await button(form, en ? 'Create novel' : '创建小说').click()
      await expect(body(page)).toBeFocused()
      await page.keyboard.insertText(text)
      await saveNow(page)
      await expect(page.locator('.save-status')).toHaveText(en ? 'Saved' : '已保存')
      await page.locator('#home-link').click()
      await page.reload()
      await page.locator('.recent-link').filter({ hasText: title }).click()
      await expect(body(page)).toHaveText(text)
      await expect(body(page)).toHaveAttribute('lang', language)
      await editorAction(page, en ? 'Export' : '导出')
      await form.getByRole('radio', { name: 'EPUB', exact: true }).check()
      await form.getByRole('checkbox', { name: en ? 'Anonymous review copy' : '匿名审阅副本', exact: true }).check()
      const review = info.outputPath('review.epub')
      const name = await download(page, button(form, en ? 'Start export' : '开始导出'), review)
      expect(name).not.toContain(title)
      expect(name).not.toContain(author)
      await checkReview(review, [title, author], text, language)
      await page.goto('/#/settings/backup')
      const zip = info.outputPath('library.zip')
      await download(page, button(backup(page), en ? 'Back Up Now' : '立即备份'), zip)

      const other = await pastFirstVisit(await withoutRelease(await browser.newContext({ locale })))
      try {
        const recipient = await other.newPage()
        recipient.on('pageerror', e => errors.push(e.message))
        await recipient.goto('/#/settings/backup')
        await pick(recipient, en ? 'Check Backup…' : '备份体检…', zip)
        const check = dialog(recipient)
        await button(check, en ? 'Run Trial Restore' : '在临时空库试恢复').click()
        await expect(check.getByRole('status')).toContainText(en ? 'All records matched' : '已回读全部记录')
        await recipient.keyboard.press('Escape')
        await pick(recipient, en ? 'Restore from Backup…' : '从备份恢复…', zip)
        await button(dialog(recipient), en ? 'Replace Current Library' : '替换当前书库').click()
        await recipient.getByRole('link', { name: en ? 'View 1 active work' : '查看 1 部在写作品' }).click()
        await recipient.getByRole('link', { name: (en ? 'View ' : '查看 ') + title, exact: true }).click()
        await expect(body(recipient)).toHaveText(text)
        await expect(body(recipient)).toHaveAttribute('lang', language)
        await editorAction(recipient, en ? 'Export' : '导出')
        const restored = dialog(recipient)
        await restored.getByRole('radio', { name: 'EPUB', exact: true }).check()
        // Anonymizing the review file must not have removed the real author's metadata.
        await expect(restored.getByRole('region', { name: /EPUB/ })).toContainText(author)
        expect(errors).toEqual([])
      } finally { await other.close() }
    })
  })
}
