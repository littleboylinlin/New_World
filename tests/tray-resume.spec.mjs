import { expect, test } from './app-test.mjs'
import { file } from './fixtures.mjs'
import { saveNow } from './editor-helpers.mjs'
import { manuscript, openSource } from './text-import-helpers.mjs'

test('桌面托盘最近作品返回实际写作章节，显式原件和其他命令仍按各自地址打开', async ({ page }) => {
  await page.addInitScript(() => {
    window.newWorldDesktop = {
      platform: 'linux', arch: 'x64',
      onUpdateProgress() {}, onCloseRequested() {}, isMaximized: async () => false, onMaximizeChange() {},
      minimizeWindow() {}, toggleMaximizeWindow() {}, closeWindow() {},
      getStorageLocation: async () => ({ path: '/synthetic', defaultPath: '/synthetic', custom: false }),
      onCommand(handler) { window.tray = handler },
      setRecentWorks(works) { window.menuWorks = works },
    }
  })
  await openSource(page, file('雾钟.txt', 'Chapter One\nOriginal opening.\nChapter II\nOriginal ending.'))
  await page.getByRole('button', { name: '转换为编辑稿', exact: true }).click()
  await expect(manuscript(page)).toContainText('Original opening.')
  await page.locator('.chapter-jump').filter({ hasText: 'Chapter II' }).click()
  await expect(manuscript(page)).toContainText('Original ending.')
  await manuscript(page).fill('A new ending in the second chapter.')
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  const version = new URL(page.url()).hash
  await page.locator('#home-link').click()
  await page.locator('.recent-projects').getByRole('link', { name: '查看原文件', exact: true }).click()
  await expect(page.locator('.reading-text')).toContainText('Original ending.')
  await expect(page.locator('.reading-text')).not.toContainText('A new ending')
  const project = new URL(page.url()).hash
  await expect.poll(() => page.evaluate(() => window.menuWorks)).toEqual([{ title: '雾钟', hash: project }])
  await page.evaluate(() => window.tray({ type: 'open', hash: window.menuWorks[0].hash }))
  await expect(manuscript(page)).toHaveText('A new ending in the second chapter.')
  expect(new URL(page.url()).hash).toBe(version)
  await page.evaluate(() => {
    // An older metadata lookup must not pull the user out of a newer command.
    window.tray({ type: 'open', hash: window.menuWorks[0].hash })
    window.tray({ type: 'open', hash: '#/settings/ai' })
  })
  await expect(page.locator('.settings-main')).toBeVisible()
  await expect(page).toHaveURL(/#\/settings\/ai$/)
})
