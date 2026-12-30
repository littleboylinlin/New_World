import { access, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { seedElectron, startElectron } from './migration.mjs'
import { settings } from './native.mjs'

const password = 'harbour-backup-验收'
const editionName = '新版备份中的续写'
const editionText = '这段续写从 WebView2 返回 Electron 后仍然完整。'

async function backupPanel(page) {
  await page.evaluate(() => { location.hash = '#/settings/backup' })
  const panel = page.locator('.settings-panel[data-category="backup"]')
  await expect(panel).toBeVisible()
  return panel
}

async function setPassword(page, panel) {
  await panel.getByRole('radio', { name: '用密码加密' }).check()
  const prompt = page.getByRole('dialog', { name: '设置备份密码' })
  await prompt.getByLabel('密码', { exact: true }).fill(password)
  await prompt.getByLabel('再次输入密码').fill(password)
  await prompt.getByRole('button', { name: '设置密码' }).click()
  await expect(panel.locator('.backup-state')).toHaveText('之后的备份都会加密。')
}

async function backUp(panel, folder) {
  await panel.getByRole('button', { name: '立即备份' }).click()
  await expect(panel.locator('.backup-state')).toContainText('已备份 1 部作品到')
  const names = (await readdir(folder)).filter((name) => name.startsWith('New-World-backup-'))
  expect(names).toHaveLength(1)
  const path = join(folder, names[0])
  expect((await readFile(path))[6] & 1).toBe(1)
  return path
}

async function restore(page, panel, pick) {
  await Promise.all([panel.getByRole('button', { name: '从备份恢复…' }).click(), pick()])
  const prompt = page.getByRole('dialog', { name: '输入备份密码' })
  const input = prompt.getByLabel('密码', { exact: true })
  await input.fill('错误的密码')
  await prompt.getByRole('button', { name: '打开' }).click()
  await expect(prompt.getByRole('alert')).toHaveText('密码不正确。')
  await input.fill(password)
  await prompt.getByRole('button', { name: '打开' }).click()
  const confirmation = page.getByRole('dialog', { name: '从备份恢复', exact: true })
  await confirmation.getByRole('button', { name: '替换当前书库' }).click()
  await expect(page.getByText('已从备份恢复 1 部作品。')).toBeVisible()
}

async function expectManuscript(page, title) {
  await page.locator('#writing-link').click()
  await page.locator('[data-filter="reference"]').click()
  await page.getByRole('link', { name: `查看 ${title}`, exact: true }).click()
  const source = page.getByRole('link', { name: `查看原文 ${title}`, exact: true })
  await expect(source).toBeVisible()
  await source.click()
  await expect(page.getByRole('button', { name: '下载原文件' })).toBeVisible()
  const body = page.locator('.reading-text')
  await expect(body).toBeVisible()
  expect(await body.evaluate((article) => article.textContent === '跨引擎的正文' + 'x'.repeat(300_000) + '尾')).toBe(true)
}

export async function backupRoundTrip(root, startTauri, chooseFile) {
  const oldRoot = join(root, 'Electron')
  const newRoot = join(root, 'Tauri')
  const oldFolder = join(oldRoot, 'saves')
  const newFolder = join(newRoot, 'saves')
  await settings(oldRoot)
  await settings(newRoot)
  await seedElectron(oldRoot)
  const electron = await startElectron(oldRoot)
  let tauri
  let newPage
  try {
    const oldPage = await electron.firstWindow()
    const oldPanel = await backupPanel(oldPage)
    await setPassword(oldPage, oldPanel)
    const oldBackup = await backUp(oldPanel, oldFolder)

    tauri = await startTauri(newRoot)
    newPage = await tauri.firstWindow()
    await expect(newPage.locator('#main .home[data-empty] .recent-head h2')).toHaveText('开始写作')
    await expect(newPage.locator('.first-work .first-actions button').first()).toBeVisible()
    const newPanel = await backupPanel(newPage)
    await setPassword(newPage, newPanel)
    await restore(newPage, newPanel, () => chooseFile(tauri.pid, '选择备份文件', oldBackup))
    expect((await readdir(newFolder)).some((name) => name.startsWith('New-World-before-restore-'))).toBe(true)
    await expectManuscript(newPage, '旧库手稿')

    await newPage.getByRole('link', { name: '返回续写项目' }).click()
    await newPage.getByRole('button', { name: '新建续写', exact: true }).click()
    const form = newPage.getByRole('dialog', { name: '新建续写', exact: true })
    await form.getByRole('textbox', { name: '续写名称', exact: true }).fill(editionName)
    await form.getByRole('button', { name: '开始续写' }).click()
    const body = newPage.getByRole('textbox', { name: '章节正文', exact: true })
    await body.fill(editionText)
    await body.press('Control+s')
    await expect(newPage.locator('.save-status')).toHaveText('已保存')
    await backupPanel(newPage)
    const newBackup = await backUp(newPanel, newFolder)

    await electron.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, newBackup)
    await restore(oldPage, oldPanel, async () => {})
    expect((await readdir(oldFolder)).some((name) => name.startsWith('New-World-before-restore-'))).toBe(true)
    await expectManuscript(oldPage, '旧库手稿')
    await oldPage.getByRole('link', { name: '返回续写项目' }).click()
    await oldPage.getByRole('link', { name: editionName, exact: true }).click()
    await expect(oldPage.getByRole('textbox', { name: '章节正文', exact: true })).toHaveText(editionText)
    await access(oldBackup)
    expect((await stat(newBackup)).size).toBeGreaterThan(0)
  } finally {
    try {
      await newPage?.evaluate(() => window.newWorldDesktop.setBackupPassword(null)).catch(() => {})
      await tauri?.close()
    } finally { await electron.close() }
  }
}
