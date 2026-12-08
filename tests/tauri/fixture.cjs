// Seed the real Electron origin in its original Chromium profile using the version 1 schema.
const { app, BrowserWindow, protocol } = require('electron')
const { mkdirSync } = require('node:fs')
const { join } = require('node:path')

const profile = join(process.env.NEW_WORLD_ELECTRON_TEST_APP_DATA || app.getPath('appData'), 'NewWorld')
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
protocol.registerSchemesAsPrivileged([{ scheme: 'new-world', privileges: { standard: true, secure: true } }])

void app.whenReady().then(async () => {
  protocol.handle('new-world', () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }))
  const window = new BrowserWindow({ show: false })
  await window.loadURL('new-world://app/')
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
      books.add({ library: 'reference', id, digest: 'legacy-test', title: '旧库手稿', importedAt: 1769297000000 })
      db.createObjectStore('files', { keyPath: ['library', 'id'] }).add({
        library: 'reference', id, blob: new File(['跨引擎的正文', 'x'.repeat(300_000), '尾'], '手稿.txt', { type: 'text/plain', lastModified: 1769297000000 }),
      })
    }
    request.onsuccess = () => { request.result.close(); resolve() }
    request.onerror = () => reject(request.error)
  })`)
  await window.webContents.session.flushStorageData()
  app.quit()
}).catch((error) => {
  console.error(error)
  app.exit(1)
})
