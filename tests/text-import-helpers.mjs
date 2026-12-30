import { readFile } from 'node:fs/promises'
import { expect } from './app-test.mjs'
import { chooseImportType } from './navigation-helpers.mjs'
import { workAction } from './editor-helpers.mjs'

export async function openSource(page, source, library = 'original') {
  await page.goto('/#/' + library)
  await page.locator('input[type=file]').setInputFiles(source)
  await chooseImportType(page, library)
  const title = source.name.replace(/\.[^.]+$/, '')
  await page.getByRole('link', { name: '查看 ' + title, exact: true }).click()
  if (library === 'reference') await page.getByRole('link', { name: '查看原文 ' + title, exact: true }).click()
  await expect(page.getByRole('heading', { name: title, exact: true, level: 1 })).toBeVisible()
}

export async function expectOriginalBytes(page, source) {
  const download = page.waitForEvent('download')
  await workAction(page, '下载原文件')
  const file = await download
  expect(file.suggestedFilename()).toBe(source.name)
  expect(await readFile(await file.path())).toEqual(source.buffer)
}

export const manuscript = page => page.getByRole('textbox', { name: '章节正文', exact: true })
