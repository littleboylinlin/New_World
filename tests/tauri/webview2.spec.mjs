import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { access, copyFile, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, expect, test } from '@playwright/test'
import { desktopBookChatFlow } from '../desktop/book-chat-flow.mjs'
import { desktopStoryAiFlow } from '../desktop/story-ai-flow.mjs'
import { openWebPane, partitionFiles, startSite, webAttachment } from '../desktop/web-helpers.mjs'
import { editWorkInformation, editorAction, openSidePanel, openVersion, workAction } from '../editor-helpers.mjs'
import { fakeAiService } from '../helpers/fake-ai.mjs'
import { startWork } from '../navigation-helpers.mjs'
import { measureTyping, writingMotionFlow } from '../writing-motion-helpers.mjs'
import { backupRoundTrip } from './backup-flow.mjs'
import { seedLocalApi, verifyLocalApi } from './local-api.mjs'
import { freePort, settings, tauriBinary } from './native.mjs'
import { printProbe } from './print-probe.js'
import { verifyCoverPdf, verifyPdf } from './pdf.mjs'
import { archivePath, expectedLibrary, exportElectron, importedLibrary, markerPath, seedElectron } from './migration.mjs'

test.skip(process.platform !== 'win32', 'This suite connects to a real WebView2 instance via CDP.')

const execute = promisify(execFile)
const chooseMenuItem = (pid, label) => execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
  fileURLToPath(new URL('./windows-menu.ps1', import.meta.url)), '-AppProcessId', String(pid), '-Item', label], { timeout: 15_000 })
const chooseFile = (pid, title, path) => execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
  fileURLToPath(new URL('./windows-file-picker.ps1', import.meta.url)), '-AppProcessId', String(pid),
  ...(title ? ['-Title', title] : []), '-File', path], { timeout: 35_000 })

async function start(profile, args = []) {
  const port = await freePort()
  const endpoint = `http://127.0.0.1:${port}`
  const child = spawn(tauriBinary, args, {
    env: {
      ...process.env,
      NEW_WORLD_TAURI_TEST_APP_DATA: profile,
      NEW_WORLD_DISABLE_INTRO: '1',
      NEW_WORLD_TAURI_PDF_SMOKE: '1',
      NEW_WORLD_TAURI_CDP_PORT: String(port),
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const exited = once(child, 'exit').catch(() => {})
  try {
    await Promise.race([
      exited.then(([code]) => { throw new Error(`Tauri exited with code ${code} before WebView2 opened CDP`) }),
      expect.poll(async () => {
        try { return (await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(1000) })).ok } catch { return false }
      }, { timeout: 30_000, message: 'The installed WebView2 should expose its loopback CDP endpoint' }).toBe(true),
    ])
    // Keep the installed app in charge of downloads and their native destination.
    const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true })
    const context = browser.contexts()[0]
    function reportStartupError(page) {
      page.on('console', (message) => {
        if (message.type() === 'error' && message.text().startsWith('New World library startup:')) {
          console.error(message.text())
        }
      })
    }
    for (const page of context.pages()) reportStartupError(page)
    context.on('page', reportStartupError)
    // The hidden provider host uses the same origin as the main window.
    async function mainPage(label = 'main') {
      let main
      await expect.poll(async () => {
        for (const page of context.pages()) {
          if (await page.evaluate((label) => window.__NEW_WORLD_TAURI__?.label === label && !!window.newWorldDesktop, label).catch(() => false)) {
            main = page
            return true
          }
        }
        return false
      }, { timeout: 20_000 }).toBe(true)
      return main
    }
    return {
      pid: child.pid,
      firstWindow: mainPage,
      waitForEvent: (event) => event === 'window' ? context.waitForEvent('page') : browser.waitForEvent(event),
      async close() {
        try {
          const page = await mainPage()
          await page.evaluate(() => window.newWorldDesktop.closeWindow()).catch(() => {})
          await expect.poll(() => child.exitCode !== null, { timeout: 15_000 }).toBe(true)
        } finally {
          if (child.exitCode === null) child.kill()
          await exited
          await browser.close().catch(() => {})
        }
      },
    }
  } catch (error) {
    child.kill()
    await exited
    throw error
  }
}

test('WebView2 保留桌面光标、输入法、打字机模式和长章节输入性能', async ({}, info) => {
  const profile = await mkdtemp(join(tmpdir(), 'new-world-webview2-writing-'))
  let app
  try {
    await settings(profile)
    app = await start(profile)
    const page = await app.firstWindow()
    await expect(page.locator('#main .home[data-empty] .recent-head h2')).toHaveText('开始写作')
    await expect(page.locator('.first-work .first-actions button').first()).toBeVisible()
    await writingMotionFlow(page)
    const result = await measureTyping(page)
    console.info('WebView2 typing performance:', JSON.stringify(result))
    await info.attach('typing-performance.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' })
    expect(result.fullCounts).toBe(0)
    expect(result.snapshots).toBe(0)
    expect(result.dispatch.median).toBeLessThan(16)
    expect(result.dispatch.p95).toBeLessThan(50)
  } finally {
    try { await app?.close() } finally { await rm(profile, { recursive: true, force: true, maxRetries: 5 }) }
  }
})

test('WebView2 设定窗口通过原生模型请求提取与检查并定位编辑器正文', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'new-world-webview2-story-ai-'))
  try {
    await settings(profile)
    await desktopStoryAiFlow(() => start(profile), (app) => app.close(), 'Tauri 设定协作')
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('书稿对话走原生网络且重开保留，共用原有桌面 Playwright 流程', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'new-world-webview2-'))
  try {
    await settings(profile)
    let launches = 0
    await desktopBookChatFlow(async () => {
      const app = await start(profile)
      try {
        const page = await app.firstWindow()
        const populated = launches++ > 0
        await expect(page.locator('.recent-head h2')).toHaveText(populated ? '最近项目' : '开始写作')
        await expect(page.locator(populated ? '.recent-list a' : '.first-actions button').first()).toBeVisible()
        return app
      } catch (error) {
        await app.close()
        throw error
      }
    }, (app) => app.close(), 'Tauri 对话保留验证')
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('Electron 和已安装的 WebView2 能互相恢复加密备份并保留原稿', async () => {
  test.setTimeout(180_000)
  const root = await mkdtemp(join(tmpdir(), 'new-world-backup-round-trip-'))
  try {
    await backupRoundTrip(root, start, chooseFile)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('WebView2 从 Electron 导出迁移，重启后只保留一份书库', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-migration-'))
  let app
  try {
    await settings(root)
    await seedElectron(root)
    app = await start(root)
    let page = await app.firstWindow()
    await expect(page.getByRole('alert')).toContainText('请先打开一次旧版完成导出')
    await expect(access(markerPath(root))).rejects.toMatchObject({ code: 'ENOENT' })
    const checksum = await exportElectron(root)
    const archive = await readFile(archivePath(root))
    await writeFile(archivePath(root), archive.subarray(0, archive.length - 10))
    await page.getByRole('alert').getByRole('button', { name: 'Retry / 重试', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('迁移文件不完整或校验失败')
    await expect(access(markerPath(root))).rejects.toMatchObject({ code: 'ENOENT' })
    await access(join(root, 'NewWorld', 'IndexedDB'))
    await writeFile(archivePath(root), archive)
    await page.getByRole('alert').getByRole('button', { name: 'Retry / 重试', exact: true }).click()
    await expect(page.locator('#main')).toContainText('最近项目')
    expect(await page.evaluate(importedLibrary)).toEqual(expectedLibrary)
    expect(JSON.parse(await readFile(markerPath(root), 'utf8'))).toMatchObject({ status: 'ready', importedSha256: checksum })
    await app.close()
    app = undefined
    await exportElectron(root)
    app = await start(root)
    page = await app.firstWindow()
    await expect(page.locator('#main')).toContainText('最近项目')
    expect(await page.evaluate(importedLibrary)).toEqual(expectedLibrary)
    await page.evaluate(printProbe)
    await verifyPdf(root)

    await page.locator('#writing-link').click()
    await page.getByRole('link', { name: '查看 旧库手稿', exact: true }).click()
    await page.getByRole('link', { name: '查看原文 旧库手稿', exact: true }).click()
    const destination = join(root, '另存的原稿.txt')
    await Promise.all([
      page.getByRole('button', { name: '下载原文件', exact: true }).click(),
      chooseFile(app.pid, undefined, destination),
    ])
    await expect.poll(() => readFile(destination, 'utf8').catch(() => null))
      .toBe('跨引擎的正文' + 'x'.repeat(300_000) + '尾')

    await access(archivePath(root))
    await access(join(root, 'NewWorld', 'IndexedDB'))
  } finally {
    try { await app?.close() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
})

test('WebView2 使用 Rust 本地 v1 服务和原有确认界面', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-api-'))
  let app
  try {
    await settings(root)
    const port = await freePort()
    await seedLocalApi(root, port)
    app = await start(root)
    const page = await app.firstWindow()
    await expect(page.locator('#main .home[data-empty] .recent-head h2')).toHaveText('开始写作')
    await expect(page.locator('.first-work .first-actions button').first()).toBeVisible()
    await verifyLocalApi(page.evaluate.bind(page), (selector) => page.locator(selector).click(), root, port)
  } finally {
    try { await app?.close() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
})

test('Windows 工程文件冷启动和系统热打开保留正文，原导出界面生成带封面的 PDF', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-project-'))
  const project = join(root, '中文 ✦ 雾港.newworld')
  let app
  try {
    await settings(root)
    await copyFile(resolve('docs/examples/雾港.newworld'), project)
    app = await start(root, [project])
    const page = await app.firstWindow()
    const preview = page.getByRole('dialog', { name: '导入工程预览' })
    await expect(preview).toContainText('3 个章节 · 2 个编辑版本')
    await preview.getByLabel('导入方式').selectOption('preserve')
    await preview.getByRole('button', { name: '确认导入' }).click()
    await expect(preview).toBeHidden()
    await editWorkInformation(page)
    const information = page.getByRole('dialog', { name: '编辑作品信息', exact: true })
    await information.getByLabel('作者', { exact: true }).fill('Desktop Author')
    await information.getByLabel('副标题', { exact: true }).fill('Desktop subtitle')
    await information.getByLabel('作品简介', { exact: true }).fill('Desktop introduction.\n\nSecond paragraph.')
    await information.getByRole('button', { name: '保存作品信息', exact: true }).click()
    await openVersion(page, '初稿')
    const editor = page.getByRole('textbox', { name: '章节正文', exact: true })
    await expect(editor).toContainText('灯塔亮了。')
    await editor.fill('Desktop project manuscript.')
    await editor.press('Control+s')
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await editorAction(page, '导出')
    const form = page.getByRole('dialog', { name: '导出编辑稿' })
    await form.getByRole('radio', { name: 'PDF', exact: true }).check()
    for (const label of ['作品标题及副标题', '作者', '作品简介']) {
      const option = form.getByRole('checkbox', { name: label, exact: true })
      await expect(option).not.toBeChecked()
      await option.check()
    }
    await form.getByRole('button', { name: '开始导出', exact: true }).click()
    await expect(form).toBeHidden()
    await verifyCoverPdf(root)

    await editor.fill('系统热打开时仍在编辑的正文。')
    await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$prog = (Get-Item 'Registry::HKEY_CLASSES_ROOT\\.newworld').GetValue(''); " +
      "$handler = (Get-Item ('Registry::HKEY_CLASSES_ROOT\\' + $prog + '\\shell\\open\\command')).GetValue(''); " +
      "if (!$handler -or !$handler.Contains($env:NEW_WORLD_TAURI_BINARY)) { throw 'The installer did not register the project handler' }; " +
      'Start-Process -FilePath $env:NEW_WORLD_PROJECT_FILE'], {
      env: { ...process.env, NEW_WORLD_TAURI_BINARY: tauriBinary, NEW_WORLD_PROJECT_FILE: project, NEW_WORLD_TAURI_TEST_APP_DATA: root },
      timeout: 20_000,
    })
    await expect(preview).toContainText('ID 冲突')
    await expect(editor).toHaveText('系统热打开时仍在编辑的正文。')
    await preview.getByRole('button', { name: '取消', exact: true }).click()
    await editor.press('Control+s')
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.reload()
    await expect(editor).toHaveText('系统热打开时仍在编辑的正文。')
  } finally {
    try { await app?.close() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
})

test('Windows 同一账户迁移模型和备份凭据并保留旧密文', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-keychain-'))
  const fake = await fakeAiService()
  let app
  try {
    await settings(root)
    await seedElectron(root, fake.url + '/cors/v1')
    const providerFile = join(root, 'NewWorld', 'NewWorld-ai-providers.json')
    const backupFile = join(root, 'NewWorld-backup.json')
    const [providerBefore, backupBefore] = await Promise.all([readFile(providerFile, 'utf8'), readFile(backupFile, 'utf8')])
    const id = JSON.parse(providerBefore).profiles[0].id
    const transfer = join(root, 'NewWorld', 'NewWorld-migration', 'windows-credentials.json')
    await exportElectron(root)
    const envelope = await readFile(transfer, 'utf8')
    expect(JSON.parse(envelope)).toMatchObject({ version: 1, encrypted: expect.any(String) })
    expect(envelope).not.toMatch(/migration-fixture-/)
    for (let launch = 0; launch < 2; launch += 1) {
      app = await start(root)
      const page = await app.firstWindow()
      await expect(page.locator('#main')).toContainText('最近项目')
      expect(await page.evaluate(() => window.newWorldDesktop.getBackupPassword())).toBe('migration-fixture-backup-password')
      expect(await page.evaluate((id) => window.newWorldDesktop.aiProvider.call('testConnection', { profileId: id }), id))
        .toMatchObject({ ok: true, httpStatus: 200 })
      expect(fake.requests.at(-1)?.headers.authorization).toBe('Bearer migration-fixture-model-key')
      await app.close()
      app = undefined
      if (launch === 0) await unlink(transfer)
    }
    expect(await readFile(providerFile, 'utf8')).toBe(providerBefore)
    expect(await readFile(backupFile, 'utf8')).toBe(backupBefore)
  } finally {
    try { await app?.close() } finally {
      await fake.close()
      await rm(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }
})

test('Windows 速记启动参数打开现有应用的原生小窗', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-quick-note-'))
  let app
  try {
    await settings(root)
    app = await start(root)
    const page = await app.firstWindow()
    await expect(page.locator('#main .home[data-empty] .recent-head h2')).toHaveText('开始写作')
    await expect(page.locator('.first-work .first-actions button').first()).toBeVisible()
    const launch = spawn(tauriBinary, ['--quick-note'], {
      env: { ...process.env, NEW_WORLD_TAURI_TEST_APP_DATA: root },
      stdio: ['ignore', 'inherit', 'inherit'],
    })
    const exited = once(launch, 'exit')
    const capture = await app.firstWindow('capture')
    await expect(capture.locator('.capture-panel textarea')).toBeVisible()
    expect((await exited)[0]).toBe(0)
  } finally {
    try { await app?.close() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
})

test('Windows 继承旧版启动项并遵守系统禁用状态', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-login-'))
  const suffix = createHash('sha256').update(root).digest('hex').slice(0, 16)
  const name = `NewWorldBackground-${suffix}`
  const backup = `ElectronBackgroundCommand-${suffix}`
  const registry = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion'
  const run = registry + '\\Run'
  const approvals = registry + '\\Explorer\\StartupApproved\\Run'
  const legacy = 'HKCU\\Software\\littleboylinlin\\NewWorld'
  const reg = (...args) => execute('reg.exe', args, { windowsHide: true, timeout: 5000 })
  const older = `"${join(root, 'New World.exe')}" --background-login`
  let app
  try {
    await settings(root)
    await seedElectron(root)
    await exportElectron(root)
    await reg('add', run, '/v', name, '/t', 'REG_SZ', '/d', older, '/f')
    await reg('add', approvals, '/v', name, '/t', 'REG_BINARY', '/d', '030000000000000000000000', '/f')
    app = await start(root)
    const page = await app.firstWindow()
    await expect.poll(() => readFile(markerPath(root), 'utf8').then(JSON.parse).then(({ status }) => status).catch(() => null), {
      timeout: 20_000, message: 'The first launch should finish importing the legacy library before adopting its login setting',
    }).toBe('ready')
    await expect(page.locator('#main')).toContainText('最近项目')
    expect(await page.evaluate(() => window.newWorldDesktop.getLoginItem())).toBe('off')
    await expect.poll(async () => (await reg('query', run, '/v', name)).stdout).toContain(`"${tauriBinary}" --background-login`)
    expect((await reg('query', legacy, '/v', backup)).stdout).toContain(older)
    expect(await page.evaluate(() => window.newWorldDesktop.setLoginItem(true))).toBe('on')
    expect(await page.evaluate(() => window.newWorldDesktop.setLoginItem(false))).toBe('off')
    await expect(reg('query', run, '/v', name)).rejects.toMatchObject({ code: 1 })
  } finally {
    try { await app?.close() } finally {
      await Promise.all([reg('delete', run, '/v', name, '/f'), reg('delete', approvals, '/v', name, '/f'), reg('delete', legacy, '/v', backup, '/f')].map((job) => job.catch(() => {})))
      await rm(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }
})

test('WebView2 保留旧词典、正文拼写检查和原生更正菜单', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-spelling-'))
  const profile = join(root, 'NewWorld')
  const dictionaries = join(profile, 'Dictionaries')
  const personal = join(profile, 'Custom Dictionary.txt')
  const oldWord = 'qzNewWorld\n'
  let app
  try {
    await settings(root)
    await mkdir(dictionaries, { recursive: true })
    await copyFile('desktop/dictionaries/en-US-10-2.bdic', join(dictionaries, 'en-AU-10-2.bdic'))
    await writeFile(personal, `${oldWord}checksum_v1 = ${createHash('md5').update(oldWord).digest('hex')}`)
    app = await start(root)
    const page = await app.firstWindow()
    await expect(page.locator('#main .home[data-empty] .recent-head h2')).toHaveText('开始写作')
    await expect(page.locator('.first-work .first-actions button').first()).toBeVisible()
    await page.getByRole('link', { name: '设置', exact: true }).click()
    await page.locator('.settings-nav-item[data-category="appearance"]').click()
    const list = page.getByRole('list', { name: '拼写词典' })
    await expect(list.getByRole('listitem')).toHaveCount(3)
    await expect(list).toContainText('en-AU')
    await list.getByRole('listitem').filter({ hasText: 'en-AU' }).getByRole('button').click()
    await expect(list.getByRole('listitem')).toHaveCount(2)
    await expect(access(join(dictionaries, 'en-AU-10-2.bdic'))).rejects.toMatchObject({ code: 'ENOENT' })

    const source = join(root, 'en-AU-10-2.bdic')
    await copyFile('desktop/dictionaries/en-US-10-2.bdic', source)
    await Promise.all([
      page.getByRole('button', { name: '导入词典文件…' }).click(),
      chooseFile(app.pid, '导入拼写词典', source),
    ])
    const state = page.locator('.dictionary-box .settings-state')
    await expect(state).toContainText('已添加')
    await expect(list.getByRole('listitem')).toHaveCount(3)
    expect(await readFile(join(dictionaries, 'en-AU-10-2.bdic'))).toEqual(await readFile(source))
    await page.getByRole('textbox', { name: '或从链接下载' }).fill('https://example.invalid/french.bdic')
    await page.getByRole('button', { name: '下载', exact: true }).click()
    await expect(state).toContainText('文件名不对')
    await list.getByRole('listitem').filter({ hasText: 'en-AU' }).getByRole('button').click()
    await expect(list.getByRole('listitem')).toHaveCount(2)

    await page.locator('#writing-link').click()
    await page.locator('[data-filter="original"]').click()
    await startWork(page)
    await page.getByRole('textbox', { name: '作品名' }).fill('拼写检查')
    await page.getByRole('button', { name: '创建小说' }).click()
    const manuscript = page.getByRole('textbox', { name: '章节正文' })
    await expect(manuscript).toBeVisible()
    await page.getByRole('button', { name: '外观', exact: true }).click()
    const spelling = page.getByRole('group', { name: '外观' }).getByRole('checkbox', { name: '拼写检查' })
    await spelling.check()
    await page.keyboard.press('Escape')
    await manuscript.click()
    await page.keyboard.insertText('teh adventuring colour qzNewWorld 中文')
    const marked = manuscript.locator('.misspelled-word')
    await expect(marked).toHaveText(['teh'])
    await marked.click({ button: 'right' })
    await chooseMenuItem(app.pid, 'the')
    await expect(manuscript).toHaveText('the adventuring colour qzNewWorld 中文')
    await expect(marked).toHaveCount(0)

    await page.evaluate(() => window.newWorldDesktop.learnSpellingWord('zqplk'))
    await app.close()
    app = await start(root)
    const restarted = await app.firstWindow()
    expect(await restarted.evaluate(() => window.newWorldDesktop.checkSpellingWords(['qzNewWorld', 'zqplk', 'teh'])))
      .toEqual(['teh'])
    expect(await readFile(personal, 'utf8')).toContain(`${oldWord}zqplk\n`)
  } finally {
    try { await app?.close() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
})

test('WebView2 从选区原生菜单保存灵感', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-selection-'))
  let app
  try {
    await settings(root)
    app = await start(root)
    const page = await app.firstWindow()
    await expect(page.locator('#main .home[data-empty] .recent-head h2')).toHaveText('开始写作')
    await expect(page.locator('.first-work .first-actions button').first()).toBeVisible()
    await page.locator('#writing-link').click()
    await page.locator('[data-filter="original"]').click()
    await startWork(page)
    await page.getByRole('textbox', { name: '作品名' }).fill('选区灵感')
    await page.getByRole('button', { name: '创建小说' }).click()
    const manuscript = page.getByRole('textbox', { name: '章节正文' })
    await manuscript.fill('从正文保存的灵感')
    await manuscript.press('Control+a')
    expect(await page.evaluate(() => window.getSelection().toString())).toBe('从正文保存的灵感')
    const selectedText = await page.evaluate(() => {
      const rect = window.getSelection().getRangeAt(0).getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })
    await page.mouse.click(selectedText.x, selectedText.y, { button: 'right' })
    await chooseMenuItem(app.pid, '存为灵感')
    await expect(page.locator('.undo-toast')).toContainText('已存为灵感')
    await page.evaluate(() => { location.hash = '#/notes/ideas' })
    await expect(page.locator('#main')).toContainText('从正文保存的灵感')
  } finally {
    try { await app?.close() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
})

test('WebView2 网页块在原有分屏内无痕浏览和截屏', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-web-pane-'))
  let app
  let site
  try {
    await settings(root)
    site = await startSite({ secure: true })
    app = await start(root)
    const page = await app.firstWindow()
    await expect(page.locator('#main .home[data-empty] .recent-head h2')).toHaveText('开始写作')
    await expect(page.locator('.first-work .first-actions button').first()).toBeVisible()
    await page.evaluate(() => { location.hash = '#/writing' })
    await expect(page.locator('.shelf-content')).toBeVisible()
    await startWork(page)
    await page.getByRole('textbox', { name: '作品名', exact: true }).fill('WebView2 网页参考')
    await page.getByRole('button', { name: '创建小说', exact: true }).click()
    await expect(page.getByRole('textbox', { name: '章节正文', exact: true })).toBeVisible()

    async function usePane(pane) {
      const id = await pane.evaluate((node) => node.closest('.split-pane')?.dataset.pane)
      expect(id).toBeTruthy()
      return (action, ...args) => page.evaluate(({ id, action, args }) => window.newWorldDesktop.web(action, id, ...args), { id, action, args })
    }

    let pane = await openWebPane(page, `${site.url}/set`)
    let web = await usePane(pane)
    const title = async () => (await web('state')).title
    await expect.poll(title, { timeout: 15_000 }).toBe('set')
    await web('navigate', `${site.url}/read`)
    const storage = async () => {
      try { return JSON.parse(await title()) } catch { return null }
    }
    await expect.poll(storage).toMatchObject({ cookie: expect.stringContaining('server=1'), local: 1, idb: 1 })
    await expect.poll(storage).toMatchObject({ cookie: expect.stringContaining('script=1') })
    await pane.getByRole('button', { name: '关闭网页' }).click()

    pane = await openWebPane(page, `${site.url}/read`)
    web = await usePane(pane)
    await expect.poll(storage).toEqual({ cookie: '', local: 0, idb: 0 })
    expect(await web('navigate', 'file:///C:/Windows/win.ini')).toBe(false)
    expect(await web('navigate', 'javascript:document.title="ran"')).toBe(false)
    expect((await web('state')).url).toBe(`${site.url}/read`)
    await web('navigate', `${site.url}/page?title=网页正文`)
    await expect.poll(title).toBe('网页正文')
    expect(await web('pageText')).toMatchObject({ text: expect.stringContaining('海边的灯塔在雾里一圈一圈地转。'), title: '网页正文' })
    await expect.poll(async () => (await web('capture')).split(',')[0]).toBe('data:image/png;base64')
    await expect.poll(async () => (await web('state')).canGoBack).toBe(true)
    await web('back')
    await expect.poll(async () => web('state')).toMatchObject({ url: `${site.url}/read`, loading: false, canGoForward: true })
    await web('forward')
    await expect.poll(title).toBe('网页正文')
    await web('navigate', `${site.url}/permissions`)
    await expect.poll(storage, { timeout: 15_000 }).toMatchObject({
      notification: expect.stringMatching(/^denied(?:[:].+)?$/), geolocation: expect.stringMatching(/^denied:/),
      camera: expect.stringMatching(/^denied:/), microphone: expect.stringMatching(/^denied:/),
      clipboard: expect.stringMatching(/^denied:/), midi: expect.stringMatching(/^denied:/), usb: expect.stringMatching(/^denied:/),
    })
    await web('navigate', `${site.secureUrl}/page?title=private`)
    await expect(pane.getByRole('heading', { name: '无法安全连接到这个网站' })).toBeVisible()
    expect(await title()).not.toBe('private')

    await web('navigate', `${site.url}/page?title=刷新验证`)
    await expect.poll(title).toBe('刷新验证')
    await web('reload')
    await expect.poll(async () => (await web('state')).loading).toBe(false)
    expect(await title()).toBe('刷新验证')
    await web('stop')
    await expect.poll(async () => (await web('state')).loading).toBe(false)

    // Opening a modal dialog over a live web pane swaps it to an overlay snapshot and restores it on close.
    await page.getByRole('button', { name: '新建章节', exact: true }).click()
    await expect(pane.locator('.web-snapshot')).toBeVisible()
    await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
    await expect(pane.locator('.web-snapshot')).toBeHidden()

    const destination = join(root, '网页块的下载.txt')
    const [started] = await Promise.all([
      web('navigate', `${site.url}/attachment`),
      chooseFile(app.pid, undefined, destination),
    ])
    expect(started).toBe(true)
    await expect.poll(() => readFile(destination, 'utf8').catch(() => null)).toBe(webAttachment)
    await pane.getByRole('button', { name: '关闭网页' }).click()
    expect(await partitionFiles(join(root, 'NewWorld'))).toEqual([])
  } finally {
    try { await app?.close() } finally {
      await site?.close()
      await rm(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }
})

test('WebView2 支持中文输入组合、批注、伏笔、非 PDF 导出与重启持久化', async () => {
  test.setTimeout(150_000)
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-parity-'))
  let app
  try {
    await settings(root)
    app = await start(root)
    let page = await app.firstWindow()
    await expect(page.locator('#main .home[data-empty] .recent-head h2')).toHaveText('开始写作')
    await expect(page.locator('.first-work .first-actions button').first()).toBeVisible()
    await page.locator('#writing-link').click()
    await page.locator('[data-filter="original"]').click()
    await startWork(page)
    await page.getByRole('textbox', { name: '作品名', exact: true }).fill('WebView2 全功能验证')
    await page.getByRole('button', { name: '创建小说', exact: true }).click()

    const manuscript = page.getByRole('textbox', { name: '章节正文', exact: true })
    await expect(manuscript).toBeVisible()
    await manuscript.click()
    await manuscript.evaluate((el) => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      el.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'zhongwen' }))
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文组合。' }))
    })
    await page.keyboard.insertText('中文组合。第二段伏笔线索。')
    await manuscript.press('Control+s')
    await expect(page.locator('.save-status')).toHaveText('已保存')

    await editorAction(page, '阅读模式')
    await expect(page.locator('.annotation-manager summary')).toContainText('（0）')
    await page.locator('.novel-body').evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const node = walker.nextNode()
      const range = document.createRange()
      range.setStart(node, 0)
      range.setEnd(node, 4)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await page.getByRole('button', { name: '添加批注', exact: true }).click()
    const annotationDialog = page.getByRole('dialog', { name: '添加批注' })
    await annotationDialog.getByLabel('批注内容').fill('WebView2 原生批注')
    await annotationDialog.getByRole('button', { name: '保存批注' }).click()
    await expect(page.locator('.annotation-mark')).toHaveText('中文组合')
    await openSidePanel(page, '批注')
    await page.getByRole('button', { name: '全部改为行间批注', exact: true }).click()
    await expect(page.locator('.annotation-inline')).toContainText('WebView2 原生批注')
    await page.getByRole('button', { name: '全部改为文字标记', exact: true }).click()
    await expect(page.locator('.annotation-mark')).toHaveText('中文组合')

    await workAction(page, '伏笔箱')
    await page.getByRole('button', { name: '新增伏笔', exact: true }).click()
    const form = page.locator('.foreshadowing-form')
    await form.getByLabel('标题', { exact: true }).fill('旧钟伏笔')
    await form.getByRole('group', { name: '埋设位置', exact: true }).getByRole('button', { name: '添加埋设位置' }).click()
    await form.getByRole('group', { name: '埋设位置', exact: true }).getByLabel('段落、原文或位置说明').last().fill('第一章开头')
    await form.getByRole('button', { name: '完成', exact: true }).click()
    await expect(form).toBeHidden()
    await expect(page.locator('.foreshadowing-entry')).toContainText('旧钟伏笔')

    await app.close()
    app = await start(root)
    page = await app.firstWindow()
    await expect(page.locator('#main')).toContainText('最近项目')
    await page.locator('#writing-link').click()
    await page.getByRole('link', { name: '查看 WebView2 全功能验证', exact: true }).click()
    await editorAction(page, '阅读模式')
    await expect(page.locator('.annotation-mark')).toHaveText('中文组合')
    await workAction(page, '伏笔箱')
    await expect(page.locator('.foreshadowing-entry')).toContainText('旧钟伏笔')
    await page.getByRole('link', { name: /^返回(作品|章节)$/ }).click()
    await expect(page.locator('.more-toggle')).toBeVisible()

    await editorAction(page, '导出')
    const exporter = page.getByRole('dialog', { name: '导出编辑稿' })
    await exporter.getByRole('radio', { name: 'Markdown', exact: true }).check()
    const mdFile = join(root, '导出文稿.md')
    await Promise.all([
      exporter.getByRole('button', { name: '开始导出', exact: true }).click(),
      chooseFile(app.pid, undefined, mdFile),
    ])
    await expect(exporter).toBeHidden()
    await expect.poll(() => readFile(mdFile, 'utf8').catch(() => null)).toContain('中文组合。第二段伏笔线索。')

    await editorAction(page, '导出')
    await expect(exporter).toBeVisible()
    await exporter.getByRole('radio', { name: 'DOCX', exact: true }).check()
    const docxFile = join(root, '导出文稿.docx')
    await Promise.all([
      exporter.getByRole('button', { name: '开始导出', exact: true }).click(),
      chooseFile(app.pid, undefined, docxFile),
    ])
    await expect(exporter).toBeHidden()
    await expect.poll(async () => {
      const buf = await readFile(docxFile).catch(() => null)
      return buf ? buf.subarray(0, 2).toString('ascii') : null
    }).toBe('PK')
  } finally {
    try { await app?.close() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
})

test('WebView2 保留主题、离线语言切换、F11 全屏、后台关闭、快捷键与存储位置回滚', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-webview2-shell-'))
  let app
  try {
    await settings(root)
    app = await start(root)
    let page = await app.firstWindow()
    await expect(page.locator('#main .home[data-empty] .recent-head h2')).toHaveText('开始写作')
    await expect(page.locator('.first-work .first-actions button').first()).toBeVisible()

    // Theme + Capture shortcut + Window maximize & F11 fullscreen
    await page.evaluate(() => window.newWorldDesktop.setWindowTheme('dark'))
    expect(JSON.parse(await readFile(join(root, 'NewWorld-appearance.json'), 'utf8'))).toMatchObject({ theme: 'dark' })
    const shortcut = await page.evaluate(() => window.newWorldDesktop.setCaptureShortcut('Control+Alt+M'))
    expect(shortcut).toMatchObject({ ok: true, state: { shortcut: 'Control+Alt+M' } })
    expect(JSON.parse(await readFile(join(root, 'NewWorld-capture.json'), 'utf8'))).toMatchObject({ shortcut: 'Control+Alt+M' })

    expect(await page.evaluate(() => window.newWorldDesktop.isFullScreen())).toBe(false)
    await page.keyboard.press('F11')
    await expect.poll(() => page.evaluate(() => window.newWorldDesktop.isFullScreen())).toBe(true)
    await page.keyboard.press('F11')
    await expect.poll(() => page.evaluate(() => window.newWorldDesktop.isFullScreen())).toBe(false)

    // Secondary reading window
    await page.locator('#writing-link').click()
    await startWork(page)
    await page.getByRole('textbox', { name: '作品名', exact: true }).fill('窗口对照验证')
    await page.getByRole('button', { name: '创建小说', exact: true }).click()
    await expect(page.getByRole('textbox', { name: '章节正文', exact: true })).toBeVisible()
    const compareHash = await page.evaluate(() => new Promise((resolve, reject) => {
      const [, library, bookId, editionId] = location.hash.match(/^#\/(original|reference)\/([0-9a-f-]{36})\/([0-9a-f-]{36})/) ?? []
      const req = indexedDB.open('new-world-library')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction('chapters', 'readonly')
        const keys = tx.objectStore('chapters').getAllKeys()
        keys.onsuccess = () => {
          const match = keys.result.find(([l, b, e]) => l === library && b === bookId && e === editionId)
          db.close()
          resolve(match ? `#/compare/${match[0]}/${match[1]}/${match[2]}/${match[3]}` : '')
        }
        keys.onerror = () => { db.close(); reject(keys.error) }
      }
    }))
    expect(compareHash).toMatch(/^#\/compare\/original\//)
    const [readingWindow] = await Promise.all([
      app.waitForEvent('window'),
      page.evaluate((hash) => window.newWorldDesktop.openReadingWindow(hash), compareHash),
    ])
    await expect(readingWindow.locator('.reading-window-main')).toBeVisible()
    await expect(readingWindow.locator('.reading-window-main')).toContainText('窗口对照验证')
    await expect(readingWindow.locator('.reading-window-main')).toContainText('只读对照')
    await readingWindow.close().catch(() => {})

    // Language switch & offline reload persistence
    await page.evaluate(() => { location.hash = '#/settings/general' })
    const general = page.locator('.settings-page')
    await expect(general).toBeVisible()
    await general.getByRole('combobox', { name: '语言', exact: true }).selectOption('en')
    await Promise.all([
      page.waitForEvent('load'),
      general.getByRole('button', { name: '应用语言' }).click(),
    ])
    await expect(page.locator('html')).toHaveAttribute('lang', 'en', { timeout: 15_000 })
    await expect(page.locator('.settings-page')).toContainText('General', { timeout: 15_000 })
    await general.getByRole('combobox', { name: 'Language', exact: true }).selectOption('zh-CN')
    await Promise.all([
      page.waitForEvent('load'),
      general.getByRole('button', { name: 'Apply language' }).click(),
    ])
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN', { timeout: 15_000 })
    await expect(page.locator('.settings-page')).toContainText('常规', { timeout: 15_000 })

    // Close behavior: background hides without exiting, then restore quit
    expect(await page.evaluate(() => window.newWorldDesktop.setCloseBehavior('background'))).toBe('background')
    await page.evaluate(() => window.newWorldDesktop.closeWindow())
    await expect.poll(() => page.evaluate(() => window.newWorldDesktop.getCloseBehavior())).toBe('background')
    expect(await page.evaluate(() => window.newWorldDesktop.setCloseBehavior('quit'))).toBe('quit')

    await app.close()
    app = undefined

    // Storage location move failure rollback keeps original library intact
    const occupied = join(root, '非空冲突目录')
    await mkdir(occupied, { recursive: true })
    await writeFile(join(occupied, 'keep.txt'), 'keep')
    await writeFile(join(occupied, 'tauri-profile-11111111-1111-4111-8111-111111111111'), 'conflict')
    await writeFile(join(root, 'NewWorld-tauri-location.json'), JSON.stringify({
      current: { root: join(root, 'NewWorld'), snapshot: null },
      pending: { root: occupied, snapshot: '11111111-1111-4111-8111-111111111111' },
      problem: null,
    }))
    app = await start(root)
    page = await app.firstWindow()
    await expect(page.locator('#main')).toContainText('最近项目')
    expect(await page.evaluate(() => window.newWorldDesktop.getStorageLocation()))
      .toMatchObject({ path: join(root, 'NewWorld'), custom: false, problem: expect.any(String) })
    expect(await readFile(join(occupied, 'keep.txt'), 'utf8')).toBe('keep')
  } finally {
    try { await app?.close() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
})
