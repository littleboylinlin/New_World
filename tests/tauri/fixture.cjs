// Seed the real Electron origin in its original Chromium profile using the version 1 schema.
const { app, BrowserWindow, protocol, safeStorage } = require('electron')
const { createHash } = require('node:crypto')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const appData = process.env.NEW_WORLD_ELECTRON_TEST_APP_DATA || app.getPath('appData')
const profile = join(appData, 'NewWorld')
mkdirSync(profile, { recursive: true })
app.setName(require('../../package.json').name)
app.setPath('appData', appData)
app.setPath('userData', profile)
protocol.registerSchemesAsPrivileged([{ scheme: 'new-world', privileges: { standard: true, secure: true } }])

void app.whenReady().then(async () => {
  protocol.handle('new-world', () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }))
  const window = new BrowserWindow({ show: false })
  await window.loadURL('new-world://app/')
  const collectMigration = readFileSync(join(__dirname, '../../desktop/migration-collect.js'), 'utf8')
  await window.webContents.executeJavaScript(`(async (collect) => {
    const name = 'migration-schema-probe'
    function request(operation) {
      return new Promise((resolve, reject) => {
        operation.onsuccess = () => resolve(operation.result)
        operation.onerror = () => reject(operation.error)
      })
    }
    function open(version) {
      const operation = indexedDB.open(name, version)
      operation.onupgradeneeded = () => operation.result.createObjectStore('version-' + version)
      return request(operation)
    }
    (await open(1)).close()
    const databases = indexedDB.databases.bind(indexedDB)
    indexedDB.databases = async () => {
      const old = await databases()
      if (old.find((entry) => entry.name === name)?.version !== 1) throw new Error('Expected the pre-upgrade schema')
      const upgraded = await open(2)
      upgraded.close()
      return old
    }
    try {
      const { databases: exported } = await collect([name])
      if (exported[0]?.version !== 2 || !exported[0].stores.some((store) => store.name === 'version-2')) {
        throw new Error('The export paired an old version with an upgraded schema')
      }
    } finally {
      delete indexedDB.databases
      await request(indexedDB.deleteDatabase(name))
    }
  })(${collectMigration})`)
  const paragraph = '窗外落了一夜的雨。清晨，街角的铺子卷起竹帘，热气沿着屋檐散开。\n\n远处有人敲了两下门，又静下来，仿佛在等屋内的脚步声。\n\n'
  const manuscript = process.env.NEW_WORLD_TEST_MANUSCRIPT === 'paragraphs'
    ? paragraph.repeat(Math.ceil(300_000 / paragraph.length)).slice(0, 300_000) : 'x'.repeat(300_000)
  const text = '跨引擎的正文' + manuscript + '尾'
  const digest = createHash('sha256').update(text).digest('hex')
  await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    localStorage.setItem('new-world:appearance', JSON.stringify({ theme: 'beige' }))
    localStorage.setItem('new-world:preference-migration-test', 'from Electron')
    const request = indexedDB.open('new-world-library', 1)
    const id = 'a0000000-0000-4000-a000-000000000001'
    request.onupgradeneeded = () => {
      const db = request.result
      const books = db.createObjectStore('books', { keyPath: ['library', 'id'] })
      books.createIndex('byLibrary', 'library')
      books.createIndex('byLibraryDigest', ['library', 'digest'], { unique: true })
      const blob = new File([${JSON.stringify(text)}], '手稿.txt', { type: 'text/plain', lastModified: 1769297000000 })
      books.add({ library: 'reference', id, digest: ${JSON.stringify(digest)}, title: '旧库手稿', importedAt: 1769297000000,
        format: 'txt', size: blob.size, originalName: blob.name })
      db.createObjectStore('files', { keyPath: ['library', 'id'] }).add({ library: 'reference', id, blob })
    }
    request.onsuccess = () => { request.result.close(); resolve() }
    request.onerror = () => reject(request.error)
  })`)
  await window.webContents.session.flushStorageData()
  if (['win32', 'darwin'].includes(process.platform) && process.env.NEW_WORLD_TEST_CREDENTIALS === '1') {
    const { createDesktopProviderStore } = require('../../desktop/ai-provider-store.cjs')
    const { createProviderService } = require('../../shared/ai-provider/service.mjs')
    const service = createProviderService(createDesktopProviderStore(profile, safeStorage))
    const saved = await service.saveProfile({
      config: { name: '旧版模型', baseUrl: process.env.NEW_WORLD_TEST_PROVIDER_URL, protocol: 'openai-chat', auth: { kind: 'bearer' }, model: 'example' },
      credentials: { apiKey: 'migration-fixture-model-key' },
      rememberCredentials: true,
    })
    if (!saved.ok) throw new Error('Unable to seed the legacy provider credential')
    const password = safeStorage.encryptString('migration-fixture-backup-password').toString('base64')
    writeFileSync(join(profile, '..', 'NewWorld-backup.json'), JSON.stringify({ frequency: 'off', encrypt: true, password }))
  }
  app.quit()
}).catch((error) => {
  console.error(error)
  app.exit(1)
})
