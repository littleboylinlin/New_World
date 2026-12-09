import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { partitionFiles, startSite, webAttachment } from '../desktop/web-helpers.mjs'
import { seedLocalApi, token } from './local-api.mjs'
import { archivePath, expectedLibrary, exportElectron, markerPath, seedElectron } from './migration.mjs'
import { freePort, settings, tauriBinary } from './native.mjs'
import { verifyCoverPdf, verifyPdf } from './pdf.mjs'

test.skip(process.platform !== 'darwin', 'Requires the actual WKWebView in the macOS installer.')

const security = promisify(execFile)

async function run(root, { pdf = false, api = false, dock = false, spelling = false, site, project } = {}) {
  const output = join(root, 'native-smoke.json')
  await unlink(output).catch((error) => { if (error.code !== 'ENOENT') throw error })
  const app = spawn(tauriBinary, project ? [project] : [], {
    env: {
      ...process.env, NEW_WORLD_TAURI_TEST_APP_DATA: root, NEW_WORLD_TAURI_NATIVE_SMOKE: '1', NEW_WORLD_DISABLE_INTRO: '1',
      ...(pdf ? { NEW_WORLD_TAURI_PDF_SMOKE: '1' } : {}), ...(api ? { NEW_WORLD_TAURI_API_SMOKE: '1' } : {}),
      ...(dock ? { NEW_WORLD_TAURI_DOCK_SMOKE: '1' } : {}),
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

test('WKWebView 本地 v1 拒绝通过脚本确认的删除请求', async () => {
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
    const made = await fetch(endpoint + '/ideas', { method: 'POST', headers, body: JSON.stringify({ text: 'WKWebView 协作验证' }) })
    expect(made.status).toBe(201)
    const { data } = await made.json()
    const reply = await fetch(endpoint + '/ideas/' + data.idea.id + '?wait=1', { method: 'DELETE', headers })
    expect(reply.status).toBe(403)
    expect((await reply.json()).error.code).toBe('confirmation_rejected')
    expect(await app).toMatchObject({ blockedSyntheticClick: true })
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
      history: [`${site.url}/isolation`, `${site.url}/read`, `${site.url}/isolation`],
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
