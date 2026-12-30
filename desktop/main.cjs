const { t, createLanguageStore, languagePackUrls } = require('./language.cjs')
const { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, protocol, safeStorage, screen, session, shell, Tray } = require('electron')
const { mkdirSync, readFileSync } = require('node:fs')
const { readFile, stat, writeFile } = require('node:fs/promises')
const { basename, dirname, extname, isAbsolute, join, relative, resolve } = require('node:path')
const { createMigrationExporter, migrationPage } = require('./migration-export.cjs')
const storageLocation = require('./storage-location.cjs')
const closeBehavior = require('./close-behavior.cjs')
const windowTheme = require('./window-theme.cjs')
const spelling = require('./spelling.cjs')
const backups = require('./backup.cjs')
const capture = require('./capture.cjs')
const { createWebPanes } = require('./web-pane.cjs')
const { loginItems, backgroundFlag } = require('./login-item.cjs')
const login = loginItems(app, process.platform)
const projectFiles = require('./project-files.cjs')
const { createAiStore } = require('./ai-store.cjs')
const { createAiBridge } = require('./ai-bridge.cjs')
const { installAiProvider } = require('./ai-provider.cjs')
const {
  isTrustedMainRenderer,
  isTrustedTaskNotification,
  isTrustedAppRenderer,
  isReadingRoute,
  isStorySettingsRoute,
  isTrustedSecondaryRenderer,
  shouldCancelClientConfirmations,
} = require('./ipc-guard.cjs')
const { createWindowsUpdater, launchTauriInstaller, UpdateError } = require('./windows-update.cjs')
const { createMacUpdater, MacUpdateError } = require('./macos-update.cjs')
const { createMacInstaller } = require('./macos-install.cjs')
const { releasePages, windowsReleaseList, mirrorLatest } = require('./windows-release.mjs')
const { findTauriTransition, isTauriDownloadUrl } = require('./release.mjs')
const { downloadDirectory } = require('./cleanup.cjs')
const { downloadVerified, installerRequest, matchesInstaller } = require('./update-download.cjs')
const { desktopFeedbackPlatform, feedbackLinks } = require('../shared/feedback.mjs')

const appId = 'com.littleboylinlin.newworld'
const appUrl = 'new-world://app/'
const policy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' https://dl.writenewworld.com https://api.github.com; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.wasm': 'application/wasm',
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'new-world', privileges: { standard: true, secure: true, supportFetchAPI: true } },
])

// Keep the IndexedDB origin stable across releases; the profile directory is configurable.
const testAppData = !app.isPackaged && process.env.NEW_WORLD_ELECTRON_TEST_APP_DATA
const appData = testAppData && isAbsolute(testAppData) ? testAppData : app.getPath('appData')
if (appData === testAppData) app.setPath('appData', appData)
const defaultProfile = join(appData, 'NewWorld')
let location
try {
  location = storageLocation.applyPending(appData, { programDir: dirname(process.execPath) })
} catch {
  dialog.showErrorBox('New World', '无法读取书库位置，请检查配置和磁盘连接后重试。\nCheck your library settings and disk connection before restarting.')
  process.exit(1)
}
const profile = location.current
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
if (process.platform === 'win32') app.setAppUserModelId(appId)
let behavior = closeBehavior.readBehavior(appData)
let theme = windowTheme.readTheme(appData)

async function serveApp(request) {
  try {
    const url = new URL(request.url)
    if (request.method !== 'GET' || url.host !== 'app' || url.username || url.password) return new Response(null, { status: 404 })
    if (url.href === migrationPage) return new Response('<!doctype html><meta charset="utf-8">', {
      headers: { 'Content-Type': types['.html'], 'Content-Security-Policy': "default-src 'none'" },
    })
    const pathname = decodeURIComponent(url.pathname)
    if (/[\\\0:]/.test(pathname)) return new Response(null, { status: 404 })
    const root = join(app.getAppPath(), 'dist')
    const file = resolve(root, pathname === '/' ? 'index.html' : `.${pathname}`)
    const within = relative(root, file)
    if (!within || within.startsWith('..') || isAbsolute(within)) return new Response(null, { status: 404 })
    return new Response(await readFile(file), { headers: {
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Content-Security-Policy': policy,
      'X-Content-Type-Options': 'nosniff',
    } })
  } catch {
    return new Response(null, { status: 404 })
  }
}

let exportMigration
let migrationStarted = false
let migrationFinalizing = false
let migrationFinalized = false
let tauriTransition
let tauriDownload
let desktopUpdater
let languages
let macInstaller
let maintenanceStarted = false
let desktopStarted = false
let aiStore
let aiBridge
let aiRendererReady = false
const aiPendingDispatches = new Map()

function fullAiState() {
  if (!aiStore || !aiBridge) return null
  return { ...aiStore.getPublicState(), bridge: aiBridge.getStatus() }
}

function trustedMainRenderer(event) {
  return isTrustedMainRenderer(event, { appUrl, mainWindow })
}

function trustedAppRenderer(event) {
  return isTrustedAppRenderer(event, { appUrl, mainWindow, captureWindow })
}

function trustedSecondaryRenderer(event) {
  return isTrustedSecondaryRenderer(event, appUrl, readingWindows)
    || trustedStoryRenderer(event)
}

function trustedStoryRenderer(event) {
  return isTrustedSecondaryRenderer(event, appUrl, allStoryWindows())
}

function rejectPendingAiDispatches(reason) {
  for (const [callId, entry] of Array.from(aiPendingDispatches.entries())) {
    clearTimeout(entry.timer)
    aiPendingDispatches.delete(callId)
    entry.resolve({ ok: false, statusCode: 503, code: 'renderer_unavailable', message: reason })
  }
}

function dispatchToRenderer(payload) {
  if (!mainWindow || mainWindow.isDestroyed() || !aiRendererReady) {
    return Promise.resolve({ ok: false, statusCode: 503, code: 'renderer_unavailable', message: 'New_World window is not ready.' })
  }
  const callId = require('node:crypto').randomUUID()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      aiPendingDispatches.delete(callId)
      resolve({ ok: false, statusCode: 504, code: 'dispatch_timeout', message: 'Renderer operation timed out.' })
    }, 15_000)
    aiPendingDispatches.set(callId, { resolve, timer })
    try {
      mainWindow.webContents.send('new-world:ai-dispatch', { callId, payload })
    } catch {
      clearTimeout(timer)
      aiPendingDispatches.delete(callId)
      resolve({ ok: false, statusCode: 503, code: 'renderer_unavailable', message: 'Failed to contact application window.' })
    }
  })
}

function languageNetworkFor(manifest, partition) {
  const network = session.fromPartition(partition)
  const allowedFiles = Object.values(manifest.packs).flatMap((pack) => languagePackUrls(manifest.version, pack.file))
  network.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (request, done) => {
    const url = new URL(request.url)
    done({ cancel: request.method !== 'GET' || url.protocol !== 'https:' || Boolean(url.username || url.password)
      || (Boolean(url.port) && url.port !== '443')
      || (!allowedFiles.includes(request.url) && url.hostname !== 'release-assets.githubusercontent.com') })
  })
  return network
}

ipcMain.on('new-world:ready', (event) => {
  if (trustedMainRenderer(event)) {
    aiRendererReady = true
    flushCommands()
    if (exportMigration && !migrationStarted) {
      migrationStarted = true
      void exportMigration().catch((error) => console.warn('New World migration export:', error.code || error.message))
    }
  }
  if (!trustedAppRenderer(event) || !languages || maintenanceStarted) return
  maintenanceStarted = true
  const token = process.env.NEW_WORLD_UPDATE_TOKEN
  delete process.env.NEW_WORLD_UPDATE_TOKEN
  void (async () => {
    await macInstaller?.finishBoot(app.getVersion(), token)
    await languages.cleanup()
    const cacheVersion = join(profile, 'NewWorld-cache-version')
    if (await readFile(cacheVersion, 'utf8').catch(() => '') !== app.getVersion()) {
      await session.defaultSession.clearCache()
      await session.defaultSession.clearCodeCaches({})
      await writeFile(cacheVersion, app.getVersion(), { mode: 0o600 })
    }
    if (process.env.NEW_WORLD_UPDATE_FAILED) {
      delete process.env.NEW_WORLD_UPDATE_FAILED
      void dialog.showMessageBox({ type: 'error', title: 'New World', message: t('macUpdate.restoredOldVersion') })
    }
  })().catch((error) => console.warn('New World startup cleanup:', error.code || error.message))
})

async function performUpdate(event, action) {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidUpdateRequest'))
  if (!desktopUpdater) return { ok: false, message: t(process.platform === 'darwin' ? 'macUpdate.installedAppRequired' : 'main.inAppUpdatesRequireAnInstalledWindowsX64') }
  try {
    const result = await action()
    return result === false ? { ok: true, canceled: true } : { ok: true }
  } catch (error) {
    return { ok: false, message: (error instanceof UpdateError || error instanceof MacUpdateError) ? t(error.message) : t('update.theUpdateFailedTryAgainLater') }
  }
}

ipcMain.handle('new-world:download-update', async (event, tag) => {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidUpdateRequest'))
  const report = (received, total, bytesPerSecond) => {
    if (!event.sender.isDestroyed()) event.sender.send('new-world:update-progress', { tag, received, total, bytesPerSecond })
  }
  const installer = tauriTransition?.installer
  if (!installer || installer.tag !== tag) return performUpdate(event, () => desktopUpdater.download(tag, report))
  if (tauriDownload?.running) return { ok: false, message: t('windowsUpdate.anotherUpdateIsInProgressPleaseWait') }
  tauriDownload = { running: true }
  try {
    const connection = (slot) => session.fromPartition(`new-world-tauri-installer-${slot}`)
    const request = installerRequest(connection(0), (url) => isTauriDownloadUrl(url, installer), connection)
    const directory = await downloadDirectory(join(appData, 'NewWorld-updates', 'tauri-transition'), tag)
    const path = join(directory, installer.name)
    await downloadVerified({ request, sources: [installer.mirror, installer.url], size: installer.size, sha256: installer.sha256, path, progress: report })
    tauriDownload = { installer, path }
    return { ok: true }
  } catch (error) {
    tauriDownload = undefined
    return { ok: false, message: t(error?.kind === 'invalid'
      ? 'windowsUpdate.theInstallerSizeOrSha256ChecksumDoes' : 'update.theUpdateFailedTryAgainLater') }
  }
})

ipcMain.handle('new-world:install-update', (event, tag) => performUpdate(event, async () => {
  if (exportMigration) await exportMigration({ final: true })
  else await session.defaultSession.flushStorageData()
  await desktopUpdater.install(tag)
  migrationFinalized = true
  setImmediate(() => app.quit())
}))

ipcMain.handle('new-world:tauri-transition', async (event) => {
  if (!trustedMainRenderer(event)) return null
  const network = session.fromPartition('new-world-tauri-transition')
  tauriTransition = await findTauriTransition((url, options) => network.fetch(url, options), app.getVersion(), process.platform, process.arch)
  return tauriTransition ?? null
})

ipcMain.handle('new-world:open-tauri-transition', async (event, tag) => {
  const download = tauriDownload
  const installer = download?.installer
  if (!trustedMainRenderer(event) || !exportMigration || download?.running || !installer || installer.tag !== tag
    || tauriTransition?.installer?.sha256 !== installer.sha256) return false
  download.running = true
  let plan
  try {
    if (!await matchesInstaller(download.path, installer.size, installer.sha256)) return false
    if (await macInstaller?.canReplace()) plan = await macInstaller.prepare(download.path, tag, { tauri: true })
    await exportMigration({ final: true })
    if (plan) await macInstaller.install(plan)
    else {
      const installedOnWindows = app.isPackaged && process.platform === 'win32'
      const launched = installedOnWindows && await launchTauriInstaller(download.path, dirname(app.getPath('exe')))
      if (!launched && await shell.openPath(download.path)) return false
    }
    migrationFinalized = true
    setImmediate(quitApp)
    return true
  } catch (error) {
    if (plan) await macInstaller.discard(plan).catch(() => {})
    console.warn('New World migration handoff:', error.message)
    return false
  } finally {
    download.running = false
  }
})

ipcMain.handle('new-world:save-pdf', async (event, name) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!trustedMainRenderer(event) || !window || typeof name !== 'string' || name.length > 130) throw new Error(t('main.invalidPdfFilename'))
  const filename = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || t('export.newWorldManuscript')
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    title: t('main.savePdf'), defaultPath: join(app.getPath('documents'), `${filename}.pdf`),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  })
  if (canceled || !filePath) return
  const data = await event.sender.printToPDF({ printBackground: false, preferCSSPageSize: true })
  await writeFile(filePath, data)
})

function scheduleRestart() {
  app.relaunch()
  setTimeout(async () => {
    try { await session.defaultSession.flushStorageData() } catch { /* storage may already be closed */ }
    app.exit(0)
  }, 400)
}

ipcMain.handle('new-world:get-storage-location', (event) => {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidStorageLocationRequest'))
  return { path: profile, defaultPath: defaultProfile, custom: profile !== defaultProfile }
})

ipcMain.handle('new-world:set-storage-location', async (event) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!trustedMainRenderer(event) || !window) throw new Error(t('main.invalidStorageLocationRequest'))
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: t('main.chooseALibraryStorageFolder'),
    defaultPath: app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
  })
  if (canceled || !filePaths[0]) return null
  const result = storageLocation.setLocation(appData, filePaths[0], { programDir: process.platform === 'darwin' ? resolve(app.getPath('exe'), '../../..') : resolve(app.getPath('exe'), '..') })
  if (result.error) throw new Error(t(result.error))
  scheduleRestart()
  return { path: result.to, custom: result.to !== defaultProfile, restart: true }
})

ipcMain.handle('new-world:reset-storage-location', (event) => {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidStorageLocationRequest'))
  const result = storageLocation.resetLocation(appData)
  if (result.error) throw new Error(t(result.error))
  if (result.unchanged) return null
  scheduleRestart()
  return { path: result.to, custom: false, restart: true }
})

ipcMain.handle('new-world:get-language', (event) => {
  if (!(trustedAppRenderer(event) || trustedSecondaryRenderer(event)) || !languages?.current) throw new Error('Invalid language request')
  return languages.current
})

ipcMain.handle('new-world:set-language', async (event, locale) => {
  if (!trustedMainRenderer(event) || !languages) throw new Error('Invalid language request')
  const pack = await languages.activate(locale)
  refreshMenus()
  return pack
})

ipcMain.handle('new-world:reload-language', (event) => {
  if (!trustedMainRenderer(event)) throw new Error('Invalid language request')
  setImmediate(() => { if (!event.sender.isDestroyed()) event.sender.reload() })
})

ipcMain.handle('new-world:get-close-behavior', (event) => {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidSettingsRequest'))
  return behavior
})

ipcMain.handle('new-world:set-close-behavior', (event, mode) => {
  if (!trustedMainRenderer(event) || !closeBehavior.isMode(mode)) throw new Error(t('closeBehavior.invalidCloseBehavior'))
  try {
    closeBehavior.writeBehavior(appData, mode)
  } catch {
    throw new Error(t('settings.settingsCouldNotBeSavedTryAgain'))
  }
  behavior = mode
  return behavior
})

ipcMain.handle('new-world:get-login-item', (event) => {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidSettingsRequest'))
  return login.get()
})
ipcMain.handle('new-world:set-login-item', (event, enabled) => {
  if (!trustedMainRenderer(event) || typeof enabled !== 'boolean') throw new Error(t('main.invalidSettingsRequest'))
  return login.set(enabled)
})

// The page reports its theme so the next window opens with the same background.
ipcMain.handle('new-world:set-window-theme', (event, next) => {
  if (!trustedMainRenderer(event) || !windowTheme.isTheme(next)) throw new Error(t('main.invalidSettingsRequest'))
  if (next !== theme) {
    try { windowTheme.writeTheme(appData, next) } catch (error) { console.warn('New World theme:', error.code || error.message) }
    theme = next
  }
  applyWindowTheme()
})

// Spelling dictionaries the writer adds from a file or a link, on top of the bundled English ones.
let dictionaryNetwork
let downloadingDictionary = false

function spellingState() {
  if (process.platform === 'darwin') return { supported: false, bundled: [], added: [] }
  return { supported: true, bundled: spelling.languages, added: spelling.addedLanguages(profile) }
}

function useDictionaries() {
  const local = session.defaultSession
  local.setSpellCheckerLanguages(spelling.activeLanguages(profile, local.availableSpellCheckerLanguages))
}

function dictionaryResult(added, error, insecure = false) {
  if (added.length) useDictionaries()
  return { state: spellingState(), added, ...(error ? { error } : {}), ...(insecure ? { insecure } : {}) }
}

function dictionaryError(error) {
  if (error instanceof spelling.DictionaryError) return error.code
  console.warn('New World dictionary:', error.code || error.message)
  return 'download'
}

ipcMain.handle('new-world:spelling-state', (event) => {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidSettingsRequest'))
  return spellingState()
})

ipcMain.handle('new-world:spelling-import', async (event) => {
  if (!trustedMainRenderer(event) || process.platform === 'darwin') throw new Error(t('main.invalidSettingsRequest'))
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: t('spelling.importTitle'), properties: ['openFile', 'multiSelections'],
    filters: [{ name: t('spelling.dictionaryFiles'), extensions: ['bdic'] }],
  })
  const added = []
  if (picked.canceled) return dictionaryResult(added)
  for (const path of picked.filePaths) {
    try {
      if ((await stat(path)).size > spelling.maxBytes) throw new spelling.DictionaryError('size')
      added.push(spelling.addDictionary(profile, basename(path), await readFile(path)))
    } catch (error) {
      return dictionaryResult(added, dictionaryError(error))
    }
  }
  return dictionaryResult(added)
})

ipcMain.handle('new-world:spelling-download', async (event, link) => {
  if (!trustedMainRenderer(event) || process.platform === 'darwin' || typeof link !== 'string' || link.length > 2048) {
    throw new Error(t('main.invalidSettingsRequest'))
  }
  if (downloadingDictionary) return dictionaryResult([], 'busy')
  downloadingDictionary = true
  try {
    const { url, name } = spelling.downloadName(link.trim())
    if (!dictionaryNetwork) {
      // A separate session that only lets through the download the writer asked for.
      dictionaryNetwork = session.fromPartition('new-world-dictionaries')
      dictionaryNetwork.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (request, done) => {
        const target = new URL(request.url)
        // The link itself must be https; some download servers redirect to plain http.
        done({ cancel: !downloadingDictionary || request.method !== 'GET' || !['https:', 'http:'].includes(target.protocol)
          || Boolean(target.username || target.password) })
      })
    }
    const response = await dictionaryNetwork.fetch(url, {
      redirect: 'follow', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) throw new spelling.DictionaryError('download')
    if (Number(response.headers.get('content-length') || 0) > spelling.maxBytes) throw new spelling.DictionaryError('size')
    const bytes = Buffer.from(await response.arrayBuffer())
    const insecure = Boolean(response.url) && new URL(response.url).protocol === 'http:'
    return dictionaryResult([spelling.addDictionary(profile, name, bytes)], undefined, insecure)
  } catch (error) {
    return dictionaryResult([], dictionaryError(error))
  } finally {
    downloadingDictionary = false
  }
})

ipcMain.handle('new-world:spelling-remove', async (event, language) => {
  if (!trustedMainRenderer(event) || process.platform === 'darwin' || typeof language !== 'string') throw new Error(t('main.invalidSettingsRequest'))
  spelling.removeDictionary(profile, language)
  // Chromium lets go of the file once the language is no longer used; Windows keeps it locked until then.
  useDictionaries()
  for (let attempt = 0; attempt < 20 && spelling.deletePendingRemovals(profile).includes(language); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return spellingState()
})

// Library backups: the page builds each backup file; the main process keeps the settings, the
// password (encrypted with the system keychain) and writes the files into the chosen folder.
const maxBackupBytes = 2 * 1024 * 1024 * 1024

function checkedBackupSettings() {
  try { return backups.readConfig(appData, { requireValid: true }) }
  catch { throw new Error(t('backup.settingsUnreadable')) }
}

function backupState() {
  const config = checkedBackupSettings()
  const documents = app.getPath('documents')
  const folder = backups.folderOf(config, documents)
  const excess = (kind) => {
    try { return backups.excessBackups(folder, kind, config.retention[kind]).length }
    catch { return 0 } // The stored location can still be changed if a drive became unavailable.
  }
  return {
    frequency: config.frequency, folder, defaultFolder: backups.defaultFolder(documents),
    writeToken: backups.writeToken(folder, config),
    custom: Boolean(config.folder), encrypt: config.encrypt, lastAutomatic: config.lastAutomatic,
    retention: config.retention,
    excess: Object.fromEntries(backups.managedKinds.map((kind) => [kind, excess(kind)])),
    // Asking the macOS keychain can show a prompt, so only Linux, where it may be missing, is checked up front.
    due: backups.due(config), canEncrypt: process.platform !== 'linux' || safeStorage.isEncryptionAvailable(),
  }
}

function updateBackups(change) {
  backups.writeConfig(appData, { ...checkedBackupSettings(), ...change })
  return backupState()
}

function backupRequest(event) {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidSettingsRequest'))
}

ipcMain.handle('new-world:backup-state', (event) => {
  backupRequest(event)
  return backupState()
})

ipcMain.handle('new-world:backup-set-frequency', (event, frequency) => {
  backupRequest(event)
  if (!backups.frequencies.includes(frequency)) throw new Error(t('main.invalidSettingsRequest'))
  return updateBackups({ frequency })
})

ipcMain.handle('new-world:backup-retention-plan', (event, kind, limit) => {
  backupRequest(event)
  if (!backups.validRetention(kind, limit)) throw new Error(t('main.invalidSettingsRequest'))
  const folder = backups.folderOf(checkedBackupSettings(), app.getPath('documents'))
  const { files, token } = backups.retentionPlan(folder, kind, limit)
  return { files, token }
})

ipcMain.handle('new-world:backup-retention-apply', (event, kind, limit, token) => {
  backupRequest(event)
  if (!backups.validRetention(kind, limit) || typeof token !== 'string') throw new Error(t('main.invalidSettingsRequest'))
  const config = checkedBackupSettings()
  const folder = backups.folderOf(config, app.getPath('documents'))
  if (!backups.pruneConfirmed(folder, kind, limit, token)) throw new Error(t('backup.retentionChanged'))
  return updateBackups({ retention: { ...config.retention, [kind]: limit } })
})

ipcMain.handle('new-world:backup-choose-folder', async (event) => {
  backupRequest(event)
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: t('backup.chooseFolderTitle'), defaultPath: backupState().folder, properties: ['openDirectory', 'createDirectory'],
  })
  if (picked.canceled || !picked.filePaths[0]) return null
  return updateBackups({ folder: picked.filePaths[0] })
})

ipcMain.handle('new-world:backup-reset-folder', (event) => {
  backupRequest(event)
  return updateBackups({ folder: null })
})

ipcMain.handle('new-world:backup-set-encryption', (event, password) => {
  backupRequest(event)
  if (password === null) return updateBackups({ encrypt: false, password: null })
  if (typeof password !== 'string' || !password || password.length > 256) throw new Error(t('main.invalidSettingsRequest'))
  if (!safeStorage.isEncryptionAvailable()) throw new Error(t('backup.keychainUnavailable'))
  return updateBackups({ encrypt: true, password: safeStorage.encryptString(password).toString('base64') })
})

ipcMain.handle('new-world:backup-password', (event) => {
  backupRequest(event)
  const config = checkedBackupSettings()
  if (!config.encrypt || !config.password) return null
  return safeStorage.decryptString(Buffer.from(config.password, 'base64'))
})

ipcMain.handle('new-world:backup-save', (event, name, bytes, checked, writeToken, rotate) => {
  backupRequest(event)
  if (typeof name !== 'string' || !(bytes instanceof Uint8Array) || bytes.length > maxBackupBytes) throw new Error(t('main.invalidSettingsRequest'))
  const config = checkedBackupSettings()
  const folder = backups.folderOf(config, app.getPath('documents'))
  if (checked === true && writeToken !== backups.writeToken(folder, config)) throw new Error(t('backup.destinationChanged'))
  const path = backups.saveBackup(folder, name, bytes, config.retention, (oldest, digest) => {
    // An empty before-restore ZIP is a real, verified write but must never
    // authorize pruning or serve as the retained evidence of a good copy.
    if (checked !== true || rotate === false) return false
    if (backups.backupKind(name) === 'auto-backup') {
      backups.writeConfig(appData, { ...config, lastAutomatic: Date.now() })
    }
    try { return backups.recordCheckedBackup(appData, folder, name, oldest, digest) }
    catch { return false } // Losing the journal must only disable automatic deletion.
  })
  return { path, state: backupState() }
})

ipcMain.handle('new-world:backup-open', async (event) => {
  backupRequest(event)
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: t('backup.openTitle'), defaultPath: backupState().folder, properties: ['openFile'],
    filters: [{ name: t('backup.files'), extensions: ['zip'] }],
  })
  const path = picked.filePaths[0]
  if (picked.canceled || !path) return null
  const input = await stat(path)
  backups.protectRestoreSource(input)
  if (input.size > maxBackupBytes) throw new Error(t('backup.tooLarge'))
  return { name: basename(path), bytes: await readFile(path) }
})

ipcMain.handle('new-world:backup-show-folder', async (event) => {
  backupRequest(event)
  const folder = backupState().folder
  mkdirSync(folder, { recursive: true })
  const problem = await shell.openPath(folder)
  if (problem) throw new Error(problem)
})

// Only tokens issued by the OS open event can be read by the main renderer.
const pendingProjectPaths = new Map()
function queueProjects(paths) {
  for (const path of paths) {
    if ([...pendingProjectPaths.values()].includes(path) || pendingProjectPaths.size >= 8) continue
    const token = require('node:crypto').randomUUID()
    pendingProjectPaths.set(token, path)
    if (desktopStarted) command({ type: 'project', token })
    else pendingCommands.push({ type: 'project', token })
  }
}
ipcMain.handle('new-world:project-read', async (event, token) => {
  if (!trustedMainRenderer(event) || typeof token !== 'string' || !pendingProjectPaths.has(token)) throw new Error('Invalid project request')
  const path = pendingProjectPaths.get(token)
  pendingProjectPaths.delete(token)
  return projectFiles.readProjectFile(path)
})
ipcMain.handle('new-world:project-open', async (event) => {
  if (!trustedMainRenderer(event)) throw new Error('Invalid project request')
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: t('project.import'), properties: ['openFile'], filters: [{ name: 'New_World', extensions: ['newworld'] }],
  })
  return picked.canceled || !picked.filePaths[0] ? null : projectFiles.readProjectFile(picked.filePaths[0])
})
ipcMain.handle('new-world:project-save', async (event, name, bytes) => {
  // The story settings window of a work can export that work too.
  const storyWindow = isTrustedSecondaryRenderer(event, appUrl, allStoryWindows()) ? BrowserWindow.fromWebContents(event.sender) : null
  if ((!trustedMainRenderer(event) && !storyWindow) || typeof name !== 'string' || name.length > 255
    || !(bytes instanceof Uint8Array) || bytes.byteLength > projectFiles.maxBytes) throw new Error('Invalid project export')
  const filename = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'New_World.newworld'
  const picked = await dialog.showSaveDialog(storyWindow ?? mainWindow, {
    title: t('project.export'), defaultPath: join(app.getPath('documents'), filename),
    filters: [{ name: 'New_World', extensions: ['newworld'] }],
  })
  if (picked.canceled || !picked.filePath) return false
  try {
    return await projectFiles.saveProjectFile(picked.filePath, bytes, undefined, async (path) => {
      const { response } = await dialog.showMessageBox(storyWindow ?? mainWindow, {
        type: 'warning', message: t('webFolder.replaceTitle'),
        detail: path + '\n\n' + t('project.replaceNativeHelp'),
        buttons: [t('common.cancel'), t('webFolder.replaceAction')], defaultId: 0, cancelId: 0,
      })
      return response === 1
    })
  } catch (error) {
    if (error.code === 'PROJECT_CHANGED') throw new Error(t('webFolder.destinationChanged'))
    throw error
  }
})

function windowBackground() {
  return windowTheme.backgroundColor(theme, nativeTheme.shouldUseDarkColors)
}

function applyWindowTheme() {
  nativeTheme.themeSource = windowTheme.themeSource(theme)
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowBackground())
}

// Quick notes: a global shortcut opens a small window that writes straight into the library.
const captureShortcut = capture.createShortcutRegistration(appData, globalShortcut, openCapture)
let captureWindow
let recentWorks = []
let pendingCommands = []

const quickNoteFlag = '--quick-note'
let pendingCapture = process.argv.includes(quickNoteFlag)
let requestedMainWindow = false

function openCapture() {
  if (!captureWindow || captureWindow.isDestroyed()) {
    captureWindow = new BrowserWindow({
      width: 520, height: 390, show: false, frame: false, resizable: false, minimizable: false, maximizable: false,
      fullscreenable: false, alwaysOnTop: true, skipTaskbar: true, backgroundColor: windowBackground(),
      icon: join(__dirname, 'icon.png'),
      webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true },
    })
    harden(captureWindow.webContents, captureWindow, false)
    // Like a spotlight panel, it steps aside when another window takes the focus; the text stays.
    captureWindow.on('blur', () => { if (captureWindow && !captureWindow.isDestroyed()) captureWindow.hide() })
    captureWindow.on('closed', () => { captureWindow = undefined })
    void captureWindow.loadURL(`${appUrl}#/capture`).catch(() => {})
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const [width, height] = captureWindow.getSize()
  captureWindow.setPosition(Math.round(area.x + (area.width - width) / 2), Math.round(area.y + area.height * 0.28))
  // On a Mac the shortcut fires while another app is in front; the panel has to take the focus.
  if (process.platform === 'darwin') app.focus({ steal: true })
  captureWindow.show()
  captureWindow.focus()
  captureWindow.webContents.send('new-world:capture-shown')
}

// Web panes: private web pages placed over their pane in the main window (see web-pane.cjs).
const webPanes = createWebPanes({
  electron: require('electron'),
  window: () => mainWindow,
  send: (state) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('new-world:web-state', state) },
  command: (entry) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('new-world:web-keep', entry) },
  t: (key, values) => t(key, values),
})
const webActions = new Set(['create', 'navigate', 'back', 'forward', 'reload', 'stop', 'place', 'capture', 'selection', 'pageText', 'keep', 'focus', 'openOutside', 'state', 'close'])

ipcMain.handle('new-world:web', (event, action, id, ...args) => {
  if (!trustedMainRenderer(event) || !webActions.has(action)) throw new Error(t('main.invalidSettingsRequest'))
  return webPanes[action](id, ...args)
})

// Reading windows: one chapter or original file each, read-only, opened from the editor's split view.
const readingWindows = new Set()

ipcMain.handle('new-world:open-reading-window', (event, hash) => {
  if (!trustedMainRenderer(event) || !isReadingRoute(hash)) throw new Error(t('main.invalidSettingsRequest'))
  const [x, y] = mainWindow.getPosition()
  const offset = 36 * (readingWindows.size + 1)
  const reading = new BrowserWindow({
    width: 760, height: 820, minWidth: 360, minHeight: 320, x: x + offset, y: y + offset,
    backgroundColor: windowBackground(), icon: join(__dirname, 'icon.png'),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  })
  if (process.platform !== 'darwin') reading.setMenuBarVisibility(false)
  harden(reading.webContents, reading, false)
  readingWindows.add(reading)
  reading.on('closed', () => readingWindows.delete(reading))
  void reading.loadURL(`${appUrl}${hash}`).catch(() => {})
})

/** Runs a page command in the main window, opening it first when needed. */
function command(value, show = true) {
  if (show || !mainWindow) showWindow()
  if (mainWindow && aiRendererReady) mainWindow.webContents.send('new-world:command', value)
  else pendingCommands.push(value)
}

function flushCommands() {
  const queued = pendingCommands
  pendingCommands = []
  for (const value of queued) mainWindow?.webContents.send('new-world:command', value)
}

function trayMenu() {
  const { shortcut, registered } = captureShortcut.state()
  return Menu.buildFromTemplate(capture.trayTemplate({
    t, shortcut: registered ? shortcut : 'off', recent: recentWorks, capture: openCapture, command,
    showFolder: () => {
      const folder = backups.folderOf(backups.readConfig(appData), app.getPath('documents'))
      try { mkdirSync(folder, { recursive: true }) } catch { /* shell reports a missing folder */ }
      void shell.openPath(folder)
    },
    settings: () => { showWindow(); mainWindow?.webContents.send('new-world:open-settings') },
    show: showWindow, quit: quitApp,
  }))
}

// Independent windows on a work, in the library's existing profile and origin. A work can have several;
// each list is ordered by last use, so the editor brings back the one used most recently.
const storyWindows = new Map()
const allStoryWindows = () => [...storyWindows.values()].flat()

async function createStoryWindow(key, hash) {
  const window = new BrowserWindow({
    width: 1060, height: 760, minWidth: 420, minHeight: 420, title: t('story.title'),
    backgroundColor: windowBackground(), icon: join(__dirname, 'icon.png'),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true },
  })
  if (process.platform !== 'darwin') window.setMenuBarVisibility(false)
  harden(window.webContents, window, false)
  storyWindows.set(key, [...(storyWindows.get(key) ?? []), window])
  window.on('focus', () => {
    const list = (storyWindows.get(key) ?? []).filter((item) => item !== window)
    storyWindows.set(key, [...list, window])
  })
  window.on('closed', () => {
    const list = (storyWindows.get(key) ?? []).filter((item) => item !== window)
    if (list.length) storyWindows.set(key, list)
    else storyWindows.delete(key)
  })
  try {
    await window.loadURL(`${appUrl}${hash}`)
  } catch (error) {
    if (!window.isDestroyed()) window.destroy()
    throw error
  }
}

ipcMain.handle('new-world:open-story-settings', async (event, hash) => {
  if (!trustedMainRenderer(event) || !isStorySettingsRoute(hash)) throw new Error(t('main.invalidSettingsRequest'))
  const key = hash.split('?')[0]
  const open = (storyWindows.get(key) ?? []).filter((window) => !window.isDestroyed())
  const existing = open.at(-1)
  if (existing) {
    // Every window on the work learns the editor's chapter; the one used last comes to the front.
    for (const window of open) {
      const context = window === existing ? hash : hash.replace(/[?&]card=[^&]+$/, '')
      const update = () => { if (!window.isDestroyed()) window.webContents.send('new-world:story-context', context) }
      if (window.webContents.isLoadingMainFrame()) window.webContents.once('did-finish-load', update)
      else update()
    }
    if (existing.isMinimized()) existing.restore()
    existing.focus()
    return
  }
  await createStoryWindow(key, hash)
})

ipcMain.handle('new-world:new-story-window', async (event, hash) => {
  const sender = BrowserWindow.fromWebContents(event.sender)
  const key = typeof hash === 'string' ? hash.split('?')[0] : ''
  if (!isTrustedSecondaryRenderer(event, appUrl, allStoryWindows()) || !isStorySettingsRoute(hash) || !(storyWindows.get(key) ?? []).includes(sender)) {
    throw new Error(t('main.invalidSettingsRequest'))
  }
  await createStoryWindow(key, hash)
})

ipcMain.handle('new-world:story-editor', (event, hash) => {
  if (!trustedStoryRenderer(event) || typeof hash !== 'string') throw new Error(t('main.invalidSettingsRequest'))
  if (hash !== '#/settings/ai') {
    const sender = BrowserWindow.fromWebContents(event.sender)
    const scope = [...storyWindows].find(([, windows]) => windows.includes(sender))?.[0].split('/')
    const target = /^#\/(original|reference)\/([0-9a-f-]{36})\/(original|[0-9a-f-]{36})\?storyJump=[0-9a-f-]{36}$/.exec(hash)
    if (!target || !scope || target[1] !== scope[2] || (target[2] !== scope[3] && target[3] !== 'original')) {
      throw new Error(t('main.invalidSettingsRequest'))
    }
  }
  command({ type: 'open', hash })
})

ipcMain.handle('new-world:capture-state', (event) => {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidSettingsRequest'))
  return captureShortcut.state()
})

ipcMain.handle('new-world:set-capture-shortcut', (event, shortcut) => {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidSettingsRequest'))
  const result = captureShortcut.change(shortcut)
  if (result.ok) refreshMenus()
  return result
})

ipcMain.handle('new-world:hide-capture', (event) => {
  if (!trustedAppRenderer(event)) throw new Error(t('main.invalidSettingsRequest'))
  if (captureWindow && !captureWindow.isDestroyed()) captureWindow.hide()
})

ipcMain.handle('new-world:set-recent-works', (event, works) => {
  if (!trustedMainRenderer(event)) throw new Error(t('main.invalidSettingsRequest'))
  recentWorks = capture.recentWorks(works)
  if (tray) tray.setContextMenu(trayMenu())
})

/** The same safeguards for every window: no navigation, no new windows, the text right-click menu. */
function harden(contents, window, ideas) {
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('context-menu', (_event, params) => {
    const template = capture.contextTemplate(params, {
      t,
      replace: (word) => contents.replaceMisspelling(word),
      learn: (word) => contents.session.addWordToSpellCheckerDictionary(word),
      saveIdea: ideas ? (text) => contents.send('new-world:command', { type: 'idea', text }) : undefined,
    })
    if (template && !window.isDestroyed()) Menu.buildFromTemplate(template).popup({ window })
  })
  contents.setWindowOpenHandler(({ url }) => {
    const isReleasePage = url.startsWith(releasePages + 'tag/') && /^v?[a-zA-Z0-9.%+\-]+$/.test(url.slice((releasePages + 'tag/').length))
    // Match the feedback links built from the running app's version, platform, and language.
    const platform = desktopFeedbackPlatform(process.platform) ?? t('feedback.platformDesktop')
    const feedback = feedbackLinks(`v${app.getVersion()}`, platform, t)
    if (isReleasePage || url === feedback.bug || url === feedback.feature || url === feedback.email) {
      void shell.openExternal(url).catch(() => {})
    }
    return { action: 'deny' }
  })
}

let mainWindow
let closing = false
let forceQuit = false
let tray

function showWindow() {
  if (process.platform === 'darwin' && !app.dock.isVisible()) void app.dock.show()
  if (!mainWindow) {
    void openWindow().catch(() => {})
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  if (!mainWindow.isVisible()) {
    mainWindow.setSkipTaskbar(false)
    mainWindow.show()
  }
  mainWindow.focus()
}

function quitApp() {
  forceQuit = true
  app.quit()
}

function createTray() {
  const image = nativeImage.createFromPath(join(__dirname, 'tray.png'))
  tray = new Tray(process.platform === 'darwin' ? image.resize({ width: 18, height: 18 }) : image)
  tray.setToolTip('New World')
  tray.setContextMenu(trayMenu())
  tray.on('click', showWindow)
}

function refreshMenus() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ label: 'New World', submenu: [
      { role: 'about', label: t('macMenu.about') },
      { type: 'separator' },
      { label: t('settings.title'), accelerator: 'Cmd+,', click: () => { showWindow(); mainWindow?.webContents.send('new-world:open-settings') } },
      { type: 'separator' },
      { role: 'hide', label: t('macMenu.hide') },
      { role: 'hideOthers', label: t('macMenu.hideOthers') },
      { role: 'unhide', label: t('macMenu.showAll') },
      { type: 'separator' },
      { label: t('macMenu.quit'), accelerator: 'Cmd+Q', click: quitApp },
    ] }] : []),
    { label: t('main.edit'), submenu: [
      ...(process.platform === 'darwin' ? [{ role: 'undo', label: t('editor.undo') }, { role: 'redo', label: t('editor.redo') }, { type: 'separator' }] : []),
      { role: 'cut', label: t('main.cut') }, { role: 'copy', label: t('main.copy') },
      { role: 'paste', label: t('main.paste') }, { role: 'selectAll', label: t('common.selectAll') },
    ] },
    { label: t('main.view'), submenu: [
      { role: 'zoomIn', label: t('main.zoomIn') }, { role: 'zoomOut', label: t('main.zoomOut') },
      { role: 'resetZoom', label: t('main.resetZoom') }, { role: 'togglefullscreen', label: t('main.fullScreen') },
    ] },
  ]))
  if (tray) tray.setContextMenu(trayMenu())
  // The right-click list of the taskbar icon on Windows, and the Dock menu on a Mac.
  if (process.platform === 'win32') {
    app.setUserTasks([{
      program: process.execPath, arguments: app.isPackaged ? quickNoteFlag : `"${app.getAppPath()}" ${quickNoteFlag}`,
      iconPath: process.execPath, iconIndex: 0, title: t('capture.title'), description: t('ideas.shortcutHint'),
    }])
  } else if (process.platform === 'darwin' && app.dock) {
    app.dock.setMenu(Menu.buildFromTemplate([
      { label: t('capture.title'), click: openCapture },
      { label: t('shelf.newNovel'), click: () => command({ type: 'new-novel' }) },
      { label: t('ideas.title'), click: () => command({ type: 'ideas' }) },
    ]))
  }
}

// `intro` is set only for the first visible window of a launch: the page then plays its opening animation.
function openWindow(visible = true, intro = false) {
  nativeTheme.themeSource = windowTheme.themeSource(theme)
  mainWindow = new BrowserWindow({
    show: visible, skipTaskbar: !visible,
    width: 1220, height: 850, minWidth: 480, minHeight: 420,
    backgroundColor: windowBackground(),
    icon: join(__dirname, 'icon.png'),
    // The app header is the title bar. macOS keeps its native traffic lights; Windows draws its own
    // window buttons in the header so they carry no system hover tooltip.
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 16 } } : {}),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true,
    },
  })
  // The menu stays registered for its shortcuts but is never shown.
  if (process.platform !== 'darwin') mainWindow.setMenuBarVisibility(false)
  const contents = mainWindow.webContents
  harden(contents, mainWindow, true)
  contents.on('will-prevent-unload', () => {
    if (closing) return
    closing = true
    contents.send('new-world:save-before-close')
  })
  mainWindow.on('close', (event) => {
    if (closeBehavior.closeAction(behavior, { forceQuit }) !== 'background') return
    event.preventDefault()
    mainWindow.hide()
  })
  mainWindow.on('closed', () => {
    mainWindow = undefined
    closing = false
    aiRendererReady = false
    rejectPendingAiDispatches('Application window closed.')
    // A hidden quick note window must not keep the app running once the main window is gone.
    if (captureWindow && !captureWindow.isDestroyed()) captureWindow.destroy()
    for (const reading of readingWindows) if (!reading.isDestroyed()) reading.destroy()
    for (const window of allStoryWindows()) if (!window.isDestroyed()) window.destroy()
    void webPanes.closeAll()
  })
  contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      // The page that placed the web panes is going away; so do they.
      void webPanes.closeAll()
      aiRendererReady = false
      rejectPendingAiDispatches('Application window reloaded.')
    }
  })
  if (process.platform !== 'darwin') {
    const reportMaximized = () => { if (!contents.isDestroyed()) contents.send('new-world:window-maximized', mainWindow.isMaximized()) }
    mainWindow.on('maximize', reportMaximized)
    mainWindow.on('unmaximize', reportMaximized)
  }
  // Full screen (F11, or the green button on a Mac) hides the system's window buttons; the header follows.
  const shown = mainWindow
  const reportFullScreen = () => { if (!contents.isDestroyed()) contents.send('new-world:window-fullscreen', shown.isFullScreen()) }
  mainWindow.on('enter-full-screen', reportFullScreen)
  mainWindow.on('leave-full-screen', reportFullScreen)
  return mainWindow.loadURL(intro ? `${appUrl}?intro` : appUrl)
}

// The custom Windows caption buttons. Close goes through the same save-before-close flow as the native button.
function windowControl(event, action) {
  if (!trustedMainRenderer(event)) return
  action(mainWindow)
}

ipcMain.on('new-world:window-minimize', (event) => windowControl(event, (window) => window.minimize()))
ipcMain.on('new-world:window-maximize', (event) => windowControl(event, (window) => {
  if (window.isMaximized()) window.unmaximize()
  else window.maximize()
}))
ipcMain.on('new-world:window-close', (event) => windowControl(event, (window) => window.close()))
ipcMain.handle('new-world:window-is-maximized', (event) => (
  trustedMainRenderer(event) ? mainWindow.isMaximized() : false
))
ipcMain.on('new-world:window-exit-fullscreen', (event) => windowControl(event, (window) => window.setFullScreen(false)))
ipcMain.handle('new-world:window-is-fullscreen', (event) => (
  trustedMainRenderer(event) ? mainWindow.isFullScreen() : false
))

ipcMain.on('new-world:close-result', (event, saved) => {
  if (!closing || !trustedMainRenderer(event)) return
  closing = false
  if (saved === true) mainWindow.close()
})

ipcMain.on('new-world:ai-dispatch-result', (event, data) => {
  if (!trustedMainRenderer(event) || !data || typeof data.callId !== 'string') return
  const entry = aiPendingDispatches.get(data.callId)
  if (!entry) return
  clearTimeout(entry.timer)
  aiPendingDispatches.delete(data.callId)
  entry.resolve(data.result)
})

ipcMain.handle('new-world:ai-state', (event) => {
  if (!trustedMainRenderer(event)) return null
  return fullAiState()
})

ipcMain.handle('new-world:ai-set-enabled', async (event, enabled) => {
  if (!trustedMainRenderer(event) || !aiStore || !aiBridge) return null
  aiStore.setEnabled(enabled === true)
  await aiBridge.sync()
  return fullAiState()
})

ipcMain.handle('new-world:ai-set-port', async (event, port) => {
  if (!trustedMainRenderer(event) || !aiStore || !aiBridge) return null
  aiStore.setPort(port)
  await aiBridge.sync()
  return fullAiState()
})

ipcMain.handle('new-world:ai-create-client', (event, input) => {
  if (!trustedMainRenderer(event) || !aiStore) return null
  const created = aiStore.createClient(input)
  return { state: fullAiState(), client: created.client, token: created.token }
})

ipcMain.handle('new-world:ai-update-client', (event, id, patch) => {
  if (!trustedMainRenderer(event) || !aiStore || !aiBridge) return null
  const previousClient = aiStore.getClientById(id)
  const updated = aiStore.updateClient(id, patch)
  if (shouldCancelClientConfirmations(previousClient, updated.client)) {
    aiBridge.cancelClientPending(id, 'client_updated')
  }
  return { state: fullAiState(), client: updated.client }
})

ipcMain.handle('new-world:ai-rotate-token', (event, id) => {
  if (!trustedMainRenderer(event) || !aiStore) return null
  const rotated = aiStore.rotateClientToken(id)
  return { state: fullAiState(), client: rotated.client, token: rotated.token }
})

ipcMain.handle('new-world:ai-delete-client', (event, id) => {
  if (!trustedMainRenderer(event) || !aiStore || !aiBridge) return null
  aiBridge.cancelClientPending(id, 'client_deleted')
  aiStore.deleteClient(id)
  return fullAiState()
})

ipcMain.handle('new-world:ai-list-audit', (event, limit) => {
  if (!trustedMainRenderer(event) || !aiStore) return []
  return aiStore.listAudit(limit)
})

ipcMain.handle('new-world:ai-clear-audit', (event) => {
  if (!trustedMainRenderer(event) || !aiStore) return []
  return aiStore.clearAudit()
})

ipcMain.handle('new-world:ai-confirm-decision', async (event, data) => {
  if (!trustedMainRenderer(event) || !aiBridge || !data) return { ok: false, status: 'unauthorized' }
  return aiBridge.handleConfirmDecision({
    confirmationId: data.confirmationId,
    approved: data.approved === true,
  })
})

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // Starting New World again shows the open window; the taskbar's quick note task opens the note window.
  app.on('second-instance', (_event, argv, cwd) => {
    if (argv.includes(backgroundFlag)) return
    queueProjects(projectFiles.projectPaths(argv, cwd))
    if (argv.includes(quickNoteFlag)) {
      if (desktopStarted) openCapture()
      else pendingCapture = true
    } else if (desktopStarted) showWindow()
    else requestedMainWindow = true
  })
  // macOS delivers open-file before ready as well as to an already-running app.
  app.on('open-file', (event, path) => { event.preventDefault(); queueProjects(projectFiles.projectPaths([path])) })
  queueProjects(projectFiles.projectPaths(process.argv))
  app.on('activate', () => { if (desktopStarted && !forceQuit) showWindow() })
  let webCleared = false
  app.on('before-quit', (event) => {
    forceQuit = true
    void aiBridge?.stop()
    // Empty every private web session before the app goes.
    if (!webCleared && webPanes.size()) {
      event.preventDefault()
      void webPanes.closeAll().finally(() => { webCleared = true; app.quit() })
    }
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', (event) => {
    globalShortcut.unregisterAll()
    void aiBridge?.stop()
    if (!migrationStarted || migrationFinalized) return
    event.preventDefault()
    if (migrationFinalizing) return
    migrationFinalizing = true
    void exportMigration({ final: true }).catch((error) => {
      console.warn('New World final migration export:', error.code || error.message)
      dialog.showErrorBox('New World', '未能导出最新书库。请检查磁盘空间和写入权限，重新打开过渡版并正常退出后再升级。\nThe latest library export failed. Check disk space and permissions, then reopen and quit the bridge version before upgrading.')
    }).finally(() => { migrationFinalized = true; app.quit() })
  })
  app.whenReady().then(async () => {
    nativeTheme.on('updated', () => {
      if (theme === 'system' && mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowBackground())
    })
    const local = session.defaultSession
    // Task reminders are opt-in in the app. Other renderer permissions remain denied.
    const taskNotification = (contents, permission, details) => isTrustedTaskNotification(contents, permission, details, { appUrl, mainWindow })
    local.setPermissionRequestHandler((contents, permission, allow, details) => allow(taskNotification(contents, permission, details)))
    local.setPermissionCheckHandler((contents, permission, _origin, details) => taskNotification(contents, permission, details))
    if (process.platform !== 'darwin') {
      try {
        spelling.installDictionaries(profile)
        useDictionaries()
      } catch (error) {
        console.warn('New World spelling:', error.code || error.message)
      }
    }
    local.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (request, done) => {
      done({ cancel: request.method !== 'GET' || (request.url !== windowsReleaseList && request.url !== mirrorLatest) })
    })
    // Each block worker has its own connection pool, including when the CDN uses HTTP/2.
    const updateConnection = (slot = 0) => session.fromPartition(slot ? `new-world-update-${slot}` : 'new-world-update')
    if (app.isPackaged && process.platform === 'win32' && process.arch === 'x64') {
      desktopUpdater = createWindowsUpdater({
        network: updateConnection(), connection: updateConnection,
        cache: join(app.getPath('temp'), 'New World Updates'),
        installDir: dirname(app.getPath('exe')),
        version: app.getVersion(),
      })
    }
    if (app.isPackaged && process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch)) {
      const cache = join(appData, 'NewWorld-updates', 'macos')
      macInstaller = createMacInstaller({
        bundle: resolve(app.getPath('exe'), '../../..'), cache, arch: process.arch,
        prepareLanguage: async (manifest) => {
          const network = languageNetworkFor(manifest, 'new-world-update-language')
          const store = await createLanguageStore({ root: join(appData, 'NewWorld-languages'), manifest, request: (url, options) => network.fetch(url, options) })
          await store.prepare(languages.current.locale)
        },
      })
      desktopUpdater = await createMacUpdater({
        network: updateConnection(), connection: updateConnection, version: app.getVersion(), arch: process.arch,
        cache, legacyDownloads: app.getPath('downloads'), installer: macInstaller,
      })
    }
    const manifest = JSON.parse(readFileSync(app.isPackaged
      ? join(__dirname, 'language-manifest.json')
      : join(app.getAppPath(), 'public', 'locales', 'manifest.json'), 'utf8'))
    const languageNetwork = languageNetworkFor(manifest, 'new-world-language-packs')
    languages = await createLanguageStore({
      root: join(appData, 'NewWorld-languages'), manifest,
      request: (url, options) => languageNetwork.fetch(url, options),
      developmentRoot: app.isPackaged ? undefined : join(app.getAppPath(), 'public', 'locales'),
    })
    while (true) {
      try {
        await languages.initialize(app.getSystemLocale())
        break
      } catch {
        const { response } = await dialog.showMessageBox({
          type: 'error', title: 'New World',
          message: 'Unable to load the language pack. Check your connection and retry. / 无法加载语言包，请联网后重试。',
          buttons: ['Retry / 重试', 'Quit / 退出'], defaultId: 0, cancelId: 1,
        })
        if (response === 1) { app.exit(1); return }
      }
    }
    protocol.handle('new-world', serveApp)
    installAiProvider({ ipcMain, profile, safeStorage, trustedMainRenderer, trustedStoryRenderer })
    aiStore = createAiStore(appData)
    const testConfirmTimeout = !app.isPackaged && Number(process.env.NEW_WORLD_AI_TEST_TIMEOUT_MS) >= 500
      ? Number(process.env.NEW_WORLD_AI_TEST_TIMEOUT_MS)
      : undefined
    aiBridge = createAiBridge({
      store: aiStore,
      dispatchOperation: dispatchToRenderer,
      onAttentionNeeded: () => showWindow(),
      onPromptConfirmation: (request) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('new-world:ai-confirm-open', request)
        }
      },
      onCloseConfirmation: (detail) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('new-world:ai-confirm-close', detail)
        }
      },
      ...(testConfirmTimeout ? { confirmTimeoutMs: testConfirmTimeout } : {}),
    })
    await aiBridge.sync()
    captureShortcut.start()
    refreshMenus()
    try { createTray() } catch { /* tray is unavailable on some desktop environments */ }
    desktopStarted = true
    const background = login.backgroundLaunch() && tray && !requestedMainWindow && !pendingProjectPaths.size
    if (background && process.platform === 'darwin') app.dock.hide()
    // Desktop tests set NEW_WORLD_DISABLE_INTRO so the opening animation never stands between them and the page.
    exportMigration = createMigrationExporter(profile, app.getVersion(), session.defaultSession, appData, safeStorage, login)
    const opened = openWindow(!background, !background && process.env.NEW_WORLD_DISABLE_INTRO !== '1')
    if (pendingCapture) openCapture()
    return opened
  }).catch(() => {
    dialog.showErrorBox('New World', t('main.theLocalApplicationFilesCouldNotBeOpened'))
    app.exit(1)
  })
}
