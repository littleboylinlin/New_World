import { test, expect } from './app-test.mjs'
import { file } from './fixtures.mjs'
import { expectOriginalBytes, manuscript, openSource } from './text-import-helpers.mjs'

const sentence = 'I can’t write today. I won’t stop.'
const legacy = Buffer.from('4368617074657220310a492063616e927420777269746520746f6461792e204920776f6e92742073746f702e', 'hex')
const examples = [
  ['Windows-1252', legacy, sentence],
  ['GB18030 / GBK', Buffer.from('436861707465722049490a492063616ea1af742077726974652e20b4b0b1dfb5c4b5c6d5d5c1c1c2ebcdb7a3acc2c3c8cbd7dfb9fda1a3', 'hex'), 'I can’t write. 窗边的灯照亮码头，旅人走过。'],
  ['Big5', Buffer.from('436861707465722049490a54686520686172626f75722e20b5a1c3e4aababf4fb7d3ab47bd58c059a141aec8a448a8abb94ca143', 'hex'), 'The harbour. 窗邊的燈照亮碼頭，旅人走過。'],
  ['UTF-8', Buffer.from('Chapter 1\n' + sentence + ' 窗边的灯。'), sentence + ' 窗边的灯。'],
]

for (const [encoding, bytes, expected] of examples) {
  test(encoding + ' 自动识别和转稿预览一致，重载后逐字节下载原件', async ({ page }, testInfo) => {
    const source = file('Nightwatch.txt', bytes)
    await openSource(page, source)
    await expect(page.getByRole('article')).toContainText(expected)
    await expect(page.getByRole('combobox', { name: '编码', exact: true })).toContainText('自动 · ' + encoding)
    const warning = page.locator('.encoding-review')
    if (encoding === 'UTF-8') await expect(warning).toBeHidden()
    else {
      await expect(warning).toContainText(encoding)
      await expect(warning).toContainText(expected)
      if (encoding === 'Windows-1252') await page.screenshot({ path: testInfo.outputPath('windows-1252-review.png') })
    }
    await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
    await expect(manuscript(page)).toContainText(expected)
    await page.reload()
    await expect(manuscript(page)).toContainText(expected)
    await expectOriginalBytes(page, source)
  })
}

test('可从错误的手动编码恢复。较晚出现的弯撇号也列在转换旁', async ({ page }) => {
  const source = file('Old notes.txt', Buffer.concat([Buffer.from('Opening lines. '.repeat(180) + '\n'), legacy]))
  await openSource(page, source)
  const warning = page.locator('.encoding-review')
  await expect(warning).toContainText(sentence)
  const select = page.getByRole('combobox', { name: '编码', exact: true })
  await select.selectOption('gb18030')
  await expect(warning).toContainText('I can抰 write today.')
  await select.selectOption('utf-8')
  await expect(page.locator('.reader-panel [role="alert"]')).toBeVisible()
  await expect(warning).toBeHidden()
  await select.selectOption('windows-1252')
  await expect(warning).toContainText(sentence)
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toContainText('Opening lines.')
  await page.getByRole('button', { name: 'Chapter 1', exact: true }).click()
  await expect(manuscript(page)).toContainText(sentence)
  await expectOriginalBytes(page, source)
})
