import { test, expect } from './app-test.mjs'
import { seedProject, projectFixture } from './project-fixture.mjs'
import { pixel } from './fixtures.mjs'
import { editorAction } from './editor-helpers.mjs'

test('仅打开章内新建或从灵感转任务的对话框，不读取任何已有附件和模板', async ({ page }) => {
  await page.goto('/#/writing')
  await expect(page.getByRole('button', { name: '导入', exact: true })).toBeVisible()
  const work = await page.evaluate(seedProject, projectFixture('original', pixel.toString('base64')))
  const watch = async () => page.evaluate(() => {
    if (!window.extraScans) {
      const read = IDBObjectStore.prototype.getAll
      IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === 'taskAttachments' || this.name === 'taskTemplates') window.extraScans.push(this.name)
        return read.apply(this, args)
      }
    }
    window.extraScans = []
  })
  const dialog = page.getByRole('dialog', { name: '添加任务', exact: true })
  const checks = []
  await page.goto('/#/original/' + work.root + '/' + work.firstEdition)
  await page.getByRole('textbox', { name: '章节正文', exact: true }).click()
  await watch()
  await editorAction(page, '从当前章节创建任务')
  await expect(dialog).toBeVisible()
  checks.push(await page.evaluate(() => window.extraScans))
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.goto('/#/ideas')
  const idea = page.locator('.idea-row').first()
  await idea.locator('.book-menu-toggle').click()
  await watch()
  await page.getByRole('menuitem', { name: '将灵感转换为任务', exact: true }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('任务标题', { exact: true })).not.toHaveValue('')
  checks.push(await page.evaluate(() => window.extraScans))
  expect(checks).toEqual([[], []])
})
