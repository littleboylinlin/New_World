import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { _electron, expect, test } from '@playwright/test'
import { partitionFiles, startSite, webAttachment } from '../desktop/web-helpers.mjs'
import { fakeAiService } from '../helpers/fake-ai.mjs'
import { seedLocalApi, token } from './local-api.mjs'
import { archivePath, expectedLibrary, exportElectron, markerPath, seedElectron, verifyExport } from './migration.mjs'
import { freePort, settings, tauriBinary } from './native.mjs'
import { verifyCoverPdf, verifyPdf } from './pdf.mjs'

test.skip(process.platform !== 'darwin', 'Requires the actual WKWebView in the macOS installer.')

const security = promisify(execFile)

async function run(root, { pdf = false, api = false, dock = false, spelling = false, reminders = false, parity, site, project, credentialProfile } = {}) {
  const output = join(root, 'native-smoke.json')
  await unlink(output).catch((error) => { if (error.code !== 'ENOENT') throw error })
  const app = spawn(tauriBinary, project ? [project] : [], {
    env: {
      ...process.env, NEW_WORLD_TAURI_TEST_APP_DATA: root, NEW_WORLD_TAURI_NATIVE_SMOKE: '1', NEW_WORLD_DISABLE_INTRO: '1',
      ...(pdf ? { NEW_WORLD_TAURI_PDF_SMOKE: '1' } : {}), ...(api ? { NEW_WORLD_TAURI_API_SMOKE: '1' } : {}),
      ...(dock ? { NEW_WORLD_TAURI_DOCK_SMOKE: '1' } : {}),
      ...(reminders ? { NEW_WORLD_TAURI_REMINDERS_SMOKE: '1' } : {}),
      ...(parity ? { NEW_WORLD_TAURI_PARITY_SMOKE: parity } : {}),
      ...(credentialProfile ? { NEW_WORLD_TAURI_CREDENTIALS_SMOKE: credentialProfile } : {}),
      ...(spelling ? { NEW_WORLD_TAURI_SPELLING_SMOKE: '1' } : {}),
      ...(project ? { NEW_WORLD_TAURI_PROJECT_SMOKE: '1' } : {}),
      ...(site ? { NEW_WORLD_TAURI_WEB_SMOKE_SITE: JSON.stringify({ http: site.url, https: site.secureUrl, attachment: webAttachment }) } : {}),
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const exited = once(app, 'exit')
  try {
    await expect.poll(() => app.exitCode, { timeout: pdf ? 105_000 : 35_000 }).toBe(0)
    const result = JSON.parse(await readFile(output, 'utf8'))
    expect(result.error).toBeUndefined()
    expect(result.engine).toContain('AppleWebKit')
    expect(result.engine).not.toContain('Chrome')
    return result
  } catch (error) {
    const result = await readFile(output, 'utf8').catch(() => null)
    if (result) console.log('WKWebView probe:', result)
    throw error
  } finally {
    if (app.exitCode === null && app.signalCode === null) app.kill()
    await exited
  }
}

test('WKWebView 校验桥接版导出并保留原稿和偏好', async () => {
  test.setTimeout(180_000)
  const root = await mkdtemp(join(tmpdir(), 'new-world-wkwebview-'))
  try {
    await settings(root)
    await seedElectron(root)
    expect((await run(root)).alert).toContain('请先打开一次旧版完成导出')
    await expect(access(markerPath(root))).rejects.toMatchObject({ code: 'ENOENT' })
    await exportElectron(root)
    const broken = (await readFile(archivePath(root), 'utf8')).replace('旧库手稿', '损坏数据')
    await writeFile(archivePath(root), broken)
    expect((await run(root)).alert).toContain('校验失败')
    await expect(access(markerPath(root))).rejects.toMatchObject({ code: 'ENOENT' })
    const checksum = await exportElectron(root)
    expect((await run(root)).library).toEqual(expectedLibrary)
    expect(JSON.parse(await readFile(markerPath(root), 'utf8'))).toMatchObject({ status: 'ready', importedSha256: checksum })
    await exportElectron(root)
    expect((await run(root)).library).toEqual(expectedLibrary)
    await access(archivePath(root))
    await access(join(root, 'NewWorld', 'IndexedDB'))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('Mac 过渡版原位置安装 Tauri 并接回旧书库', async () => {
  test.setTimeout(210_000)
  const bridgeDmg = process.env.NEW_WORLD_ELECTRON_TRANSITION_DMG
  const updateDmg = process.env.NEW_WORLD_TAURI_TRANSITION_DMG
  expect(bridgeDmg).toBeTruthy()
  expect(updateDmg).toBeTruthy()
  const root = join(homedir(), 'Library', 'Application Support')
  await mkdir(root, { recursive: true })
  expect((await readdir(root)).filter((name) => name.startsWith('NewWorld'))).toEqual([])
  const directory = await mkdtemp(join(tmpdir(), 'new-world-macos-transition-'))
  const target = join(directory, '自选安装位置.app')
  const mount = join(directory, 'mounted')
  const cache = join(root, 'NewWorld-updates', 'macos')
  const resultPath = join(cache, 'last-update.json')
  const result = (path) => readFile(path, 'utf8').then(JSON.parse).catch(() => null)
  let app
  let restarted
  try {
    await test.step('从过渡版 DMG 安装到自选目录', async () => {
      await mkdir(mount)
      await security('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, bridgeDmg], { timeout: 30_000 })
      try {
        await security('/usr/bin/ditto', [join(mount, 'New World.app'), target], { timeout: 30_000 })
      } finally {
        await security('/usr/bin/hdiutil', ['detach', mount], { timeout: 15_000 })
      }
    })
    const manifest = JSON.parse(await readFile('public/locales/manifest.json', 'utf8'))
    const packs = join(root, 'NewWorld-languages', 'packs', manifest.version)
    await settings(root)
    await mkdir(packs, { recursive: true })
    await copyFile('public/locales/New-World-lang-zh-CN.json', join(packs, 'zh-CN.json'))
    await test.step('准备原书库', () => seedElectron(root))
    const old = join(target, 'Contents', 'MacOS', 'New World')
    app = await test.step('打开已安装的 Electron 过渡版', () => _electron.launch({
      executablePath: old,
      args: ['--proxy-server=http://127.0.0.1:1', '--disable-gpu'],
      timeout: 30_000,
      env: {
        ...process.env, NEW_WORLD_DISABLE_INTRO: '1',
        NEW_WORLD_TAURI_TEST_APP_DATA: root, NEW_WORLD_TAURI_NATIVE_SMOKE: 'keep-open',
      },
    }))
    app.on('console', (message) => console.log('Mac application:', message.text()))
    const page = await app.firstWindow({ timeout: 20_000 })
    await expect(page.locator('#app-version')).toHaveText('v0.32.1')
    // Do not reload the main page while the first export is still opening the same databases.
    await expect.poll(() => access(archivePath(root)).then(() => true, (problem) => {
      if (problem.code !== 'ENOENT') throw problem
      return false
    }), { timeout: 30_000 }).toBe(true)
    await verifyExport(root)
    console.log('Installed bridge opened the library and published its initial export')
    const tag = 'v0.33.0'
    const name = `New-World-Tauri-${tag.slice(1)}-macos-${process.arch}.dmg`
    const base = `https://github.com/littleboylinlin/New_World/releases/download/${tag}/`
    const mirror = `https://dl.writenewworld.com/${tag}/${name}`
    const bytes = await readFile(updateDmg)
    const asset = (name, size, sha256) => ({
      name, size, state: 'uploaded', digest: `sha256:${sha256}`, browser_download_url: base + name,
    })
    const release = {
      tag_name: tag, draft: false, prerelease: false, body: 'Mac 过渡版本测试',
      assets: [asset(name, bytes.length, createHash('sha256').update(bytes).digest('hex')),
        asset('tauri-update.json', 1, 'a'.repeat(64))],
    }
    await app.evaluate(({ session }, { updateDmg, mirror, release, size }) => {
      const fs = process.getBuiltinModule('node:fs/promises')
      session.fromPartition('new-world-tauri-transition').fetch = async (url) => url === 'https://dl.writenewworld.com/tauri-transition.json'
        ? Response.json(release) : new Response(null, { status: 404 })
      for (let slot = 0; slot < 6; slot++) {
        session.fromPartition(`new-world-tauri-installer-${slot}`).fetch = async (url, options) => {
          if (url !== mirror) return new Response(null, { status: 404 })
          const [start, end] = /bytes=(\d+)-(\d+)/.exec(options.headers.Range).slice(1).map(Number)
          const bytes = Buffer.alloc(end + 1 - start)
          const file = await fs.open(updateDmg)
          try { await file.read(bytes, 0, bytes.length, start) } finally { await file.close() }
          return new Response(bytes, { status: 206, headers: {
            'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(bytes.length),
          } })
        }
      }
    }, { updateDmg, mirror, release, size: bytes.length })
    console.log('Transition download sources configured')
    await page.reload({ timeout: 30_000 })
    await expect(page.locator('#app-version')).toHaveText('v0.32.1')
    await expect(page.locator('#update-banner')).toContainText(tag)
    await page.locator('#update-banner').getByRole('button', { name: '查看更新' }).click()
    const closed = app.waitForEvent('close', { timeout: 90_000 })
    await page.getByRole('button', { name: '下载并安装新版', exact: true }).click()
    const error = page.locator('#update-banner-message[role=alert]')
    await Promise.race([closed, error.waitFor({ state: 'visible', timeout: 90_000 }).then(async () => {
      throw new Error(await error.textContent())
    }).catch((problem) => { if (!page.isClosed()) throw problem })])
    console.log('Transition installer requested, checking startup receipt')
    let update
    await expect.poll(async () => {
      update = await result(resultPath)
      return update?.state
    }, { timeout: 90_000 }).toMatch(/^(installed|rolled-back|failed)$/)
    restarted = update.pid
    expect(update, JSON.stringify(update)).toMatchObject({ state: 'installed', version: tag.slice(1) })
    await expect.poll(() => result(join(root, 'native-smoke.json'))).toMatchObject({
      engine: expect.stringContaining('AppleWebKit'), library: expectedLibrary,
    })
    await access(join(target, 'Contents', 'MacOS', 'new-world'))
    await expect(access(old)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(directory)).filter((name) => name.startsWith('.NewWorld-update-'))).toEqual([])
    await access(join(root, 'NewWorld', 'IndexedDB'))
    await access(archivePath(root))
  } finally {
    if (restarted) {
      try { process.kill(restarted, 'SIGTERM') } catch {}
    }
    await app?.close().catch(() => {})
    for (const name of await readdir(root)) {
      if (name.startsWith('NewWorld') || name === 'native-smoke.json') {
        await rm(join(root, name), { recursive: true, force: true, maxRetries: 5 })
      }
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('WKWebView 把活跃书库与偏好留在自选目录并支持搬迁', async () => {
  test.setTimeout(150_000)
  const root = await mkdtemp(join(tmpdir(), 'new-world-macos-storage-'))
  const original = join(root, 'NewWorld')
  const source = join(root, '旧版书库')
  const target = join(root, '新版书库')
  const location = join(root, 'NewWorld-tauri-location.json')
  const snapshot = randomUUID()
  const staging = join(target, `tauri-profile-${snapshot}`, 'tauri-webview')
  try {
    await settings(root)
    await seedElectron(root)
    await exportElectron(root)
    await rename(original, source)
    await writeFile(join(root, 'NewWorld-location.json'), JSON.stringify({ current: source, pending: null }))
    expect(await run(root)).toMatchObject({ library: expectedLibrary, storage: { path: source, custom: true } })
    const engineFiles = (directory) => readdir(directory, { recursive: true })
    expect(await engineFiles(join(source, 'tauri-webview'))).toEqual(expect.arrayContaining([expect.stringMatching(/IndexedDB\.sqlite3$/)]))

    await writeFile(location, JSON.stringify({ current: { root: source, snapshot: null }, pending: { root: target, snapshot }, problem: null }))
    expect(await run(root)).toMatchObject({ library: expectedLibrary, storage: { path: target, custom: true } })
    expect(await engineFiles(staging)).toEqual(expect.arrayContaining([expect.stringMatching(/IndexedDB\.sqlite3$/)]))
    await access(join(source, 'tauri-webview'))
    await access(join(source, 'IndexedDB'))
    await access(join(source, 'NewWorld-migration', 'library.ndjson'))

    const occupied = join(root, '其他文件')
    await mkdir(occupied)
    await writeFile(join(occupied, '保留.txt'), 'keep')
    await writeFile(location, JSON.stringify({ current: { root: target, snapshot }, pending: { root: occupied, snapshot: randomUUID() }, problem: null }))
    expect(await run(root)).toMatchObject({ library: expectedLibrary, storage: { path: target, custom: true, problem: expect.any(String) } })
    expect(await readFile(join(occupied, '保留.txt'), 'utf8')).toBe('keep')
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('AppKit Dock 菜单保留原有入口并打开速记窗口', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-macos-dock-'))
  try {
    await settings(root)
    expect((await run(root, { dock: true })).dockMenu).toEqual(['快速记录', '新建小说', '灵感'])
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('WKWebView 安装版通过 AppKit 获取系统拼写建议', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-macos-spelling-'))
  try {
    await settings(root)
    const { spelling } = await run(root, { spelling: true })
    expect(spelling.misspelled).toContain('receive')
    expect(spelling.recognized).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('WKWebView 冷启动导入工程，系统热打开保留正文，原导出界面生成带封面的 PDF', async () => {
  test.setTimeout(150_000)
  const root = await mkdtemp(join(tmpdir(), 'new-world-wkwebview-project-'))
  const bundle = resolve(tauriBinary, '../../..')
  const project = join(root, '中文 ✦ 雾港.newworld')
  let app
  try {
    await settings(root)
    await copyFile(resolve('docs/examples/雾港.newworld'), project)
    const plist = await security('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleDocumentTypes', join(bundle, 'Contents', 'Info.plist')])
    expect(plist.stdout).toContain('com.littleboylinlin.newworld.project')
    app = run(root, { project, pdf: true })
    void app.catch(() => {})
    await expect.poll(async () => {
      try { return JSON.parse(await readFile(join(root, 'native-smoke.json'), 'utf8')).projectEditing } catch { return false }
    }, { timeout: 25_000 }).toBe(true)
    await security('/usr/bin/open', ['-a', bundle, project])
    const result = (await app).project
    expect(result.summary).toContain('3 个章节 · 2 个编辑版本')
    expect(result.initialText).toContain('灯塔亮了。')
    expect(result.conflict).toContain('ID 冲突')
    expect(result.editing).toBe('Launch Services 打开时正在编辑。')
    expect(result.textDuringImport).toBe(result.editing)
    await verifyCoverPdf(root)
  } finally {
    await app?.catch(() => {})
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('macOS 过渡版加密导出旧凭据，重复导出重用钥匙串条目', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-macos-keychain-'))
  const service = 'com.littleboylinlin.newworld.migration'
  const account = (id) => ['-s', service, '-a', id]
  let envelope
  try {
    await settings(root)
    await seedElectron(root, 'https://model.example.invalid/v1')
    const backup = join(root, 'NewWorld-backup.json')
    const provider = join(root, 'NewWorld', 'NewWorld-ai-providers.json')
    const original = await Promise.all([readFile(backup, 'utf8'), readFile(provider, 'utf8')])
    const bundle = join(root, 'NewWorld', 'NewWorld-migration', 'macos-credentials.json')
    await exportElectron(root)
    const bytes = await readFile(bundle, 'utf8')
    envelope = JSON.parse(bytes)
    expect(envelope).toMatchObject({ version: 1, keyId: expect.stringMatching(/^[a-f0-9-]{36}$/), encrypted: expect.any(String) })
    expect(bytes).not.toContain('migration-fixture-')
    await security('/usr/bin/security', ['find-generic-password', ...account(envelope.keyId)], { timeout: 5000 })
    await exportElectron(root)
    expect(await readFile(bundle, 'utf8')).toBe(bytes)
    expect(await Promise.all([readFile(backup, 'utf8'), readFile(provider, 'utf8')])).toEqual(original)
  } finally {
    if (envelope?.keyId) {
      await security('/usr/bin/security', ['delete-generic-password', ...account(envelope.keyId)], { timeout: 5000 }).catch(() => {})
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('macOS 已授权的钥匙串可恢复模型密钥和备份密码，即使已确认过提示', async () => {
  test.setTimeout(150_000)
  const root = await mkdtemp(join(tmpdir(), 'new-world-macos-credentials-'))
  const service = 'com.littleboylinlin.newworld.migration'
  const keyId = randomUUID()
  const fake = await fakeAiService()
  const profile = join(root, 'NewWorld')
  const backup = join(root, 'NewWorld-backup.json')
  const provider = join(profile, 'NewWorld-ai-providers.json')
  const json = (file) => readFile(file, 'utf8').then(JSON.parse)
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
  let exportedKey
  try {
    await settings(root)
    await seedElectron(root, fake.url + '/cors/v1')
    await exportElectron(root)
    const path = join(profile, 'NewWorld-migration', 'macos-credentials.json')
    exportedKey = (await json(path)).keyId
    const [backupBefore, providerBefore] = await Promise.all([readFile(backup, 'utf8'), readFile(provider, 'utf8')])
    const { id, credentialEntry } = JSON.parse(providerBefore).profiles[0]
    const source = JSON.stringify({
      models: [{
        fingerprint: digest(credentialEntry.encrypted),
        secret: JSON.stringify({ apiKey: 'migration-fixture-model-key' }),
      }],
      backup: { fingerprint: digest(JSON.parse(backupBefore).password), secret: 'migration-fixture-backup-password' },
    })
    const key = randomBytes(32)
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(`NewWorld macOS credential migration v1:${keyId}`))
    const encrypted = Buffer.concat([cipher.update(source), cipher.final(), cipher.getAuthTag()]).toString('base64')
    // The installed test app creates its own fixture item after the library opens.
    const fixture = join(root, 'native-smoke-transfer-key')
    try { await writeFile(fixture, key, { mode: 0o600, flag: 'wx' }) } finally { key.fill(0) }
    await writeFile(path, JSON.stringify({ version: 1, keyId, iv: nonce.toString('base64'), encrypted }), { mode: 0o600 })
    await writeFile(join(root, 'NewWorld-tauri-credential-notice.json'), JSON.stringify({ model: true, backup: true }))
    expect((await run(root, { credentialProfile: id })).credentials).toEqual({ backup: true, provider: true })
    expect(fake.requests.at(-1)?.headers.authorization).toBe('Bearer migration-fixture-model-key')
    await expect(access(fixture)).rejects.toMatchObject({ code: 'ENOENT' })
    await unlink(path)
    expect((await run(root, { credentialProfile: id })).credentials).toEqual({ backup: true, provider: true })
    expect(fake.requests.at(-1)?.headers.authorization).toBe('Bearer migration-fixture-model-key')
    expect(await readFile(backup, 'utf8')).toBe(backupBefore)
    expect(await readFile(provider, 'utf8')).toBe(providerBefore)
  } finally {
    const [backupKey, providerKeys] = await Promise.all([
      json(join(root, 'NewWorld-tauri-backup-key.json')).catch(() => ({})),
      json(join(profile, 'NewWorld-tauri-ai-providers.json')).catch(() => ({})),
    ])
    for (const value of [backupKey.password, ...(providerKeys.profiles ?? []).map(({ credentialEntry }) => credentialEntry?.encrypted)]) {
      if (typeof value !== 'string') continue
      const id = /^new-world-tauri-keyring:([a-f0-9-]{36})$/.exec(Buffer.from(value, 'base64').toString())?.[1]
      if (id) await security('/usr/bin/security', ['delete-generic-password', '-s', 'com.littleboylinlin.newworld.tauri', '-a', id], { timeout: 5000 }).catch(() => {})
    }
    for (const id of [keyId, exportedKey].filter(Boolean)) {
      await security('/usr/bin/security', ['delete-generic-password', '-s', service, '-a', id], { timeout: 5000 }).catch(() => {})
    }
    await fake.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('WKWebView 写出带正文的两页 A4 PDF', async () => {
  test.setTimeout(150_000)
  const root = await mkdtemp(join(tmpdir(), 'new-world-wkwebview-pdf-'))
  try {
    await settings(root)
    await seedElectron(root)
    await exportElectron(root)
    expect((await run(root, { pdf: true })).library).toEqual(expectedLibrary)
    await verifyPdf(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('WKWebView 的原提醒设置显示 macOS 系统通知权限', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-macos-reminders-'))
  try {
    await settings(root)
    expect((await run(root, { reminders: true })).reminders).toEqual({
      permission: expect.stringMatching(/^(default|denied|granted)$/),
      canEnable: true,
    })
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('WKWebView 本地 v1 拒绝脚本确认并接受原生点击', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-wkwebview-api-'))
  let app
  try {
    await settings(root)
    const port = await freePort()
    await seedLocalApi(root, port)
    const endpoint = `http://127.0.0.1:${port}/v1`
    app = run(root, { api: true })
    void app.catch(() => {})
    await expect.poll(async () => {
      try { return JSON.parse(await readFile(join(root, 'native-smoke.json'), 'utf8')) } catch { return {} }
    }, { timeout: 25_000 }).toMatchObject({ apiReady: true })
    await expect.poll(async () => {
      try { return (await fetch(endpoint + '/health')).status } catch { return 0 }
    }).toBe(200)
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    expect((await fetch(endpoint + '/health', { headers: { origin: 'https://example.invalid' } })).status).toBe(403)
    expect((await fetch(endpoint + '/capabilities', { headers })).status).toBe(200)
    expect((await (await fetch(endpoint + '/history', { headers })).json()).error.code).toBe('recovery_data_forbidden')
    expect((await (await fetch(endpoint + '/ideas?skipHistory=true', { headers })).json()).error.code).toBe('history_protection_non_bypassable')
    const made = await fetch(endpoint + '/ideas', { method: 'POST', headers, body: JSON.stringify({ text: 'WKWebView 协作验证' }) })
    expect(made.status).toBe(201)
    const { data } = await made.json()
    const reply = await fetch(endpoint + '/ideas/' + data.idea.id + '?wait=1', { method: 'DELETE', headers })
    expect(reply.status).toBe(403)
    expect((await reply.json()).error.code).toBe('confirmation_rejected')
    const confirmed = await fetch(endpoint + '/ideas/' + data.idea.id + '?wait=1', {
      method: 'DELETE', headers, signal: AbortSignal.timeout(25_000),
    })
    expect(confirmed.status).toBe(200)
    expect(await app).toMatchObject({ blockedSyntheticClick: true, acceptedNativeClick: true })
  } finally {
    await app?.catch(() => {})
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('WKWebView 网页块隔离书库和会话并拒绝不可信证书', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-wkwebview-pane-'))
  const site = await startSite({ secure: true })
  try {
    await settings(root)
    const destination = join(root, 'pane-download.txt')
    await writeFile(destination, '下载前保留的内容。')
    const { webPanes } = await run(root, { site })
    expect(webPanes).toMatchObject({
      kept: { cookie: expect.stringContaining('server=1'), local: 1, idb: 1 },
      separate: { cookie: '', local: 0, idb: 0 },
      reopened: { cookie: '', local: 0, idb: 0 },
      blockedFile: false, blockedScript: false,
      isolation: { app: 'undefined', invoke: 'undefined', node: 'undefined', clipboard: true },
      picture: 'data:image/png;base64', text: '网页与书库隔离', certificate: 'certificate', attachment: webAttachment,
      history: [`${site.url}/isolation`, `${site.url}/read`, `${site.url}/isolation`, `${site.url}/isolation`],
      permissions: {
        notification: expect.stringMatching(/^denied(?:[:].+)?$/), geolocation: expect.stringMatching(/^denied:/),
        camera: expect.stringMatching(/^denied:/), microphone: expect.stringMatching(/^denied:/),
        clipboard: expect.stringMatching(/^denied:/), midi: expect.stringMatching(/^denied:/), usb: expect.stringMatching(/^denied:/),
      },
    })
    expect(webPanes.kept.cookie).toContain('script=1')
    expect(await readFile(destination, 'utf8')).toBe(webAttachment)
    expect(await partitionFiles(join(root, 'NewWorld'))).toEqual([])
  } finally {
    await site.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('WKWebView 验证原生备份分块读写、主题语言与批注伏笔持久化', async () => {
  test.setTimeout(150_000)
  const root = await mkdtemp(join(tmpdir(), 'new-world-wkwebview-parity-'))
  try {
    await settings(root)
    const first = await run(root, { parity: 'write' })
    expect(first.parity.backupPath).toBe(join(root, 'saves', 'New-World-backup-2031-01-01-010101.zip'))
    const saved = await readFile(first.parity.backupPath)
    expect([saved.length, saved[0], saved[1]]).toEqual([280_000, 80, 75])
    expect(JSON.parse(await readFile(join(root, 'NewWorld-appearance.json'), 'utf8'))).toMatchObject({ theme: 'dark' })

    const second = await run(root, { parity: 'verify' })
    expect(second.parity).toMatchObject({
      frequency: 'weekly',
      encrypt: true,
      pwMatch: true,
      mark: 'WKWebView',
      foreshadow: expect.stringContaining('Mac 伏笔条目'),
      locale: 'en',
    })
    expect(JSON.parse(await readFile(join(root, 'NewWorld-languages', 'language.json'), 'utf8'))).toMatchObject({ locale: 'en' })
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
