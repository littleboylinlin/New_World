import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect, test } from '@playwright/test'
import { desktopBookChatFlow } from '../desktop/book-chat-flow.mjs'
import { seedLocalApi, verifyLocalApi } from './local-api.mjs'
import { freePort, settings, tauriBinary } from './native.mjs'
import { printProbe } from './print-probe.js'
import { verifyPdf } from './pdf.mjs'
import { archivePath, expectedLibrary, exportElectron, importedLibrary, markerPath, seedElectron } from './migration.mjs'

test.skip(process.platform !== 'win32', 'This suite connects to a real WebView2 instance via CDP.')

async function start(profile) {
  const port = await freePort()
  const endpoint = `http://127.0.0.1:${port}`
  const child = spawn(tauriBinary, [], {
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
    const browser = await chromium.connectOverCDP(endpoint)
    const context = browser.contexts()[0]
    // The hidden provider host uses the same origin as the main window.
    async function mainPage() {
      let main
      await expect.poll(async () => {
        for (const page of context.pages()) {
          if (await page.evaluate(() => window.__NEW_WORLD_TAURI__?.label === 'main' && !!window.newWorldDesktop).catch(() => false)) {
            main = page
            return true
          }
        }
        return false
      }, { timeout: 20_000 }).toBe(true)
      return main
    }
    return {
      firstWindow: mainPage,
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

test('书稿对话走原生网络且重开保留，共用原有桌面 Playwright 流程', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'new-world-webview2-'))
  try {
    await settings(profile)
    await desktopBookChatFlow(() => start(profile), (app) => app.close(), 'Tauri 对话保留验证')
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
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
    await expect(page.locator('#main')).toContainText('最近项目')
    await verifyLocalApi(page.evaluate.bind(page), (selector) => page.locator(selector).click(), root, port)
  } finally {
    try { await app?.close() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
  }
})
