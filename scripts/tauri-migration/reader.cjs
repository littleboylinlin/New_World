// Runs in a dedicated Electron process with a private copy of the legacy profile.
const { app, BrowserWindow, ipcMain, protocol } = require('electron')
const { appendFile, lstat, readFile, writeFile } = require('node:fs/promises')
const { isAbsolute, join } = require('node:path')

const origin = 'new-world://app/'
const databases = ['new-world-library', 'new-world-ai-providers']
protocol.registerSchemesAsPrivileged([{ scheme: 'new-world', privileges: { standard: true, secure: true } }])

async function readSnapshot(copy, staging) {
  if (![copy, staging].every((path) => typeof path === 'string' && isAbsolute(path))) {
    throw new Error('Invalid migration paths.')
  }
  let window
  try {
    app.setPath('userData', copy)
    await app.whenReady()
    if (process.platform === 'darwin') app.setActivationPolicy('accessory')
    // Only the blank migration page is served. No application code, renderer networking or UI runs here.
    protocol.handle('new-world', () => new Response('<!doctype html><meta charset="utf-8">', {
      headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'" },
    }))
    window = new BrowserWindow({
      show: false,
      webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true },
    })
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    ipcMain.handle('tauri-migration:write', async (event, type, name, data) => {
      if (event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== origin) {
        throw new Error('Invalid migration sender.')
      }
      if (type === 'binary' && /^[0-9a-f-]{36}$/.test(name) && data instanceof Uint8Array && data.length <= 256 * 1024) {
        await appendFile(join(staging, `binary-${name}`), data, { mode: 0o600 })
      } else if (type === 'record' && /^\d{1,10}$/.test(name)) {
        await writeFile(join(staging, `record-${name}.json`), JSON.stringify(data), { flag: 'wx', mode: 0o600 })
      } else {
        throw new Error('Invalid migration record.')
      }
    })
    await window.loadURL(origin)
    const collect = await readFile(join(__dirname, 'collect.js'), 'utf8')
    const snapshot = await window.webContents.executeJavaScript(`(${collect})(${JSON.stringify(databases)})`)
    if (!snapshot.databases.some((db) => db.name === 'new-world-library')
      && (await lstat(join(copy, 'IndexedDB')).catch((error) => { if (error.code !== 'ENOENT') throw error }))) {
      throw new Error('The Chromium library could not be read. Verify the source profile and close Electron before retrying.')
    }
    await writeFile(join(staging, 'manifest.json'), JSON.stringify({ version: 1, ...snapshot }), { flag: 'wx', mode: 0o600 })
    return snapshot
  } finally {
    window?.destroy()
  }
}

module.exports = { readSnapshot }
