import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect, test } from '@playwright/test'
import { desktopBookChatFlow } from '../desktop/book-chat-flow.mjs'
import { freePort, settings, tauriBinary } from './native.mjs'

test.skip(process.platform !== 'win32', 'This suite connects to a real WebView2 instance via CDP.')

async function start(profile) {
  const port = await freePort()
  const endpoint = `http://127.0.0.1:${port}`
  const child = spawn(tauriBinary, [], {
    env: {
      ...process.env,
      NEW_WORLD_TAURI_TEST_APP_DATA: profile,
      NEW_WORLD_DISABLE_INTRO: '1',
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const exited = once(child, 'exit').catch(() => {})
  try {
    await expect.poll(async () => {
      try { return (await fetch(endpoint + '/json/version')).ok } catch { return false }
    }, { timeout: 20_000 }).toBe(true)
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
