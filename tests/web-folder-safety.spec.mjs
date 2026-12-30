import { readFile } from 'node:fs/promises'
import { expect, test, pastFirstVisit, withoutRelease } from './app-test.mjs'
import { editorAction, saveNow } from './editor-helpers.mjs'
import { createAnnotation, selectReading } from './annotation-helpers.mjs'
import { boardState, newCard, openStoryWindow } from './story-settings-helpers.mjs'
import { startWork } from './navigation-helpers.mjs'
import { bookCount, expectUntouched, exportedProject, folderFiles, pickerInOpfs, seedFolder } from './web-folder-helpers.mjs'

let a, b, standardName, manualName
const editor = (page) => page.getByRole('textbox', { name: '章节正文' })
const row = (page, name) => page.locator('.web-folder-file').filter({ hasText: name })
const preview = (page, name) => row(page, name).getByRole('button', { name: '预览导入' }).click()
const confirm = (page) => page.getByRole('button', { name: '确认导入' }).click()
const chooseFolder = (page) => page.getByRole('button', { name: '选择文件夹' }).click()
const inspect = (page) => page.getByRole('button', { name: '重新检查' }).click()

async function write(page, text) {
  await editor(page).fill(text)
  await saveNow(page)
  await expect(page.locator('.save-status')).toHaveText('已保存')
}

test.beforeAll(async ({ browser, baseURL }) => {
  const context = await pastFirstVisit(await withoutRelease(await browser.newContext({ baseURL, locale: 'zh-CN' })))
  try {
    await pickerInOpfs(context)
    const page = await context.newPage()
    await page.goto('/#/original')
    await startWork(page)
    await page.getByRole('textbox', { name: '作品名' }).fill('灯塔')
    await page.getByRole('button', { name: '创建小说' }).click()
    await write(page, 'VERSION_A')
    const id = new URL(page.url()).hash.split('/')[2]
    const suffix = ' (' + id.slice(0, 8) + ').newworld'
    standardName = '灯塔' + suffix
    manualName = '手工保留' + suffix
    a = await exportedProject(page)
    await page.getByRole('link', { name: /灯塔/ }).first().click()
    await write(page, 'VERSION_B')
    b = await exportedProject(page)
    expect(a.includes('VERSION_A')).toBe(true)
    expect(a.includes('VERSION_B')).toBe(false)
    expect(b.includes('VERSION_B')).toBe(true)
  } finally {
    await context.close()
  }
})

test.beforeEach(async ({ context }) => { await pickerInOpfs(context) })

async function importOld(page) {
  await page.goto('/#/writing')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '导入', exact: true }).click()
  await (await chooser).setFiles({ name: standardName, mimeType: 'application/zip', buffer: a })
  await confirm(page)
  await expect(editor(page)).toHaveText('VERSION_A')
}

test('旧库接入新修订、同后缀手工副本和损坏文件，原字节不变，可明确导入独立副本 @firefox', async ({ page }) => {
  await importOld(page)
  await page.goto('/#/settings/storage')
  const damaged = '损坏' + standardName.slice(2)
  await seedFolder(page, {
    [standardName]: b, [manualName]: b, [damaged]: Buffer.from([0, 0xff, 0x80]),
    '另一份.NEWworld': a, '原稿.txt': Buffer.from('untouched'),
  })
  const before = await folderFiles(page)
  await chooseFolder(page)
  await expect(page.getByRole('button', { name: '更换文件夹' })).toBeEnabled()
  await page.waitForTimeout(1600) // Cover the old 1200 ms background timer as well as immediate writes.
  await expectUntouched(page, before)
  await expect(row(page, standardName).first()).toContainText('与本机记录不同')
  await expect(row(page, manualName)).toContainText('相同副本')
  await expect(row(page, '另一份.NEWworld')).toContainText('与本机记录一致')
  await expect(row(page, damaged)).toContainText('无法读取')
  await expect(row(page, damaged).getByRole('button')).toHaveCount(0)
  expect(await bookCount(page)).toBe(1)
  await preview(page, manualName)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('VERSION_B')
  await expect(dialog.locator('select[name=mode]')).toHaveValue('copy')
  await expect(dialog.locator('option[value=preserve]')).toHaveCount(0)
  await confirm(page)
  await expect(editor(page)).toHaveText('VERSION_B')
  expect(await bookCount(page)).toBe(2)
  await expectUntouched(page, before)
})

for (const reversed of [false, true]) {
  test('空库不自动接管同一作品的不同修订，手动预览后选 B，标准文件为 ' + (reversed ? 'B' : 'A'), async ({ page }) => {
    await page.goto('/#/settings/storage')
    const files = reversed ? { [manualName]: a, [standardName]: b } : { [standardName]: a, [manualName]: b }
    const nameB = reversed ? standardName : manualName
    await seedFolder(page, files)
    const before = await folderFiles(page)
    await chooseFolder(page)
    await expect(page.locator('.web-folder-file')).toHaveCount(2)
    await expect(row(page, standardName)).toContainText('同一作品有不同记录')
    await expect(row(page, manualName)).toContainText('同一作品有不同记录')
    await expect(row(page, nameB)).toContainText('修订 2')
    await expect(row(page, reversed ? manualName : standardName)).toContainText('修订 1')
    expect(await bookCount(page)).toBe(0)
    await expectUntouched(page, before)
    await preview(page, nameB)
    await expect(page.getByRole('dialog')).toContainText('VERSION_B')
    expect(await bookCount(page)).toBe(0)
    await confirm(page)
    await expect(editor(page)).toHaveText('VERSION_B')
    expect(await bookCount(page)).toBe(1)
    await expectUntouched(page, before)
  })
}

test('旧版已保存目录启动、延迟写入、重新授权和取消授权都不能覆盖外部修订 @firefox', async ({ page }) => {
  await importOld(page)
  await seedFolder(page, { [standardName]: b, [manualName]: b }, true)
  const before = await folderFiles(page)
  await page.reload()
  await expect(editor(page)).toHaveText('VERSION_A')
  await page.waitForTimeout(1600)
  await expectUntouched(page, before)
  const notice = page.locator('.corner-tip[data-tip="folder-paused"]')
  await expect(notice).toContainText('自动写入已暂停')
  await notice.getByRole('button', { name: '知道了' }).click()
  await write(page, 'LOCAL_ONLY')
  await page.waitForTimeout(1600)
  await expectUntouched(page, before)
  await page.evaluate(() => sessionStorage.setItem('folderPermission', 'prompt'))
  await page.reload()
  await page.goto('/#/settings/storage')
  await page.evaluate(() => { window.permissionAnswer = 'denied' })
  await page.getByRole('button', { name: '重新授权' }).click()
  await expect(page.locator('.web-storage-folder')).toContainText('没有获得')
  await expectUntouched(page, before)
  await page.evaluate(() => { window.permissionAnswer = 'granted' })
  await page.getByRole('button', { name: '重新授权' }).click()
  await expect(row(page, standardName)).toContainText('与本机记录不同')
  await expectUntouched(page, before)
  await page.getByRole('button', { name: '解除关联' }).click()
  await expect(page.locator('.web-folder-file')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.web-storage-folder')).toContainText('还没有选择文件夹')
  await expectUntouched(page, before)
})

test('检查后或导入确认前，另一窗口调换了相同大小的文件，暂停导入并要求复查', async ({ page, context }) => {
  await page.goto('/#/settings/storage')
  await seedFolder(page, { [standardName]: a })
  await chooseFolder(page)
  await expect(row(page, standardName)).toContainText('修订 1')
  const other = await context.newPage()
  await other.goto('/')
  const changed = Buffer.from(a)
  changed[changed.indexOf('VERSION_A')] ^= 1
  await seedFolder(other, { [standardName]: changed })
  await preview(page, standardName)
  await expect(page.locator('.web-storage-folder .field-error')).toContainText('文件已变化')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await bookCount(page)).toBe(0)
  await seedFolder(other, { [standardName]: b })
  await inspect(page)
  await expect(row(page, standardName)).toContainText('修订 2')
  await expect(row(page, standardName)).toContainText('自上次检查后有变化')
  await preview(page, standardName)
  await expect(page.getByRole('dialog')).toContainText('VERSION_B')
  await seedFolder(other, { [standardName]: a })
  const before = await folderFiles(page)
  await confirm(page)
  await expect(page.getByRole('dialog')).toContainText('文件已变化')
  expect(await bookCount(page)).toBe(0)
  await expectUntouched(page, before)
})

test('用户在读取期间解除关联，延迟返回的文件不能重新挂回界面', async ({ page }) => {
  await page.goto('/#/settings/storage')
  await seedFolder(page, { [standardName]: b })
  const before = await folderFiles(page)
  await page.evaluate(() => {
    const proto = FileSystemFileHandle.prototype
    const original = proto.getFile
    proto.getFile = async function () {
      proto.getFile = original
      await new Promise(resolve => { window.resumeFile = resolve })
      return original.call(this)
    }
  })
  await chooseFolder(page)
  await page.waitForFunction(() => !!window.resumeFile)
  await page.getByRole('button', { name: '解除关联' }).click()
  await expect(page.locator('.web-storage-folder')).toContainText('还没有选择文件夹')
  await page.evaluate(() => window.resumeFile())
  await page.waitForTimeout(1600)
  await expect(page.locator('.web-folder-file')).toHaveCount(0)
  await expect(page.locator('.web-storage-folder')).toContainText('还没有选择文件夹')
  await expect(page.getByRole('button', { name: '选择文件夹' })).toBeEnabled()
  await expectUntouched(page, before)
  expect(await bookCount(page)).toBe(0)
})

test('确认前另一标签解除目录关联，旧窗口不能导入或改写', async ({ page, context }) => {
  await page.goto('/#/settings/storage')
  await seedFolder(page, { [manualName]: b })
  const before = await folderFiles(page)
  await chooseFolder(page)
  await preview(page, manualName)
  await expect(page.getByRole('dialog')).toContainText('VERSION_B')
  const other = await context.newPage()
  await other.goto('/#/settings/storage')
  await other.getByRole('button', { name: '解除关联' }).click()
  await expect(other.locator('.web-storage-folder')).toContainText('还没有选择文件夹')
  await confirm(page)
  await expect(page.getByRole('dialog')).toContainText('文件夹关联已变化')
  expect(await bookCount(page)).toBe(0)
  await expectUntouched(page, before)
  await expectUntouched(other, before)
})

for (const [label, change] of [
  ['批注', async (page, marker) => {
    await editorAction(page, '阅读模式')
    await selectReading(page, 0, 6)
    await createAnnotation(page, marker)
  }],
  ['故事卡片', async (page, marker) => {
    const story = await openStoryWindow(page)
    await newCard(story, marker)
    await expect.poll(async () => JSON.stringify(await boardState(story))).toContain(marker)
    await story.close()
  }],
  ['伏笔', async (page, marker) => {
    const work = new URL(page.url()).hash.split('/').slice(0, 3).join('/')
    await page.goto('/' + work + '/foreshadowing')
    await page.getByRole('button', { name: '新增伏笔', exact: true }).click()
    const form = page.locator('.foreshadowing-form')
    await form.getByLabel('标题', { exact: true }).fill(marker)
    await form.getByRole('button', { name: '完成', exact: true }).click()
    await expect(form).toBeHidden()
  }],
]) {
  test('只添加' + label + '也能在只读核对中发现本机变化，另存时保留该记录', async ({ page }) => {
    await importOld(page)
    const path = page.url()
    await seedFolder(page, { [standardName]: a })
    const before = await folderFiles(page)
    await page.goto('/#/settings/storage')
    await chooseFolder(page)
    await expect(row(page, standardName)).toContainText('与本机记录一致')
    await page.goto(path)
    await expect(editor(page)).toHaveText('VERSION_A')
    const marker = '独立修改' + label
    await change(page, marker)
    await page.goto('/#/settings/storage')
    await inspect(page)
    await expect(row(page, standardName)).toContainText('与本机记录不同')
    await expect(row(page, standardName)).toContainText('修订 1')
    await expectUntouched(page, before)
    expect((await exportedProject(page)).includes(marker)).toBe(true)
    expect(await page.evaluate(() => localStorage.getItem('new-world:last-library-backup'))).toBeNull()
    await expectUntouched(page, before)
  })
}

test('同一作品修订号相同、字数相同，分叉正文仍分别预览并保留原件', async ({ page }) => {
  await importOld(page)
  await write(page, 'VERSION_C')
  const c = await exportedProject(page)
  await seedFolder(page, { [manualName]: b, [standardName]: c })
  const before = await folderFiles(page)
  await page.goto('/#/settings/storage')
  await chooseFolder(page)
  for (const name of [manualName, standardName]) {
    await expect(row(page, name)).toContainText('修订 2')
    await expect(row(page, name)).toContainText('同一作品有不同记录')
  }
  await expect(row(page, manualName)).toContainText('与本机记录不同')
  await expect(row(page, standardName)).toContainText('与本机记录一致')
  await preview(page, manualName)
  await expect(page.getByRole('dialog')).toContainText('VERSION_B')
  await page.getByRole('dialog').locator('[name=mode]').selectOption('skip')
  await confirm(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await bookCount(page)).toBe(1)
  await expectUntouched(page, before)
})

test.describe('English project import', () => {
  test.use({ locale: 'en-US', viewport: { width: 375, height: 667 } })
  test('One chapter and one draft fit the phone preview, with no plural mismatch', async ({ page }) => {
    await page.goto('/#/settings/storage')
    await seedFolder(page, { [manualName]: b })
    const before = await folderFiles(page)
    await page.getByRole('button', { name: 'Choose folder' }).click()
    await page.getByRole('button', { name: /Preview import/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Chapters 1 · Drafts 1 · Source files 0')
    await expect(dialog).toContainText('VERSION_B')
    await expect(dialog.getByRole('button', { name: 'Confirm import' })).toBeInViewport({ ratio: 1 })
    expect(await dialog.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    expect(await bookCount(page)).toBe(0)
    await expectUntouched(page, before)
  })
})

test('不同编辑版本可沿用同一章节 ID，切换工程预览不会串稿', async ({ page }) => {
  await importOld(page)
  await page.goto('/#/writing')
  // The historical schema keys chapters by both edition ID and chapter ID.
  // Use a valid imported work whose editions share chapter IDs.
  await page.evaluate(async () => {
    const result = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await result(indexedDB.open('new-world-library'))
    try {
      const read = db.transaction(['editions', 'chapters'])
      const [[edition], [chapter]] = await Promise.all(['editions', 'chapters'].map(name => result(read.objectStore(name).getAll())))
      const id = crypto.randomUUID()
      const copy = { ...edition, id, source: 'copy', copiedFrom: edition.id, name: '第二版' }
      const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'OTHER_EDITION' }] }] }
      const tx = db.transaction(['editions', 'chapters'], 'readwrite')
      tx.objectStore('editions').add(copy)
      tx.objectStore('chapters').add({ ...chapter, editionId: id, revision: 17, content })
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
    } finally { db.close() }
  })
  const project = await exportedProject(page)
  await page.goto('/#/settings/storage')
  await seedFolder(page, { [standardName]: project })
  const before = await folderFiles(page)
  await chooseFolder(page)
  await preview(page, standardName)
  const box = page.locator('.web-folder-preview')
  const select = box.locator('select')
  await expect(select.locator('option')).toHaveCount(2)
  const options = await select.locator('option').allTextContents()
  expect(options).toHaveLength(2)
  for (const [index, item] of options.entries()) {
    const copy = item.includes('第二版')
    await select.selectOption({ index })
    expect(item.endsWith(copy ? '修订 17' : '修订 1')).toBe(true)
    await expect(box.locator('.web-folder-excerpt')).toHaveText(copy ? 'OTHER_EDITION' : 'VERSION_A')
  }
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  await expectUntouched(page, before)
})

test('书架导出校验已选目标，拒绝未知内容，取消和确认时外部改动均保留原字节', async ({ page }) => {
  await importOld(page)
  await page.goto('/#/writing')
  const other = '手稿.newworld'
  const unrelated = '其他工程.newworld'
  const example = await readFile(new URL('../docs/examples/雾港.newworld', import.meta.url))
  await seedFolder(page, { [standardName]: b, [other]: Buffer.from([0, 0x80, 0xff]), [unrelated]: example })
  const before = await folderFiles(page)
  await page.evaluate(name => {
    window.destination = name
    window.showSaveFilePicker = async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked')
      return folder.getFileHandle(window.destination)
    }
  }, other)
  async function openExport() {
    await page.locator('.book-menu-toggle').first().click()
    await page.getByRole('menuitem', { name: '导出 New_World 工程（.newworld）' }).click()
    await save.click()
  }
  const form = page.getByRole('dialog', { name: '导出 New_World 工程（.newworld）' })
  const save = form.getByRole('button', { name: '保存工程' })
  const prompt = page.getByRole('dialog', { name: '覆盖已有工程？' })
  await openExport()
  await expect(form.getByRole('alert')).toContainText('请另选新文件名')
  await expectUntouched(page, before)

  await page.evaluate(name => { window.destination = name }, unrelated)
  await save.click()
  await expect(form.getByRole('alert')).toContainText('其他作品')
  await expectUntouched(page, before)

  await page.evaluate(name => { window.destination = name }, standardName)
  await save.click()
  await expect(prompt).toContainText('VERSION_B')
  await expect(prompt.getByRole('button', { name: '取消' })).toBeFocused()
  await prompt.getByRole('button', { name: '取消' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expectUntouched(page, before)

  await openExport()
  await expect(prompt).toContainText('VERSION_B')
  await seedFolder(page, { [standardName]: a })
  const changed = await folderFiles(page)
  await prompt.getByRole('button', { name: '确认覆盖' }).click()
  await expect(form.getByRole('alert')).toContainText('目标文件已变化')
  await expectUntouched(page, changed)

  await seedFolder(page, { [standardName]: b })
  // Simulate a same-size, same-timestamp external edit observed only after
  // staging the new ZIP. Closing a stale writer would replace the old file.
  await page.evaluate(() => {
    const getFile = FileSystemFileHandle.prototype.getFile
    FileSystemFileHandle.prototype.getFile = async function () {
      const file = await getFile.call(this)
      if (!window.simulateEdit || !window.folderMutations.includes('createWritable')) return file
      const bytes = new Uint8Array(await file.arrayBuffer())
      bytes[0] ^= 1
      return new File([bytes], file.name, { type: file.type, lastModified: file.lastModified })
    }
    window.simulateEdit = true
  })
  await save.click()
  await expect(prompt).toContainText('VERSION_B')
  await prompt.getByRole('button', { name: '确认覆盖' }).click()
  await expect(form.getByRole('alert')).toContainText('目标文件已变化')
  await page.evaluate(() => { window.simulateEdit = false })
  expect(await folderFiles(page)).toEqual(before)
  expect(await page.evaluate(() => window.folderMutations)).toEqual(['createWritable'])

  await save.click()
  await expect(prompt).toContainText('VERSION_B')
  await prompt.getByRole('button', { name: '确认覆盖' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const after = await folderFiles(page)
  expect(after[other]).toBe(before[other])
  expect(after[unrelated]).toBe(before[unrelated])
  expect(Buffer.from(after[standardName], 'base64').includes('VERSION_A')).toBe(true)
  expect(Buffer.from(after[standardName], 'base64').includes('VERSION_B')).toBe(false)
  expect(await page.evaluate(() => window.folderMutations)).toEqual(['createWritable', 'createWritable'])
})
