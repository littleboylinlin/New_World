const { WebContentsView, ipcMain } = require('electron')
const { createHash } = require('node:crypto')
const { lstat, mkdir, open, readFile, rename } = require('node:fs/promises')
const { join } = require('node:path')
const { exportCredentials } = require('./migration-credentials.cjs')

const migrationPage = 'new-world://app/__migration__'
const databases = ['new-world-library', 'new-world-ai-providers']
const channel = 'tauri-migration:write'
const chunkSize = 256 * 1024

function createMigrationExporter(profile, version, session, appData, safeStorage, login) {
  let previous = Promise.resolve()
  return ({ final = false } = {}) => {
    const job = previous.then(() => exportProfile(profile, version, session, appData, safeStorage, login, final))
    previous = job.catch(() => {})
    return job
  }
}

async function openInProgressExport(temp) {
  const existing = await lstat(temp).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (existing && !existing.isFile()) throw new Error('Invalid temporary migration file.')
  // Truncate in place so a failed retry never unmasks an older library.ndjson snapshot.
  return open(temp, 'w', 0o600)
}

async function exportProfile(profile, version, session, appData, safeStorage, login, final) {
  const directory = join(profile, 'NewWorld-migration')
  const target = join(directory, 'library.ndjson')
  const temp = join(directory, '.library.ndjson.tmp')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const file = await openInProgressExport(temp)
  const digest = createHash('sha256')
  let reader
  let listening = false
  async function write(entry, verify = true) {
    const bytes = Buffer.from(JSON.stringify(entry) + '\n')
    if (verify) digest.update(bytes)
    await file.writeFile(bytes)
  }
  try {
    // Startup reads a transaction in the same session while the renderer is still
    // opening its databases. Only flush after saving for shutdown or installation.
    if (final) await session.flushStorageData()
    await write({ kind: 'header', format: 'NewWorld', schema: 1, sourceVersion: version })
    reader = new WebContentsView({
      webPreferences: {
        session, sandbox: true, contextIsolation: true, nodeIntegration: false,
        preload: join(__dirname, 'migration-preload.cjs'),
      },
    })
    reader.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    reader.webContents.on('will-navigate', (event) => event.preventDefault())
    let next = 0
    ipcMain.handle(channel, async (event, kind, id, data, offset) => {
      if (event.sender !== reader.webContents || event.senderFrame !== reader.webContents.mainFrame
        || event.senderFrame.url !== migrationPage) throw new Error('Invalid migration sender.')
      if (kind === 'record' && id === next && Array.isArray(data) && data.length === 2) {
        await write({ kind, index: next++, value: data })
        return
      }
      if (kind === 'binary' && typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
        && Number.isSafeInteger(offset) && offset >= 0 && offset % chunkSize === 0
        && data instanceof Uint8Array && data.length > 0 && data.length <= chunkSize) {
        await write({ kind, id, offset, data: Buffer.from(data).toString('base64') })
        return
      }
      throw new Error('Invalid migration record.')
    })
    listening = true
    await reader.webContents.loadURL(migrationPage)
    const collect = await readFile(join(__dirname, 'migration-collect.js'), 'utf8')
    const manifest = await reader.webContents.executeJavaScript(`(${collect})(${JSON.stringify(databases)})`)
    if (manifest?.records !== next) throw new Error('Incomplete migration export.')
    let macosLoginItem
    if (process.platform === 'darwin') {
      try { macosLoginItem = login.get() } catch { /* Keep the library export available if Service Management is unavailable. */ }
    }
    await write({ kind: 'manifest', ...manifest, macosLoginItem })
    await write({ kind: 'checksum', sha256: digest.digest('hex') }, false)
    await file.sync()
    await file.close()
    try {
      await exportCredentials(directory, profile, appData, safeStorage)
    } catch {
      console.warn('New World could not export credentials using the system key store.')
    }
    await rename(temp, target)
  } finally {
    if (listening) ipcMain.removeHandler(channel)
    if (reader && !reader.webContents.isDestroyed()) reader.webContents.close()
    // Only the successful rename clears the in-progress file. On failure Tauri
    // must not import an older, valid snapshot that predates the latest edits.
    await file.close()
  }
}

module.exports = { createMigrationExporter, migrationPage, openInProgressExport }
