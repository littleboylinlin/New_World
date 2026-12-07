import { execFile as execCallback, spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import electronBinary from 'electron'
import { desktopProviderFlow } from '../desktop/provider-flow.mjs'
import { freePort, settings, tauriBinary } from './native.mjs'

const execFile = promisify(execCallback)
const fixture = fileURLToPath(new URL('./fixture.cjs', import.meta.url))

test.skip(process.platform !== 'linux', 'WebKitWebDriver attaches to WebKitGTK on Linux.')

async function driverAt(root, use) {
  const port = await freePort()
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: root,
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CACHE_HOME: join(root, 'cache'),
    NEW_WORLD_DISABLE_INTRO: '1',
    TAURI_WEBVIEW_AUTOMATION: 'true',
    WEBKIT_DISABLE_DMABUF_RENDERER: '1',
  }
  const driver = spawn(process.env.NEW_WORLD_WEBKIT_DRIVER || 'WebKitWebDriver', [`--port=${port}`], {
    env, stdio: ['ignore', 'ignore', 'inherit'],
  })
  const ended = once(driver, 'exit').catch(() => {})
  async function request(path, method, data) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      signal: AbortSignal.timeout(30_000),
      ...(data ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) } : {}),
    })
    const body = await response.json()
    if (!response.ok) throw new Error(body.value?.message || `WebDriver returned ${response.status}`)
    return body.value
  }
  let id
  let evaluate
  try {
    await expect.poll(async () => {
      try { return Boolean(await request('/status')) } catch { return false }
    }, { timeout: 10_000 }).toBe(true)
    const session = await request('/session', 'POST', { capabilities: { alwaysMatch: {
      'webkitgtk:browserOptions': { binary: tauriBinary },
    } } })
    id = session.sessionId
    evaluate = (fn, ...args) => {
      const script = `const done = arguments[arguments.length - 1]; Promise.resolve().then(() => (${fn})(...Array.from(arguments).slice(0, -1))).then(value => done({value}), error => done({error:String(error)}));`
      return request(`/session/${id}/execute/async`, 'POST', { script, args }).then((result) => {
        if (result.error) throw new Error(result.error)
        return result.value
      })
    }
    await use(evaluate)
  } finally {
    try {
      if (evaluate) {
        // Closing the WebDriver session can close the webview before its save-before-close handler
        // replies. Ask the real shell to quit and verify the profile lock has been released first.
        await evaluate(() => window.newWorldDesktop?.closeWindow()).catch(() => {})
        await expect.poll(async () => {
          try {
            await execFile('flock', ['-n', join(root, 'NewWorld-tauri.lock'), 'true'])
            return true
          } catch { return false }
        }, { timeout: 10_000 }).toBe(true)
      }
    } finally {
      if (id) await request(`/session/${id}`, 'DELETE').catch(() => {})
      driver.kill()
      await ended
    }
  }
}

async function profile(use) {
  const root = await mkdtemp(join(tmpdir(), 'new-world-tauri-'))
  try {
    await settings(root)
    await use(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}

const isLibraryOpen = (evaluate) => expect.poll(() => evaluate(() => Boolean(
  window.newWorldDesktop && document.querySelector('#main')?.textContent?.includes('最近项目')
)), { timeout: 20_000 }).toBe(true)

test('从真实 Electron profile 导入旧版记录、原稿和偏好，重开后仍可直接读到', async () => profile(async (root) => {
  const env = { ...process.env, XDG_CONFIG_HOME: root, NEW_WORLD_DISABLE_INTRO: '1' }
  await execFile(electronBinary, [fixture], { env })
  const library = join(root, 'NewWorld')
  await expect(access(join(library, 'NewWorld-tauri-import'))).rejects.toMatchObject({ code: 'ENOENT' })
  const check = async (evaluate) => {
    await isLibraryOpen(evaluate)
    const record = await evaluate(() => new Promise((resolve, reject) => {
      const opening = indexedDB.open('new-world-library')
      opening.onerror = () => reject(opening.error)
      opening.onsuccess = () => {
        const db = opening.result
        const transaction = db.transaction(['books', 'files'])
        const key = ['reference', 'a0000000-0000-4000-a000-000000000001']
        const file = transaction.objectStore('files').get(key)
        const book = transaction.objectStore('books').get(key)
        transaction.oncomplete = async () => {
          db.close()
          resolve({
            version: db.version, fileName: file.result.blob.name,
            text: await file.result.blob.text(), title: book.result.title,
            theme: JSON.parse(localStorage.getItem('new-world:appearance')).theme,
          })
        }
      }
    }))
    expect(record).toEqual({ version: 15, fileName: '手稿.txt', text: '跨引擎的正文', title: '旧库手稿', theme: 'beige' })
    expect(await evaluate(() => window.newWorldDesktop.getStorageLocation())).toMatchObject({ path: join(root, 'NewWorld'), custom: false })
  }
  await driverAt(root, check)
  await driverAt(root, check)
  await access(join(root, 'NewWorld', 'IndexedDB'))
  await expect(access(join(root, 'NewWorld', 'NewWorld-tauri-import'))).rejects.toMatchObject({ code: 'ENOENT' })
}))

test('旧版占用书库时暂停导入，退出旧版后重试', async () => profile(async (root) => {
  const fixtureApp = spawn(electronBinary, [fixture], {
    env: { ...process.env, XDG_CONFIG_HOME: root, NEW_WORLD_TEST_HOLD_LEGACY: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exited = once(fixtureApp, 'exit')
  try {
    let ready = ''
    fixtureApp.stdout.on('data', (chunk) => { ready += chunk })
    await expect.poll(() => ready).toContain('fixture ready')
    await driverAt(root, async (evaluate) => {
      await expect.poll(() => evaluate(() => document.querySelector('[role=alert]')?.textContent ?? ''), { timeout: 15_000 })
        .toContain('旧书库正在使用')
      await expect(access(join(root, 'NewWorld', 'NewWorld-tauri-profile.json'))).rejects.toMatchObject({ code: 'ENOENT' })
      fixtureApp.kill()
      await exited
      await evaluate(() => { document.querySelector('[role=alert] .button-primary').click(); return true }).catch(() => {})
      await isLibraryOpen(evaluate)
    })
  } finally {
    if (fixtureApp.exitCode === null && fixtureApp.signalCode === null) fixtureApp.kill()
    await exited
  }
}))

test('备份跨 IPC 分块写盘，修改频率保留同一配置文件', async () => profile(async (root) => {
  const name = 'New-World-backup-2030-01-01-010101.zip'
  const backupConfig = join(root, 'NewWorld-backup.json')
  const original = JSON.parse(await readFile(backupConfig, 'utf8'))
  await writeFile(backupConfig, JSON.stringify({ ...original, encrypt: true, password: 'existing Electron ciphertext' }))
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate)
    const result = await evaluate(async (name) => {
      const desktop = window.newWorldDesktop
      const bytes = new Uint8Array(300_000)
      bytes[0] = 80
      bytes[bytes.length - 1] = 75
      const saved = await desktop.saveBackup(name, bytes)
      const state = await desktop.setBackupFrequency('weekly')
      const clear = await desktop.setBackupPassword(null)
      return { path: saved.path, frequency: state.frequency, encrypt: clear.encrypt }
    }, name)
    expect(result).toEqual({ path: join(root, 'saves', name), frequency: 'weekly', encrypt: false })
    const bytes = await readFile(result.path)
    expect([bytes.length, bytes[0], bytes.at(-1)]).toEqual([300_000, 80, 75])
    expect(JSON.parse(await readFile(backupConfig, 'utf8'))).toMatchObject({
      frequency: 'weekly', encrypt: true, password: 'existing Electron ciphertext',
    })
  })
}))

test('关闭后应用待处理的存储位置切换，保留源数据和浏览器偏好', async () => profile(async (root) => {
  const source = join(root, 'NewWorld')
  const target = join(root, 'custom library')
  const move = randomUUID()
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate)
    await evaluate(() => localStorage.setItem('new-world:migration-location-test', 'keep me'))
  })
  await writeFile(join(root, 'NewWorld-tauri-location.json'), JSON.stringify({
    current: { root: source, snapshot: null },
    pending: { root: target, snapshot: move },
    problem: null,
  }))
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate)
    expect(await evaluate(() => window.newWorldDesktop.getStorageLocation())).toMatchObject({ path: target, custom: true })
    expect(await evaluate(() => localStorage.getItem('new-world:migration-location-test'))).toBe('keep me')
  })
  await access(join(source, 'tauri-webview'))
  await access(join(target, `tauri-profile-${move}`, 'tauri-webview'))
}))

test('模型服务不受 CORS 限制，可取消正在传输的请求', async () => profile(async (root) => {
  const profile = join(root, 'NewWorld')
  await mkdir(profile)
  const legacyConfig = join(profile, 'NewWorld-ai-providers.json')
  const config = JSON.stringify({ profiles: [], routing: { defaultProfileId: null, byFeature: {} } })
  await writeFile(legacyConfig, config)
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate)
    await desktopProviderFlow(evaluate, { supportsIncomingApi: false })
  })
  expect(await readFile(legacyConfig, 'utf8')).toBe(config)
  await access(join(profile, 'NewWorld-tauri-ai-providers.json'))
}))

test('只在首次发现旧凭据时提示重新录入，不改原密文', async () => profile(async (root) => {
  const home = join(root, 'NewWorld')
  await mkdir(home)
  const models = join(home, 'NewWorld-ai-providers.json')
  const backups = join(root, 'NewWorld-backup.json')
  const modelConfig = JSON.stringify({
    profiles: [{ id: 'legacy', credentialEntry: { encrypted: 'legacy model ciphertext' } }],
    routing: { defaultProfileId: null, byFeature: {} },
  })
  const backupConfig = JSON.stringify({ frequency: 'off', encrypt: true, password: 'legacy backup ciphertext' })
  await writeFile(models, modelConfig)
  await writeFile(backups, backupConfig)
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate)
    const notice = () => evaluate(() => document.querySelector('dialog[aria-labelledby="legacy-credential-notice-title"][open]')?.textContent ?? '')
    await expect.poll(notice).toContain('请重新录入已保存的凭据')
    expect(await notice()).toContain('模型 API 密钥')
    expect(await notice()).toContain('自动备份密码')
    await evaluate(() => document.querySelector('dialog[aria-labelledby="legacy-credential-notice-title"] button[type=submit]').click())
    await expect.poll(notice).toBe('')
  })
  expect(await readFile(models, 'utf8')).toBe(modelConfig)
  expect(await readFile(backups, 'utf8')).toBe(backupConfig)
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate)
    expect(await evaluate(() => window.__TAURI_INTERNALS__.invoke('desktop_call', {
      method: 'legacyCredentialNotice', args: [],
    }))).toEqual({ model: false, backup: false })
    expect(await evaluate(() => Boolean(document.querySelector('#legacy-credential-notice-title')))).toBe(false)
  })
}))
