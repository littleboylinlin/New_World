import { expect, test } from './app-test.mjs'
import { startWork } from './navigation-helpers.mjs'
import { openFromChapterMenu, paragraph, referenceText, seedChapters } from './split-helpers.mjs'
import { chapterText } from './writing-motion-helpers.mjs'

const text = page => page.getByRole('textbox', { name: 'Chapter text', exact: true })
const panel = page => page.getByRole('search')
const field = page => panel(page).getByRole('searchbox')
const action = (page, name) => panel(page).getByRole('button', { name, exact: true })
const replaceAll = page => action(page, 'Replace all in this chapter')

async function prepare(page) {
  await page.keyboard.press('ControlOrMeta+f')
  await field(page).fill('Ann')
  await action(page, 'Whole word').click()
  await panel(page).getByRole('textbox', { name: 'Replace with' }).fill('Jo')
}

test.describe('English rename', () => {
  test.use({ locale: 'en-US' })
  test.beforeEach(async ({ page }) => {
    await page.goto('/#/original')
    await startWork(page)
    await page.getByRole('textbox', { name: 'Work title' }).fill('The crossing')
    await page.getByRole('button', { name: 'Create novel' }).click()
    await expect(text(page)).toBeVisible()
  })

  test('光标待输入的格式不会传给姓名替换，撤销保留原始标记 @webkit @firefox', async ({ page }) => {
    const before = await text(page).evaluate(node => {
      node.editor.commands.setContent('<p>🌍Ann’s <em>ANN</em>!</p>')
      node.editor.view.focus()
      return node.editor.getJSON()
    })
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.press('ControlOrMeta+b')
    expect(await text(page).evaluate(node => node.editor.state.storedMarks?.map(mark => mark.type.name))).toEqual(['bold'])
    await prepare(page)
    await expect(panel(page).getByRole('status')).toHaveText('1/2')
    await replaceAll(page).click()
    await expect(text(page)).toHaveText('🌍Jo’s Jo!')
    await expect(text(page).locator('em')).toHaveText('Jo')
    await expect(text(page).locator('strong')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => text(page).evaluate(node => node.editor.getJSON())).toEqual(before)
  })

  test('正文输入法组字时暂停替换，取消组字后可正常替换 @webkit @firefox', async ({ page }) => {
    await text(page).fill('Ann Ann')
    await prepare(page)
    await expect(replaceAll(page)).toBeEnabled()
    await text(page).focus()
    await page.keyboard.press('ControlOrMeta+End')
    await text(page).dispatchEvent('compositionstart', { data: '' })
    expect(await text(page).evaluate(node => node.editor.view.composing)).toBe(true)
    // A toolbar press must not rewrite the DOM that the input method still owns.
    await replaceAll(page).evaluate(button => button.click())
    expect(await text(page).textContent()).toBe('Ann Ann')
    await expect(action(page, 'Replace')).toBeDisabled()
    await expect(replaceAll(page)).toBeDisabled()
    await text(page).dispatchEvent('compositionend', { data: '' })
    await expect(replaceAll(page)).toBeEnabled()
    await replaceAll(page).click()
    await expect(text(page)).toHaveText('Jo Jo')
  })

  test('输入框值恢复后不能继续替换之前查找的词 @webkit @firefox', async ({ page }) => {
    await text(page).fill('Ann crosses the river.')
    await prepare(page)
    await expect(replaceAll(page)).toBeEnabled()
    await field(page).evaluate(node => { node.value = 'river' })
    await replaceAll(page).click()
    await expect(text(page)).toHaveText('Ann crosses the river.')
    await expect(text(page).locator('.found-text-current')).toHaveText('river')
    await action(page, 'Replace').click()
    await expect(text(page)).toHaveText('Ann crosses the Jo.')
  })

  test('过长选区不能被截断为可误替换的前缀，尤其是组合音标和代理对', async ({ page }) => {
    for (const tail of ['Ce\u0301line', ' 𐐀nn']) {
      const selection = 'Book '.repeat(102) + tail
      const selected = await text(page).evaluate((node, value) => {
        node.editor.commands.setContent({
          type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }],
        })
        node.editor.view.focus()
        node.editor.commands.setTextSelection({ from: 1, to: value.length + 1 })
        return node.editor.state.doc.textContent
      }, selection)
      expect(selected).toBe(selection)
      await page.keyboard.press('ControlOrMeta+f')
      await expect(field(page)).toBeFocused()
      await expect(panel(page).getByRole('status')).not.toHaveText('…')
      await panel(page).getByRole('textbox', { name: 'Replace with' }).fill('Jo')
      await replaceAll(page).evaluate(button => button.click())
      expect(await text(page).evaluate(node => node.editor.state.doc.textContent)).toBe(selection)
      expect(await field(page).inputValue()).toBe('')
      await expect(replaceAll(page)).toBeDisabled()
      await field(page).fill('Book')
      await expect(replaceAll(page)).toBeEnabled()
      await page.keyboard.press('Escape')
      expect(await text(page).evaluate(node => node.editor.state.doc.textContent)).toBe(selection)
    }
  })

  test('软连字符和不可见接合符不把词内姓名误认成整词 @webkit @firefox', async ({ page }) => {
    const protectedText = 'É\u00adAnn Ann\u00adée 𐐀\u200cAnn Ann\u200d\u0301 Ann\u2060ée'
    await text(page).fill(protectedText + " Ann’s Ann-Marie ann's")
    await prepare(page)
    await expect(panel(page).getByRole('status')).toHaveText('1/3')
    await replaceAll(page).click()
    expect(await text(page).evaluate(node => node.editor.state.doc.textContent)).toBe(protectedText + " Jo’s Jo-Marie Jo's")
  })
})

test('切换分屏只清理曾经查找的窗格，重新查找不残留另一稿高亮', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await seedChapters(page, [['启程', [paragraph('Ann sails.')]], ['入港', [paragraph('Jo arrives.')]]])
  await openFromChapterMenu(page, '入港')
  await expect(referenceText(page)).toHaveText('Jo arrives.')
  await chapterText(page).click()
  await page.keyboard.press('ControlOrMeta+f')
  await field(page).fill('Ann')
  await expect(chapterText(page).locator('.found-text-current')).toHaveText('Ann')
  await referenceText(page).click()
  await expect(panel(page)).toBeHidden()
  await expect(chapterText(page).locator('.found-text')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+f')
  await field(page).fill('Jo')
  await expect(referenceText(page).locator('.found-text-current')).toHaveText('Jo')
  await expect(action(page, '全部替换')).toBeHidden()
  await chapterText(page).click()
  await expect(panel(page)).toBeHidden()
  await expect(page.locator('.found-text')).toHaveCount(0)
})
