import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { test, expect } from './app-test.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
async function sample(letter) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  // Two archives from the very same second, differing only after the first 4 MiB.
  const data = {
    format: 'new-world-backup', version: 1, createdAt: 1740000000000,
    app: 'Private Author\nSecret Title', books: [], files: [], editions: [], chapters: [], trash: [],
  }
  const text = JSON.stringify(data) + ' '.repeat(4 * 1024 ** 2) + letter
  await writer.add('new-world-backup.json', new TextReader(text), { level: 0 })
  return Buffer.from(await writer.close())
}

async function inspect(page, buffer) {
  const choosing = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '备份体检…', exact: true }).click()
  await (await choosing).setFiles({ name: 'Secret Library.zip', mimeType: 'application/zip', buffer })
  const report = page.locator('.backup-report')
  await expect(report).toHaveText(/尚未进行实际试恢复/)
  return report
}

test('交接单能区分跨块、同时间同大小的文件，且旧版自由文本不会变成署名 @webkit', async ({ page }) => {
  await page.goto('/#/settings/backup')
  const a = await sample(' '), b = await sample('\n')
  expect(a.length).toBe(b.length)
  const codes = []
  for (const data of [a, b]) {
    const report = await inspect(page, data)
    const facts = report.locator('.backup-check-facts')
    await expect(facts).not.toContainText('Private Author')
    const code = 'NW1-' + sha(sha(data.subarray(0, 4 * 1024 ** 2)) + sha(data.subarray(4 * 1024 ** 2)))
    codes.push(code)
    await expect(facts).toContainText(code)
    await page.setViewportSize({ width: 375, height: 667 })
    expect(await report.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(report.getByRole('button', { name: '保存交接单' })).toBeInViewport({ ratio: 1 })
    expect(await report.locator('.backup-report-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    const download = page.waitForEvent('download')
    await report.getByRole('button', { name: '保存交接单' }).click()
    const receipt = await readFile(await (await download).path(), 'utf8')
    expect(receipt).toContain(code)
    expect(receipt).not.toMatch(/Private Author|Secret/)
    await report.getByRole('button', { name: '关闭' }).click()
  }
  expect(codes[0]).not.toBe(codes[1])
})

test('试恢复核对原文件身份，文件读取结果变化不能给出通过结论', async ({ page }) => {
  await page.goto('/#/settings/backup')
  const report = await inspect(page, await sample(' '))
  await page.evaluate(() => {
    const slice = File.prototype.slice
    File.prototype.slice = function (...args) {
      if (this.name === 'Secret Library.zip' && args[0] === 4 * 1024 ** 2) return new Blob(['changed'])
      return slice.apply(this, args)
    }
  })
  await report.getByRole('button', { name: '在临时空库试恢复' }).click()
  await expect(report.getByRole('alert')).toContainText('重新选择')
  await expect(report.getByRole('status')).toContainText('尚未进行实际试恢复')
  expect(await page.evaluate(async () => (await indexedDB.databases()).some(db => db.name?.startsWith('new-world-restore-trial-')))).toBe(false)
})
