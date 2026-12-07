// This one-time reader uses Chromium on a private copy of the closed Electron profile.
const { app, BrowserWindow, ipcMain, protocol } = require('electron')
const { appendFile, cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } = require('node:fs/promises')
const { join, isAbsolute } = require('node:path')
const { tmpdir } = require('node:os')

const origin = 'new-world://app/'
const databases = new Set(['new-world-library', 'new-world-ai-providers'])
protocol.registerSchemesAsPrivileged([{ scheme: 'new-world', privileges: { standard: true, secure: true } }])

async function main() {
  const appData = app.getPath('appData')
  const location = await readFile(join(appData, 'NewWorld-location.json'), 'utf8')
    .then(JSON.parse, (error) => {
      if (error.code !== 'ENOENT') throw error
      return {}
    })
  if (location.pending) throw new Error('Finish the pending storage move in Electron, then close Electron and retry.')
  const profile = isAbsolute(location.current ?? '') ? location.current : join(appData, 'NewWorld')
  if (!(await lstat(profile)).isDirectory()) throw new Error('The existing Electron profile could not be found.')
  const target = join(profile, 'NewWorld-tauri-import')
  const marker = join(profile, 'NewWorld-tauri-profile.json')
  for (const file of [target, marker]) {
    if (await lstat(file).catch((error) => { if (error.code !== 'ENOENT') throw error })) {
      throw new Error('This profile already has a Tauri store or a staged migration.')
    }
  }

  const copy = await mkdtemp(join(tmpdir(), 'new-world-electron-'))
  let staging
  let window
  try {
    staging = await mkdtemp(join(profile, '.new-world-tauri-import-'))
    for (const name of ['IndexedDB', 'Local Storage']) {
      const source = join(profile, name)
      const info = await lstat(source).catch((error) => { if (error.code !== 'ENOENT') throw error })
      if (info && !info.isDirectory()) throw new Error('Invalid Chromium data directory.')
      if (info) await cp(source, join(copy, name), { recursive: true, filter: async (path) => {
        const entry = await lstat(path)
        if (entry.isSymbolicLink()) throw new Error('Chromium data contains a symbolic link.')
        return true
      } })
    }

    app.setPath('userData', copy)
    await app.whenReady()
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
    const snapshot = await window.webContents.executeJavaScript(`(${collect})(${JSON.stringify([...databases])})`)
    if (!snapshot.databases.some((db) => db.name === 'new-world-library')
      && (await lstat(join(profile, 'IndexedDB')).catch((error) => { if (error.code !== 'ENOENT') throw error }))) {
      throw new Error('The Chromium library could not be read. Verify the source profile and close Electron before retrying.')
    }
    await writeFile(join(staging, 'manifest.json'), JSON.stringify({ version: 1, ...snapshot }), { flag: 'wx', mode: 0o600 })
    await rename(staging, target)
    console.log(`Prepared ${snapshot.records} records for Tauri in ${target}`)
  } finally {
    window?.destroy()
    if (staging) await rm(staging, { recursive: true, force: true })
    await rm(copy, { recursive: true, force: true, maxRetries: 5 }).catch(() => {
      console.error('Could not remove the private temporary Electron profile:', copy)
    })
  }
}

void main().then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
})
