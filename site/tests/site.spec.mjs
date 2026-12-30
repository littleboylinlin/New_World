import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import worker from '../worker.js'

const latest = JSON.parse(readFileSync(new URL('./fixtures/latest.json', import.meta.url), 'utf-8'))

const AGENTS = {
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
}

async function openAs(browser, userAgent, hints) {
  const context = await browser.newContext({ userAgent, locale: 'zh-CN' })
  await context.addInitScript((value) => {
    const data = value && {
      platform: value.platform,
      getHighEntropyValues: async () => ({ architecture: value.architecture ?? '' }),
    }
    Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => data, configurable: true })
  }, hints ?? null)
  const page = await context.newPage()
  await page.goto('/')
  return page
}

const downloads = (page) => page.locator('#downloads a[data-download]')

test.describe('download button', () => {
  test('Windows gets the x64 installer', async ({ browser }) => {
    const page = await openAs(browser, AGENTS.windows, { platform: 'Windows' })
    await expect(downloads(page)).toHaveCount(1)
    await expect(downloads(page)).toHaveAttribute('href', '/download/windows')
    await expect(downloads(page)).toHaveAttribute('data-sha256', latest.assets['windows-x64'].sha256)
  })

  test('Apple silicon gets the arm64 DMG', async ({ browser }) => {
    const page = await openAs(browser, AGENTS.macChrome, { platform: 'macOS', architecture: 'arm' })
    await expect(downloads(page)).toHaveCount(1)
    await expect(downloads(page)).toHaveAttribute('href', '/download/macos-arm64')
  })

  test('Intel Macs get the x64 DMG', async ({ browser }) => {
    const page = await openAs(browser, AGENTS.macChrome, { platform: 'macOS', architecture: 'x86' })
    await expect(downloads(page)).toHaveCount(1)
    await expect(downloads(page)).toHaveAttribute('href', '/download/macos-x64')
  })

  test('a Mac with an unknown chip sees both DMGs', async ({ browser }) => {
    const page = await openAs(browser, AGENTS.macSafari)
    await expect(downloads(page)).toHaveCount(2)
    await expect(downloads(page).nth(0)).toHaveAttribute('href', '/download/macos-arm64')
    await expect(downloads(page).nth(1)).toHaveAttribute('href', '/download/macos-x64')
    await expect(downloads(page).nth(0)).toContainText('Apple 芯片', { useInnerText: true })
    await expect(downloads(page).nth(1)).toContainText('Intel 芯片', { useInnerText: true })
  })

  test('each button names both sources in a small line under it', async ({ browser }) => {
    const page = await openAs(browser, AGENTS.macSafari)
    const sources = page.locator('#downloads .download-source')
    await expect(sources).toHaveCount(2)
    await expect(sources.nth(0)).toHaveText('从 国内镜像 · GitHub 下载', { useInnerText: true })
    await expect(sources.nth(0).getByRole('link', { name: '国内镜像' })).toHaveAttribute('href', '/download/macos-arm64?from=mirror')
    await expect(sources.nth(0).getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', '/download/macos-arm64?from=github')
    await expect(sources.nth(1).getByRole('link', { name: '国内镜像' })).toHaveAttribute('href', '/download/macos-x64?from=mirror')
  })

  test('a platform missing from the release keeps the release page button', async ({ browser }) => {
    const context = await browser.newContext({ userAgent: AGENTS.windows, locale: 'zh-CN' })
    await context.route('**/', async (route) => {
      const response = await route.fetch()
      const body = (await response.text()).replace(/"windows-x64":\{[^}]*\},?/, '')
      await route.fulfill({ response, body })
    })
    const page = await context.newPage()
    await page.goto('/')
    await expect(downloads(page)).toHaveCount(1)
    await expect(downloads(page)).toHaveAttribute('href', latest.releaseUrl)
  })

  test('other systems go to the release page', async ({ browser }) => {
    const page = await openAs(browser, AGENTS.linux, { platform: 'Linux' })
    await expect(downloads(page)).toHaveCount(1)
    await expect(downloads(page)).toHaveAttribute('href', latest.releaseUrl)
  })

  test('shows the version and release links', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('[data-version]')).toHaveText(`v${latest.version}`)
    await expect(page.locator('[data-other]')).toHaveAttribute('href', latest.releaseUrl)
    await expect(page.locator('[data-all]')).toHaveAttribute('href', 'https://github.com/littleboylinlin/New_World/releases')
    await expect(page.locator('[data-online]')).toHaveAttribute('href', '/app/')
    const published = await (await page.request.get('/latest.json')).json()
    expect(published).toEqual(latest)
  })
})

test.describe('language', () => {
  test('follows the browser and can be switched', async ({ browser }) => {
    const context = await browser.newContext({ locale: 'en-US' })
    const page = await context.newPage()
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('.lede')).toHaveText('A local novel manager and writing workbench', { useInnerText: true })
    await expect(page).toHaveTitle(/writing workbench/)
    const year = new Date().getUTCFullYear()
    await expect(page.locator('.foot-inner')).toContainText(`© ${year} Xiaonanhai`, { useInnerText: true })
    const footer = page.locator('footer')
    const issueChooser = 'https://github.com/littleboylinlin/New_World/issues/new/choose'
    await expect(footer.getByRole('link', { name: 'Feedback', exact: true })).toHaveAttribute('href', issueChooser)
    const email = footer.getByRole('link', { name: 'feedback@writenewworld.com', exact: true })
    await expect(email).toHaveAttribute('href', 'mailto:feedback@writenewworld.com')
    await expect(email).toHaveAttribute('id', 'feedback')

    await page.getByRole('button', { name: '中文' }).click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
    await expect(page.locator('.lede')).toHaveText('本地小说管理器与写作工作台', { useInnerText: true })
    await expect(page).toHaveTitle(/写作工作台/)
    await expect(page.locator('.foot-inner')).toContainText(`© ${year} 小男孩`, { useInnerText: true })
    await expect(footer.getByRole('link', { name: '反馈', exact: true })).toHaveAttribute('href', issueChooser)
    await expect(email).toBeVisible()

    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
    await context.close()
  })

  test('Chinese browsers start in Chinese', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
    await expect(page.getByRole('button', { name: 'English' })).toBeVisible()
    await expect(page.locator('.sheet-tag')).toContainText('第', { useInnerText: true })
  })
})

test.describe('section navigation', () => {
  test.use({ reducedMotion: 'reduce' })

  const sections = [
    ['功能', 'Features', 'features', '#features-title'],
    ['下载', 'Download', 'downloads', '#downloads [data-download]'],
    ['使用方法', 'How to use', 'how', '#how summary'],
  ]

  async function checkLinks(page, lang) {
    await page.evaluate(() => scrollTo(0, 0))
    for (const [zh, en, id] of sections) {
      const link = page.locator('.bar-links').getByRole('link', { name: lang === 'en' ? en : zh, exact: true })
      await expect(link).toHaveAttribute('href', `#${id}`)
      await expect(link).toBeInViewport({ ratio: 1 })
    }
  }

  async function followLink(page, name, id, selector) {
    await page.locator('.bar-links').getByRole('link', { name, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`#${id}$`))
    await expect(page.locator(`#${id}`)).toHaveCount(1)
    await expect(page.locator(selector).first()).toBeInViewport({ ratio: 1 })
    expect(await page.locator(selector).first().evaluate((node) =>
      node.getBoundingClientRect().top >= Math.max(0, document.querySelector('.bar').getBoundingClientRect().bottom),
    )).toBe(true)
  }

  test('all three links jump to their visible targets', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/')
    for (const [zh, , id, selector] of sections) {
      await page.evaluate(() => scrollTo(0, 0))
      await followLink(page, zh, id, selector)
    }
  })

  for (const width of [804, 390]) {
    test(`section links stay usable at ${width}px through reload, back and language changes`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 })
      await page.goto('/')
      await checkLinks(page, 'zh')
      await page.reload()
      await checkLinks(page, 'zh')
      await followLink(page, '功能', 'features', '#features-title')

      await page.goto('/notice')
      await page.goBack()
      await expect(page.locator('#features-title')).toBeInViewport()
      await checkLinks(page, 'zh')
      await followLink(page, '下载', 'downloads', '#downloads [data-download]')

      await page.evaluate(() => scrollTo(0, 0))
      await page.getByRole('button', { name: 'English' }).click()
      await checkLinks(page, 'en')
      await followLink(page, 'How to use', 'how', '#how summary')
      await page.reload()
      await expect(page.locator('#how summary')).toBeInViewport()
      await checkLinks(page, 'en')
    })
  }
})

test.describe('motion', () => {
  test('the writing demo types and moves the caret', async ({ page }) => {
    await page.goto('/')
    const caret = page.locator('#demo-caret')
    const first = await caret.evaluate((node) => node.style.transform)
    await expect(page.locator('#demo-text .ch.on').first()).toBeAttached()
    await expect.poll(() => caret.evaluate((node) => node.style.transform)).not.toBe(first)
    expect(await page.evaluate(() => document.getAnimations().length)).toBeGreaterThan(0)
  })

  test('feature sheets stack one by one while scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/')
    const panels = page.locator('.panel')
    await expect(panels).toHaveCount(4)
    await expect(panels.nth(0)).not.toHaveClass(/\bin\b/)

    await panels.nth(0).scrollIntoViewIfNeeded()
    await expect(panels.nth(0)).toHaveClass(/\bin\b/)
    await expect(panels.nth(0).locator('.pop').first()).toHaveCSS('opacity', '1')

    await page.evaluate(() => scrollTo(0, document.querySelector('.panel:nth-child(2)').offsetTop - 40))
    await expect(panels.nth(1)).toHaveClass(/\bin\b/)
    const scale = () => panels.nth(0).locator('.panel-card').evaluate((node) => new DOMMatrix(getComputedStyle(node).transform).a)
    await expect.poll(scale).toBeLessThan(0.99)
  })

  test('reduced motion shows the final state without animations', async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce', locale: 'zh-CN' })
    const page = await context.newPage()
    await page.goto('/')
    const total = await page.locator('#demo-text .ch').count()
    expect(total).toBeGreaterThan(20)
    await expect(page.locator('#demo-text .ch.on')).toHaveCount(total)
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)
    await page.locator('.first-run').scrollIntoViewIfNeeded()
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)
    for (const selector of ['.title-word', '.lede', '.actions', '.demo', '.panel-card', '.panel .pop']) {
      await expect(page.locator(selector).first()).toHaveCSS('opacity', '1')
    }
    await context.close()
  })
})

test.describe('notice page', () => {
  test('is reachable and needs nothing else from the site', async ({ page }) => {
    const requests = []
    page.on('request', (request) => { if (!request.url().startsWith('data:')) requests.push(new URL(request.url()).pathname) })
    const response = await page.goto('/notice')
    expect(response.status()).toBe(200)
    await expect(page.locator('h1')).toHaveText('网络提示', { useInnerText: true })
    await expect(page.locator('.notice-intro')).toContainText('切换网络节点', { useInnerText: true })
    expect(requests).toEqual(['/notice'])

    await page.getByRole('button', { name: 'English' }).click()
    await expect(page.locator('.notice-intro')).toContainText('switch to another network node', { useInnerText: true })
  })
})

test.describe('worker', () => {
  const env = { ASSETS: { fetch: async () => new Response('ok', { headers: { 'Content-Type': 'text/plain' } }) } }

  test('redirects www to the main domain', async () => {
    const response = await worker.fetch(new Request('https://www.writenewworld.com/notice?x=1'), env)
    expect(response.status).toBe(301)
    expect(response.headers.get('Location')).toBe('https://writenewworld.com/notice?x=1')
  })

  test('serves assets on the main domain', async () => {
    const response = await worker.fetch(new Request('https://writenewworld.com/'), env)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('ok')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })
})

test.describe('download routes', () => {
  const MIRROR = 'https://dl.writenewworld.com/v9.8.7/'
  const GITHUB = 'https://github.com/littleboylinlin/New_World/releases/download/v9.8.7/'
  const envWith = (manifest) => ({
    ASSETS: {
      fetch: async (request) => new URL(request.url ?? request).pathname === '/latest.json'
        ? new Response(JSON.stringify(manifest), { headers: { 'Content-Type': 'application/json' } })
        : new Response('not found', { status: 404 }),
    },
  })
  const env = envWith(latest)
  const visit = (path, country) => {
    const request = new Request(`https://writenewworld.com${path}`)
    if (country !== undefined) Object.defineProperty(request, 'cf', { value: { country } })
    return worker.fetch(request, env)
  }

  const files = {
    windows: 'New-World-Setup-9.8.7-x64.exe',
    'macos-arm64': 'New-World-9.8.7-macos-arm64.dmg',
    'macos-x64': 'New-World-9.8.7-macos-x64.dmg',
    'lang-zh-CN': 'New-World-lang-zh-CN.json',
    'lang-en': 'New-World-lang-en.json',
  }

  for (const [platform, name] of Object.entries(files)) {
    test(`/download/${platform}: mainland China gets the mirror, elsewhere GitHub`, async () => {
      const china = await visit(`/download/${platform}`, 'CN')
      expect(china.status).toBe(302)
      expect(china.headers.get('Location')).toBe(MIRROR + name)
      expect(china.headers.get('Cache-Control')).toBe('no-store')
      for (const country of ['US', 'HK', 'TW', 'JP', 'DE']) {
        const other = await visit(`/download/${platform}`, country)
        expect(other.status, country).toBe(302)
        expect(other.headers.get('Location'), country).toBe(GITHUB + name)
      }
      // Without Cloudflare's country (a local preview), GitHub.
      expect((await visit(`/download/${platform}`)).headers.get('Location')).toBe(GITHUB + name)
    })
  }

  test('?from= picks the source whatever the region; other values are ignored', async () => {
    expect((await visit('/download/windows?from=github', 'CN')).headers.get('Location')).toBe(GITHUB + files.windows)
    expect((await visit('/download/windows?from=mirror', 'US')).headers.get('Location')).toBe(MIRROR + files.windows)
    expect((await visit('/download/windows?from=elsewhere', 'CN')).headers.get('Location')).toBe(MIRROR + files.windows)
    expect((await visit('/download/windows?from=elsewhere', 'US')).headers.get('Location')).toBe(GITHUB + files.windows)
    expect((await visit('/download/windows/', 'US')).headers.get('Location')).toBe(GITHUB + files.windows)
  })

  test('Tauri installers and Electron language packs retain their own release directories', async () => {
    const installer = 'New-World-Tauri-10.1.0-windows-x64-setup.exe'
    const env = envWith({ ...latest, tag: 'v10.1.0', assets: {
      'windows-x64': { name: installer },
      'lang-en': { ...latest.assets['lang-en'], tag: latest.tag },
    } })
    const visit = async (path) => worker.fetch(new Request('https://writenewworld.com' + path), env)
    expect((await visit('/download/windows?from=mirror')).headers.get('Location'))
      .toBe('https://dl.writenewworld.com/v10.1.0/' + installer)
    expect((await visit('/download/windows?from=github')).headers.get('Location'))
      .toBe('https://github.com/littleboylinlin/New_World/releases/download/v10.1.0/' + installer)
    expect((await visit('/download/lang-en?from=mirror')).headers.get('Location')).toBe(MIRROR + files['lang-en'])
  })

  test('a platform missing from latest.json gets a friendly 404', async () => {
    const { ['macos-x64']: _missing, ...assets } = latest.assets
    const response = await worker.fetch(Object.defineProperty(new Request('https://writenewworld.com/download/macos-x64'), 'cf', { value: { country: 'CN' } }), envWith({ ...latest, assets }))
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Type')).toContain('text/html')
    expect(response.headers.get('Location')).toBeNull()
    const page = await response.text()
    expect(page).toContain('当前版本没有这个下载')
    expect(page).toContain('https://github.com/littleboylinlin/New_World/releases')
    expect(page).toContain('href="/"')
  })

  test('unknown platforms, a bare /download and a broken latest.json also get the 404', async () => {
    for (const path of ['/download', '/download/', '/download/linux', '/download/windows-x64', '/download/windows/extra']) {
      expect((await visit(path, 'US')).status, path).toBe(404)
    }
    const broken = { ...latest, tag: 'not-a-tag' }
    expect((await worker.fetch(new Request('https://writenewworld.com/download/windows'), envWith(broken))).status).toBe(404)
    const failing = { ASSETS: { fetch: async () => new Response('gone', { status: 500 }) } }
    expect((await worker.fetch(new Request('https://writenewworld.com/download/windows'), failing)).status).toBe(404)
  })

  test('the local preview redirects too', async ({ request }) => {
    const response = await request.get('/download/windows', { maxRedirects: 0 })
    expect(response.status()).toBe(302)
    expect(response.headers().location).toMatch(/^https:\/\/(github\.com\/littleboylinlin\/New_World\/releases\/download|dl\.writenewworld\.com)\/v9\.8\.7\/New-World-Setup-9\.8\.7-x64\.exe$/)
    const missing = await request.get('/download/linux', { maxRedirects: 0 })
    expect(missing.status()).toBe(404)
  })
})

test.describe('website and writing app language handoff', () => {
  for (const [device, userAgent, hints, width] of [
    ['desktop', AGENTS.windows, { platform: 'Windows' }, 1280],
    ['phone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', null, 390],
  ]) {
    for (const [locale, other] of [['en-US', 'zh'], ['zh-CN', 'en']]) {
      test(device + ' ' + locale + ' passes only an explicit choice to the app', async ({ browser }) => {
        const context = await browser.newContext({ locale, userAgent, viewport: { width, height: 800 } })
        try {
          await context.addInitScript((value) => {
            Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => value, configurable: true })
          }, hints)
          const page = await context.newPage()
          await page.goto('/')
          const online = page.locator('[data-online]')
          await expect(online).toHaveAttribute('href', '/app/')
          await expect(page.locator('#downloads a').first()).toHaveAttribute(device === 'phone' ? 'data-online' : 'data-download', device === 'phone' ? '' : 'windows-x64')
          if (device === 'phone') {
            await expect(online).toHaveClass(/btn-primary/)
            await expect(downloads(page)).toHaveAttribute('href', latest.releaseUrl)
          }
          await page.locator('[data-lang-toggle]').click()
          await expect(online).toHaveAttribute('href', '/app/?lang=' + other)
          expect(await page.evaluate(() => localStorage.getItem('new-world:language'))).toBeNull()
          await page.reload()
          await expect(online).toHaveAttribute('href', '/app/?lang=' + other)
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
        } finally {
          await context.close()
        }
      })
    }
  }

  test('a manual language still reaches the app when localStorage is unavailable', async ({ page }) => {
    await page.addInitScript(() => {
      Storage.prototype.setItem = () => { throw new DOMException('Blocked', 'SecurityError') }
    })
    await page.goto('/?lang=en')
    await expect(page.locator('[data-online]')).toHaveAttribute('href', '/app/?lang=en')
    await page.locator('[data-lang-toggle]').click()
    await expect(page.locator('[data-online]')).toHaveAttribute('href', '/app/?lang=zh')
  })
})

test.describe('installation guide and regional fallback', () => {
  for (const route of ['/', '/notice']) {
    test(route + ' shows actual release assets, hashes, both sources and the separate migration path', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 720 })
      await page.goto(route)
      if (route === '/') {
        await page.locator('[data-open-guide]').click()
        await expect(page.locator('#how details')).toHaveJSProperty('open', true)
      }
      const guide = page.locator('.install-guide')
      await expect(guide).toBeVisible()
      if (route === '/') await expect(page.locator('body')).toContainText('网页版需联网加载编辑器', { useInnerText: true })
      await expect(guide.locator('[data-bridge]:visible')).toHaveAttribute('href', 'https://github.com/littleboylinlin/New_World/releases/tag/v0.32.1')
      await expect(guide.locator('[data-install]:visible')).toHaveAttribute('href', 'https://github.com/littleboylinlin/New_World/releases/tag/v0.33.0')
      await expect(guide).toContainText('完成最终导出', { useInnerText: true })
      await expect(guide).toContainText('请停止安装', { useInnerText: true })
      // The default fixture models Electron fallback when Tauri metadata is unavailable.
      await expect(guide.locator('[data-checksum]')).toHaveAttribute('href', 'https://github.com/littleboylinlin/New_World/releases/download/' + latest.tag + '/SHA256SUMS.txt')
      await expect(guide.locator('[data-installer]')).toHaveCount(3)
      for (const [platform, file] of Object.entries(latest.assets)) {
        if (platform.startsWith('lang-')) continue
        const entry = guide.locator('[data-installer="' + platform + '"]')
        await expect(entry).toContainText(file.name)
        await expect(entry).toContainText(file.size + ' B')
        await expect(entry).toContainText(file.sha256)
        const path = '/download/' + (platform === 'windows-x64' ? 'windows' : platform)
        await expect(entry.locator('.platform-link')).toHaveAttribute('href', path)
        await expect(entry.getByRole('link', { name: '国内镜像' })).toHaveAttribute('href', path + '?from=mirror')
        await expect(entry.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', path + '?from=github')
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.locator('[data-lang-toggle]').click()
      if (route === '/') await expect(page.locator('body')).toContainText('The web editor needs a connection', { useInnerText: true })
      await expect(guide).toContainText('fully quit Electron first', { useInnerText: true })
      await expect(guide).toContainText('Keep system protections enabled', { useInnerText: true })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    })
  }
})

// APP_DIST opts into testing the built web app and the website on the same origin.
if (process.env.APP_DIST) {
  for (const [browserLocale, chosen, second] of [['en-US', 'zh-CN', 'en'], ['zh-CN', 'en', 'zh']]) {
    test('the bundled app picks ' + chosen + ' once and then keeps its own preference', async ({ browser }) => {
      const context = await browser.newContext({ locale: browserLocale })
      try {
        // Keep the integrated app local even if it checks for releases.
        await context.route(/^https:\/\//, route => route.abort())
        const page = await context.newPage()
        for (const query of [chosen.split('-')[0], second]) {
          await page.goto('/')
          await page.locator('[data-lang-toggle]').click()
          await expect(page.locator('[data-online]')).toHaveAttribute('href', '/app/?lang=' + query)
          await page.locator('[data-online]').click()
          await expect(page).toHaveURL(new RegExp('/app/\\?lang=' + query))
          await expect.poll(() => page.evaluate(() => localStorage.getItem('new-world:language'))).toBe(chosen)
          await expect(page.locator('html')).toHaveAttribute('lang', chosen)
          await expect(page.locator('#main')).not.toBeEmpty()
        }
      } finally {
        await context.close()
      }
    })
  }
}
