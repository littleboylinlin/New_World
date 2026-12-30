import { bookCount, expectUntouched, exportedProject, folderFiles, pickerInOpfs, seedFolder } from './web-folder-helpers.mjs'
import { startWork } from './navigation-helpers.mjs'
import { test as base } from '@playwright/test'
import { expect, test, withoutRelease } from './app-test.mjs'
import { saveNow } from './editor-helpers.mjs'

const day = 24 * 60 * 60 * 1000

async function newNovel(page, title, text) {
  await page.goto('/#/original')
  await startWork(page)
  await page.getByRole('textbox', { name: '作品名' }).fill(title)
  await page.getByRole('button', { name: '创建小说' }).click()
  const editor = page.getByRole('textbox', { name: '章节正文' })
  await editor.fill(text)
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  return editor
}

test.describe('持久化存储', () => {
  test('启动时申请持久化，设置里显示结果并可再次申请', async ({ page, context }) => {
    await context.addInitScript(() => {
      window.persistCalls = 0
      let granted = sessionStorage.getItem('granted') === '1'
      StorageManager.prototype.persisted = async () => granted
      StorageManager.prototype.persist = async () => {
        window.persistCalls++
        granted = window.allowPersist === true
        if (granted) sessionStorage.setItem('granted', '1')
        return granted
      }
    })
    await page.goto('/')
    await expect.poll(() => page.evaluate(() => window.persistCalls)).toBe(1)
    await page.goto('/#/settings/storage')
    const value = page.locator('.web-storage-row').first().locator('.web-storage-value')
    await expect(value).toContainText('未获得')
    await page.evaluate(() => { window.allowPersist = true })
    await page.getByRole('button', { name: '申请持久化' }).click()
    await expect(value).toContainText('已获得')
    await expect(page.getByRole('button', { name: '申请持久化' })).toBeHidden()
    expect(await page.evaluate(() => window.persistCalls)).toBe(2)
  })
})

test.describe('检查本地文件夹', () => {
  test('显式另存工程、自动保存不改外部文件，清空浏览器后可选定副本预览读回', async ({ page, context }) => {
    await pickerInOpfs(context)
    await context.route('**/blank.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>blank</title>' }))
    const editor = await newNovel(page, '雾港', '雾从海面漫上来的时候。')
    await page.goto('/#/settings/storage')
    await page.getByRole('button', { name: '选择文件夹' }).click()
    const status = page.locator('.web-storage-folder > .web-storage-value')
    await expect(status).toContainText('检查了 0 个工程文件')
    expect(await folderFiles(page)).toEqual({})

    // Stand in only for the explicit native Save As picker, independent of
    // the remembered directory. The writes and reads use actual OPFS files.
    await page.evaluate(() => {
      window.showSaveFilePicker = async ({ suggestedName }) => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked')
        return dir.getFileHandle(suggestedName, { create: true })
      }
    })
    const saveAs = async (name) => {
      await page.getByRole('button', { name: '另存工程' }).click()
      const dialog = page.getByRole('dialog', { name: '另存工程' })
      const field = dialog.locator('[name=filename]')
      await expect(field).toHaveValue(/^雾港_\d{4}-.*\.newworld$/)
      await field.fill(name)
      await dialog.getByRole('button', { name: '保存工程' }).click()
      return dialog
    }
    await expect(await saveAs('第一份.newworld')).toHaveCount(0)
    const first = await folderFiles(page)
    expect(Object.keys(first)).toEqual(['第一份.newworld'])
    expect(Buffer.from(first['第一份.newworld'], 'base64').includes('雾从海面漫上来的时候。')).toBe(true)
    await page.goBack()
    await expect(editor).toBeVisible()
    await editor.fill('林栖正把最后一盏灯点亮。')
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.waitForTimeout(1600)
    expect(await folderFiles(page)).toEqual(first)
    await page.goto('/#/settings/storage')
    const existing = await saveAs('第一份.newworld')
    await expect(existing).toContainText('请另选新文件名')
    expect(await folderFiles(page)).toEqual(first)
    await existing.locator('[name=filename]').fill('第二份.newworld')
    await existing.getByRole('button', { name: '保存工程' }).click()
    await expect(existing).toHaveCount(0)
    const files = await folderFiles(page)
    expect(files['第一份.newworld']).toBe(first['第一份.newworld'])
    expect(Buffer.from(files['第二份.newworld'], 'base64').includes('林栖正把最后一盏灯点亮。')).toBe(true)

    // Clearing site data takes the library and the remembered folder, but not the folder itself.
    await page.goto('/blank.html')
    await page.evaluate(() => Promise.all(['new-world-library', 'new-world-folder'].map((name) => new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = resolve
      request.onerror = () => reject(request.error)
    }))))
    await page.goto('/#/original')
    await expect(page.getByText('雾港')).toHaveCount(0)
    await page.goto('/#/settings/storage')
    await expect(status).toHaveText('还没有选择文件夹')
    await page.getByRole('button', { name: '选择文件夹' }).click()
    await expect(status).toContainText('检查了 2 个工程文件')
    expect(await bookCount(page)).toBe(0)
    await page.getByRole('button', { name: '预览导入 第二份.newworld' }).click()
    await page.getByRole('button', { name: '确认导入' }).click()
    await expectUntouched(page, files)
    await expect(page.getByRole('textbox', { name: '章节正文' })).toHaveText('林栖正把最后一盏灯点亮。')
  })

  test('重新选择同一文件夹不会重复导入，解除关联后不再访问', async ({ page, context }) => {
    await pickerInOpfs(context)
    const editor = await newNovel(page, '回信', '第一封信。')
    const bytes = await exportedProject(page)
    await seedFolder(page, { '回信.newworld': bytes })
    const before = await folderFiles(page)
    await page.goto('/#/settings/storage')
    await page.getByRole('button', { name: '选择文件夹' }).click()
    const status = page.locator('.web-storage-folder > .web-storage-value')
    await expect(status).toContainText('检查了 1 个工程文件')
    await page.getByRole('button', { name: '更换文件夹' }).click()
    await expect(status).toContainText('检查了 1 个工程文件')
    await expect(page.locator('.web-folder-file')).toContainText('与本机记录一致')
    await page.getByRole('button', { name: '解除关联' }).click()
    await expect(status).toHaveText('还没有选择文件夹')
    const accesses = await page.evaluate(() => window.accessModes)
    await page.goto('/#/original')
    await page.getByRole('link', { name: /回信/ }).first().click()
    await editor.fill('不该写进文件夹的段落。')
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.waitForTimeout(1600)
    await expectUntouched(page, before)
    expect(await page.evaluate(() => window.accessModes)).toEqual(accesses)
    expect(await bookCount(page)).toBe(1)
  })

  test('不支持文件夹的浏览器仍可手工下载和导入工程 @webkit', async ({ page, context }) => {
    await context.addInitScript(() => { delete window.showDirectoryPicker; window.showSaveFilePicker = undefined })
    await newNovel(page, '一封信', '手工副本。')
    await page.goto('/#/settings/storage')
    await expect(page.locator('.web-storage-folder')).toContainText('当前浏览器不支持选择文件夹')
    await expect(page.getByRole('button', { name: '选择文件夹' })).toHaveCount(0)
    await page.getByRole('button', { name: '另存工程' }).click()
    const suggested = await page.getByRole('dialog').locator('[name=filename]').inputValue()
    expect(suggested).toMatch(/^一封信_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.newworld$/)
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: '保存工程' }).click()
    const saved = await download
    expect(saved.suggestedFilename()).toBe(suggested)
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: '导入单个工程' }).click()
    await (await chooser).setFiles(await saved.path())
    await expect(page.getByRole('dialog', { name: '导入工程预览' })).toContainText('一封信')
    await page.getByRole('button', { name: '取消' }).click()
    expect(await bookCount(page)).toBe(1)
  })
})

test.describe('备份提醒', () => {
  const reminder = (page) => page.locator('.corner-tip[data-tip="backup"]')
  const lastBackup = (context, daysAgo) => context.addInitScript((age) => {
    if (sessionStorage.getItem('seeded')) return
    sessionStorage.setItem('seeded', '1')
    localStorage.setItem('new-world:last-library-backup', String(Date.now() - age))
  }, daysAgo * day)

  test('全库提醒打开 ZIP 备份设置，生成 ZIP 才重置计时 @webkit', async ({ page, context }) => {
    await lastBackup(context, 9)
    await newNovel(page, '提醒测试', '需要备份的段落。')
    await page.reload()
    await expect(reminder(page)).toContainText('已经 9 天没有生成全库 ZIP')
    const before = await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))
    await reminder(page).getByRole('button', { name: '打开全库备份' }).click()
    await expect(page).toHaveURL(/#\/settings\/backup$/)
    expect(await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))).toBe(before)
    await expect(reminder(page)).toHaveCount(0)
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '立即备份' }).click()])
    expect(download.suggestedFilename()).toMatch(/^New-World-backup-.*\.zip$/)
    const recorded = Number(await page.evaluate(() => localStorage.getItem('new-world:last-library-backup')))
    expect(Math.abs(Date.now() - recorded)).toBeLessThan(60_000)
    expect(await page.evaluate(() => localStorage.getItem('new-world:last-project-export'))).toBeNull()
    await expect(page.locator('.web-backup-summary')).toContainText('未检查')
    const dates = page.locator('.web-backup-summary dl')
    await expect(dates).not.toHaveAttribute('role', 'status')
    await expect(dates).toHaveAttribute('aria-live', 'polite')
    await expect(dates.getByRole('term')).toHaveCount(3)
    await expect(dates.getByRole('definition')).toHaveCount(3)
    await page.reload()
    await page.waitForTimeout(300)
    await expect(reminder(page)).toHaveCount(0)
  })

  test('单书工程、旧版通用导出和只读检查都不能抵充全库 ZIP 或关闭提醒', async ({ page, context }) => {
    await pickerInOpfs(context)
    await lastBackup(context, 9)
    await newNovel(page, '单书测试', '不会更新全库时间。')
    const before = await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))
    const project = await exportedProject(page)
    const projectAt = Number(await page.evaluate(() => localStorage.getItem('new-world:last-project-export')))
    expect(Math.abs(Date.now() - projectAt)).toBeLessThan(60_000)
    await seedFolder(page, { '单书测试.newworld': project })
    await page.goto('/#/settings/storage')
    await page.getByRole('button', { name: '选择文件夹' }).click()
    await expect(page.locator('.web-folder-file')).toContainText('与本机记录一致')
    expect(await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))).toBe(before)
    await page.evaluate(() => {
      localStorage.setItem('new-world:last-export', String(Date.now()))
      localStorage.setItem('new-world:last-library-inspection', String(Date.now()))
    })
    await page.goto('/#/settings/backup')
    await page.reload()
    const summary = page.locator('.web-backup-summary')
    await expect(summary).toContainText('最近检查全库 ZIP')
    await expect(summary).not.toContainText('未检查')
    await expect(summary).not.toContainText('未生成')
    await expect(reminder(page)).toContainText('已经 9 天没有生成全库 ZIP')
    expect(await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))).toBe(before)
  })

  test('首次出现作品只启动计时，旧版时间和损坏记录不伪造全库成功', async ({ page }) => {
    await newNovel(page, '第一次写作', '这是第一章。')
    await expect.poll(() => page.evaluate(() => Number(localStorage.getItem('new-world:first-work-seen')))).toBeGreaterThan(0)
    await page.goto('/#/settings/backup')
    const summary = page.locator('.web-backup-summary')
    await expect(summary).toContainText('未生成')
    await expect(summary).toContainText('未检查')
    expect(await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))).toBeNull()
    await expect(reminder(page)).toHaveCount(0)
    await page.evaluate((day) => localStorage.setItem('new-world:first-work-seen', String(Date.now() - 8 * day)), day)
    await page.reload()
    await expect(reminder(page)).toContainText('还没有全库 ZIP 生成记录')
    await page.evaluate(() => {
      localStorage.removeItem('new-world:first-work-seen')
      localStorage.setItem('new-world:last-export', String(Date.now()))
      localStorage.setItem('new-world:last-library-backup', 'not-a-number')
      localStorage.setItem('new-world:last-library-inspection', '1e22')
    })
    await page.reload()
    await expect(reminder(page)).toContainText('还没有全库 ZIP 生成记录')
    await expect(summary).toContainText('未生成')
    await expect(summary).toContainText('未检查')
  })

  test('7 天内或书库为空时不提示', async ({ page, context }) => {
    await lastBackup(context, 3)
    await newNovel(page, '刚备份过', '内容。')
    await page.reload()
    await page.waitForTimeout(300)
    await expect(reminder(page)).toHaveCount(0)

    const fresh = await page.context().browser().newContext()
    await withoutRelease(fresh)
    await lastBackup(fresh, 30)
    const empty = await fresh.newPage()
    await empty.goto('/')
    await empty.waitForTimeout(500)
    await expect(reminder(empty)).toHaveCount(0)
    await fresh.close()
  })

  test('关闭后暂不提示；选择不再提醒后关闭，设置里可以重新打开', async ({ page, context }) => {
    await lastBackup(context, 8)
    await newNovel(page, '关闭提醒', '内容。')
    await page.reload()
    await reminder(page).getByRole('button', { name: '关闭提示' }).click()
    await expect(reminder(page)).toHaveCount(0)
    await page.reload()
    await page.waitForTimeout(300)
    await expect(reminder(page)).toHaveCount(0)

    await page.evaluate(() => localStorage.removeItem('new-world:backup-reminder:dismissed'))
    await page.reload()
    await reminder(page).getByRole('button', { name: '不再提醒' }).click()
    await expect(reminder(page)).toHaveCount(0)
    await page.goto('/#/settings/backup')
    const toggle = page.getByRole('checkbox', { name: '超过 7 天没有生成全库 ZIP 时提醒我' })
    await expect(toggle).not.toBeChecked()
    await page.goto('/')
    await page.waitForTimeout(300)
    await expect(reminder(page)).toHaveCount(0)
    await page.goto('/#/settings/backup')
    await toggle.check()
    await page.goto('/')
    await expect(reminder(page)).toContainText('已经 8 天没有生成全库 ZIP')
  })
})

base.describe('网页版存储说明', () => {
  base('首次打开时说明数据由浏览器保存，知道了以后不再出现', async ({ page, context }) => {
    await withoutRelease(context)
    await page.goto('/')
    const notice = page.locator('.corner-tip[data-tip="web-notice"]')
    await expect(notice).toContainText('网页版的数据由浏览器保存，清理浏览器数据可能会丢失。长期写作建议使用桌面版。')
    await notice.getByRole('button', { name: '知道了' }).click()
    await expect(notice).toHaveCount(0)
    await page.reload()
    await page.waitForTimeout(300)
    await expect(notice).toHaveCount(0)
    await page.goto('/#/settings/storage')
    await expect(page.locator('.web-storage-warning')).toContainText('长期写作建议使用桌面版')
  })

  base('英文界面显示英文说明', async ({ browser }) => {
    const context = await withoutRelease(await browser.newContext({ locale: 'en-US' }))
    const page = await context.newPage()
    await page.goto('/')
    await expect(page.locator('.corner-tip[data-tip="web-notice"]')).toContainText('clearing browser data can erase it')
    await page.goto('/#/settings/storage')
    await expect(page.locator('.web-storage-warning')).toContainText('For long-term writing, use the desktop app.')
    await expect(page.locator('.web-storage-folder')).toContainText('Local folder · Read only')
    await context.close()
  })
})
