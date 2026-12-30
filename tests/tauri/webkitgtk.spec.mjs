import { execFile as execCallback, spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { checkSafetyRetention, setBackupFolder } from '../desktop/retention-flow.mjs'
import { desktopProviderFlow } from '../desktop/provider-flow.mjs'
import { seedLocalApi, verifyLocalApi } from './local-api.mjs'
import { freePort, settings, tauriBinary } from './native.mjs'
import { verifyPdf } from './pdf.mjs'
import { printProbe } from './print-probe.js'
import { archivePath, editBeforeElectronQuits, expectedLibrary, exportElectron, importedLibrary, markerPath, seedElectron } from './migration.mjs'

const execFile = promisify(execCallback)

test.skip(process.platform !== 'linux', 'WebKitWebDriver attaches to WebKitGTK on Linux.')

async function driverAt(root, use, { pdf = false } = {}) {
  const port = await freePort()
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: root,
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CACHE_HOME: join(root, 'cache'),
    NEW_WORLD_DISABLE_INTRO: '1',
    TAURI_WEBVIEW_AUTOMATION: 'true',
    WEBKIT_DISABLE_DMABUF_RENDERER: '1',
    ...(pdf ? { NEW_WORLD_TAURI_PDF_SMOKE: '1', NEW_WORLD_TAURI_TEST_APP_DATA: root } : {}),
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
    const click = async (selector) => {
      const element = await request(`/session/${id}/element`, 'POST', { using: 'css selector', value: selector })
      await request(`/session/${id}/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`, 'POST', {})
    }
    await use(evaluate, click)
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

// The heading exists before the database lookup finishes. Require actual
// entry points for the expected profile, including after a migration reload.
const isLibraryOpen = (evaluate, populated = false) => expect.poll(() => evaluate(hasBooks => {
  const home = document.querySelector('#main .home')
  if (!window.newWorldDesktop || !home) return false
  const action = hasBooks ? '.recent-list a, .recent-content > a' : '.first-work .first-actions button'
  return home.querySelector('.recent-head h2')?.textContent === (hasBooks ? '最近项目' : '开始写作')
    && Boolean(home.querySelector(action))
}, populated), { timeout: 20_000 }).toBe(true)

test('WebKitGTK 使用原生文件后端生成带正文的两页 A4 PDF', async () => profile(async (root) => {
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate)
    await evaluate(printProbe)
    await verifyPdf(root)
  }, { pdf: true })
}))

test('缺失或损坏的导出可重试，重复导出和重启保留一份书库、原稿和偏好', async () => profile(async (root) => {
  await seedElectron(root)
  let checksum
  const message = (evaluate) => evaluate(() => document.querySelector('[role=alert]')?.textContent ?? '')
  const retry = (evaluate) => evaluate(() => document.querySelector('[role=alert] .button-primary').click()).catch(() => {})
  await driverAt(root, async (evaluate) => {
    await expect.poll(() => message(evaluate)).toContain('请先打开一次旧版完成导出')
    await expect(access(markerPath(root))).rejects.toMatchObject({ code: 'ENOENT' })
    await exportElectron(root)
    const pending = join(root, 'NewWorld', 'NewWorld-migration', '.library.ndjson.tmp')
    await writeFile(pending, 'interrupted export')
    await retry(evaluate)
    await expect.poll(() => message(evaluate)).toContain('校验失败')
    await expect(access(markerPath(root))).rejects.toMatchObject({ code: 'ENOENT' })
    await exportElectron(root)
    await expect(access(pending)).rejects.toMatchObject({ code: 'ENOENT' })
    const corrupted = await readFile(archivePath(root), 'utf8')
    await writeFile(archivePath(root), corrupted.replace('旧库手稿', '损坏数据'))
    await evaluate(() => { document.documentElement.dataset.pendingExport = 'previous' })
    await retry(evaluate)
    await expect.poll(() => evaluate(() => document.documentElement?.dataset.pendingExport ?? null).catch(() => 'previous')).toBeNull()
    await expect.poll(() => message(evaluate)).toContain('校验失败')
    await expect(access(markerPath(root))).rejects.toMatchObject({ code: 'ENOENT' })
    // Simulate a renderer that exited after committing an early record and a preference.
    await evaluate(async () => {
      localStorage.setItem('new-world:partial-import', 'discard me')
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('new-world-library', 1)
        request.onupgradeneeded = () => request.result.createObjectStore('incomplete').put('partial', 1)
        request.onsuccess = () => { request.result.close(); resolve() }
        request.onerror = () => reject(request.error)
      })
    })
    await writeFile(markerPath(root), JSON.stringify({ status: 'importing' }))
    checksum = await exportElectron(root)
    await retry(evaluate)
    await isLibraryOpen(evaluate, true)
    expect(await evaluate(importedLibrary)).toEqual(expectedLibrary)
    expect(await evaluate(() => localStorage.getItem('new-world:partial-import'))).toBeNull()
    expect(await evaluate(() => window.newWorldDesktop.getStorageLocation())).toMatchObject({ path: join(root, 'NewWorld'), custom: false })
    await evaluate(() => {
      document.documentElement.dataset.migrationReload = 'scheduled'
      setTimeout(() => location.reload(), 0)
    })
    await expect.poll(() => evaluate(() => document.documentElement?.dataset.migrationReload ?? null).catch(() => 'scheduled')).toBeNull()
    await isLibraryOpen(evaluate, true)
    // A reload must keep the copy because writes visible to this process may not reach disk.
    expect(JSON.parse(await readFile(markerPath(root), 'utf8'))).toHaveProperty('pendingPreferences')
    await evaluate(() => {
      localStorage.setItem('new-world:preference-migration-test', 'edited in Tauri')
      localStorage.removeItem('new-world:appearance')
      localStorage.removeItem('tauri:legacy-preferences')
    })
  })
  expect(JSON.parse(await readFile(markerPath(root), 'utf8'))).toMatchObject({ status: 'ready', importedSha256: checksum })
  await exportElectron(root)
  await writeFile(join(root, 'NewWorld-location.json'), JSON.stringify({ current: join(root, 'electron moved elsewhere') }))
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate, true)
    expect(await evaluate(importedLibrary)).toEqual(expectedLibrary)
    expect(await evaluate(() => localStorage.getItem('new-world:preference-migration-test'))).toBe('edited in Tauri')
    expect(await evaluate(() => window.newWorldDesktop.getStorageLocation())).toMatchObject({ path: join(root, 'NewWorld') })
  })
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate, true)
    expect(await evaluate(importedLibrary)).toEqual(expectedLibrary)
    expect(JSON.parse(await readFile(markerPath(root), 'utf8'))).toEqual({ status: 'ready', importedSha256: checksum })
  })
  await access(archivePath(root))
  await access(join(root, 'NewWorld', 'IndexedDB'))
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
    await desktopProviderFlow(evaluate, { supportsIncomingApi: true })
  })
  expect(await readFile(legacyConfig, 'utf8')).toBe(config)
  await access(join(profile, 'NewWorld-tauri-ai-providers.json'))
}))

test('本地 v1 保留旧令牌、人工确认、审计及停用行为', async () => profile(async (root) => {
  const port = await freePort()
  await seedLocalApi(root, port)
  await driverAt(root, async (evaluate, click) => {
    await isLibraryOpen(evaluate)
    await verifyLocalApi(evaluate, click, root, port)
  })
}))

test('首次打开过渡版后继续编辑，正常退出时导出最后保存的书库', async () => profile(async (root) => {
  await seedElectron(root)
  await editBeforeElectronQuits(root)
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate, true)
    expect(await evaluate(importedLibrary)).toEqual({ ...expectedLibrary, title: '退出前最后保存的手稿' })
    expect(await evaluate(() => localStorage.getItem('new-world:preference-migration-test'))).toBe('changed before closing')
  })
}))

test('离线词典识别词形并保留学习的词', async () => profile(async (root) => {
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate)
    expect(await evaluate(() => window.newWorldDesktop.getSpellingDictionaries()))
      .toEqual({ supported: true, bundled: ['en-US', 'en-GB'], added: [] })
    expect(await evaluate(() => window.newWorldDesktop.checkSpellingWords(['teh', 'adventuring', 'colour', 'zqplk'])))
      .toEqual(['teh', 'zqplk'])
    await evaluate(() => window.newWorldDesktop.learnSpellingWord('zqplk'))
  })
  await driverAt(root, async (evaluate) => {
    await isLibraryOpen(evaluate)
    expect(await evaluate(() => window.newWorldDesktop.checkSpellingWords(['zqplk', 'teh']))).toEqual(['teh'])
  })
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

test('已存在但损坏的备份设置和凭据记录不会被当成首次启动或改写成明文配置', async () => profile(async (root) => {
  const config = join(root, 'NewWorld-backup.json')
  const key = join(root, 'NewWorld-tauri-backup-key.json')
  const original = await readFile(config)
  const name = 'New-World-auto-backup-2026-12-30-090000.zip'
  const broken = '{"encrypt":true,'
  await driverAt(root, async evaluate => {
    await isLibraryOpen(evaluate)
    for (const path of [config, key]) {
      await writeFile(path, broken)
      const blocked = await evaluate(async name => {
        const desktop = window.newWorldDesktop
        const messages = []
        for (const action of [
          () => desktop.getBackupState(),
          () => desktop.setBackupFrequency('daily'),
          () => desktop.saveBackup(name, new Uint8Array([80, 75])),
        ]) {
          try { await action(); messages.push('unexpected success') }
          catch (error) { messages.push(String(error)) }
        }
        return messages
      }, name)
      for (const message of blocked) expect(message).toContain('已暂停写入和替换')
      expect(await readFile(path, 'utf8')).toBe(broken)
      await expect(access(join(root, 'saves', name))).rejects.toMatchObject({ code: 'ENOENT' })
      if (path === config) await writeFile(path, original)
      else await rm(path)
      expect(await evaluate(() => window.newWorldDesktop.getBackupState())).toMatchObject({ frequency: 'off', encrypt: false })
    }
  })
}))

test('备份偏好或密钥改变后，旧授权不能写盘、更新时间或轮换', async () => profile(async (root) => {
  const filename = 'New-World-auto-backup-2030-01-05-010101.zip'
  await driverAt(root, async evaluate => {
    await isLibraryOpen(evaluate)
    const result = await evaluate(async name => {
      const desktop = window.newWorldDesktop
      const original = await desktop.getBackupState()
      const next = await desktop.setBackupFrequency(original.frequency === 'weekly' ? 'daily' : 'weekly')
      let failure
      try { await desktop.saveBackup(name, new Uint8Array([80, 75]), true, original.writeToken) }
      catch (cause) { failure = String(cause) }
      const state = await desktop.getBackupState()
      return { before: original.writeToken, after: next.writeToken, changed: original.lastAutomatic !== state.lastAutomatic, failure }
    }, filename)
    expect(result.before).toMatch(/^[a-f0-9]{64}$/)
    expect(result.after).not.toEqual(result.before)
    expect(result.failure).toContain('备份设置已变化')
    expect(result.changed).toBe(false)
    await expect(access(join(root, 'saves', filename))).rejects.toMatchObject({ code: 'ENOENT' })
  })
}))

test('分块写入中途改变备份计划，拒绝发布并清掉暂存文件，原有副本和记录不变', async () => profile(async root => {
  const folder = join(root, 'saves')
  const previous = 'New-World-auto-backup-2026-12-26-103000.zip'
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, previous), 'untouched synthetic copy')
  await driverAt(root, async evaluate => {
    await isLibraryOpen(evaluate)
    const result = await evaluate(async () => {
      const desktop = window.newWorldDesktop
      const call = (method, ...args) => window.__TAURI_INTERNALS__.invoke('desktop_call', { method, args })
      const initial = await desktop.getBackupState()
      const id = await call('saveBackup', 'New-World-auto-backup-2026-12-27-103000.zip', 4, true, initial.writeToken)
      let failure
      try {
        await call('fileWrite', id, btoa('PK'))
        await desktop.setBackupFrequency('weekly')
        await call('fileWrite', id, btoa('12'))
        try { await call('finishBackup', id, true, initial.writeToken) }
        catch (error) { failure = String(error) }
      } finally { await call('fileCancel', id) }
      const state = await desktop.getBackupState()
      return { failure, changed: initial.lastAutomatic !== state.lastAutomatic, frequency: state.frequency }
    })
    expect(result.failure).toContain('备份设置已变化')
    expect(result.changed).toBe(false)
    expect(result.frequency).toBe('weekly')
    expect(await readdir(folder)).toEqual([previous])
    expect(await readFile(join(folder, previous), 'utf8')).toBe('untouched synthetic copy')
  })
}))

test('丢失已用的桌面密码记录或计划后重启仍阻止写入，原样放回即可继续', async () => profile(async root => {
  const config = join(root, 'NewWorld-backup.json')
  const key = join(root, 'NewWorld-tauri-backup-key.json')
  const original = await readFile(config)
  const credential = JSON.stringify({ password: 'fixture-only-sealed-reference' })
  await writeFile(key, credential)
  await driverAt(root, async evaluate => {
    await isLibraryOpen(evaluate)
    expect(await evaluate(() => window.newWorldDesktop.getBackupState())).toMatchObject({ frequency: 'off', encrypt: true })
  })
  await rm(key)
  const name = 'New-World-auto-backup-2026-12-31-090000.zip'
  await driverAt(root, async evaluate => {
    await isLibraryOpen(evaluate)
    for (const [path, bytes] of [[key, credential], [config, original]]) {
      if (path === config) await rm(path)
      const errors = await evaluate(async name => {
        const api = window.newWorldDesktop
        const errors = []
        for (const action of [() => api.getBackupState(), () => api.saveBackup(name, new Uint8Array([80, 75]))]) {
          try { await action(); errors.push('unexpected write') } catch (cause) { errors.push(String(cause)) }
        }
        return errors
      }, name)
      for (const message of errors) expect(message).toContain('已暂停写入和替换')
      await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(access(join(root, 'saves', name))).rejects.toMatchObject({ code: 'ENOENT' })
      await writeFile(path, bytes)
      expect(await evaluate(() => window.newWorldDesktop.getBackupState())).toMatchObject({ frequency: 'off', encrypt: true })
    }
  })
  expect(await readFile(config)).toEqual(original)
  expect(await readFile(key, 'utf8')).toBe(credential)
}))

test('Tauri 只对有记录的保护副本轮换，空库恢复前仍写入但不删旧包', async () => profile(async root => {
  await setBackupFolder(root)
  await driverAt(root, async evaluate => {
    await isLibraryOpen(evaluate)
    await checkSafetyRetention(root, evaluate)
  })
}))

test('WebKitGTK 整词改名不会切断左侧的非 BMP 字母，替换后可撤销', async () => profile(async (root) => {
  await driverAt(root, async (evaluate, click) => {
    await isLibraryOpen(evaluate)
    const visible = selector => expect.poll(() => evaluate(s => Boolean(document.querySelector(s)?.offsetWidth), selector)).toBe(true)
    const setField = async (selector, value) => {
      await visible(selector)
      await evaluate((s, text) => {
        const input = document.querySelector(s)
        input.focus()
        input.value = text
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }, selector, value)
    }
    await click('.first-work .first-actions button')
    await visible('.type-options .mode-original')
    await click('.type-options .mode-original')
    await setField('dialog[open] input[name=name]', 'River station')
    await click('dialog[open] button[type=submit]')
    const body = '.novel-body[contenteditable=true]'
    await visible(body)
    const source = 'Ann Anne ANN ann’s Ann-Marie ÉAnn Année 𐐀Ann 𐐀\u200cAnn Ann𐐀 中Ann Ann文'
    const replaced = 'Jo Anne Jo Jo’s Jo-Marie ÉAnn Année 𐐀Ann 𐐀\u200cAnn Ann𐐀 中Ann Ann文'
    expect(await evaluate((s, text) => {
      document.querySelector(s).focus()
      return document.execCommand('insertText', false, text)
    }, body, source)).toBe(true)
    const read = () => evaluate(s => document.querySelector(s).editor.state.doc.textContent, body)
    await expect.poll(read).toBe(source)
    await click('.find-toggle')
    await setField('.find-input-row input', 'Ann')
    await click('.find-word')
    await expect.poll(() => evaluate(() => document.querySelector('.match-count').textContent)).toBe('1/4')
    await setField('.find-replace-row input', 'Jo')
    await click('.find-replace-row button:last-child')
    await expect.poll(read).toBe(replaced)
    expect(await evaluate(s => document.querySelector(s).editor.commands.undo(), body)).toBe(true)
    await expect.poll(read).toBe(source)
  })
}))
