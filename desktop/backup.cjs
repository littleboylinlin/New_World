'use strict'

// Where and how often the desktop app writes library backups. The backups themselves are built
// in the page, which owns the library; this module keeps the settings and writes the files.

const { createHash, randomUUID } = require('node:crypto')
const { closeSync, constants, copyFileSync, fstatSync, fsyncSync, linkSync, openSync, readSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } = require('node:fs')
const { basename, isAbsolute, join } = require('node:path')

const configName = 'NewWorld-backup.json'
const frequencies = ['off', 'daily', 'weekly']
const intervals = { daily: 24 * 60 * 60 * 1000, weekly: 7 * 24 * 60 * 60 * 1000 }
const managedKinds = ['auto-backup', 'before-restore']
const retentionLimits = [5, 10, 20, null]
const defaultRetention = { 'auto-backup': 10, 'before-restore': 10 }
const backupName = /^New-World-(auto-backup|backup|before-restore)-\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])-(?:[01]\d|2[0-3])[0-5]\d[0-5]\d\.zip$/

const defaults = { frequency: 'daily', folder: null, encrypt: false, password: null, lastAutomatic: null, retention: defaultRetention }

const backupKind = (name) => backupName.exec(name)?.[1]
const validRetention = (kind, limit) => managedKinds.includes(kind) && retentionLimits.includes(limit)

function configFile(appData) {
  return join(appData, configName)
}

function validConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { encrypt, password, frequency, folder, retention } = value
  if (encrypt !== undefined && typeof encrypt !== 'boolean') return false
  if (encrypt ? typeof password !== 'string' || !password : password != null) return false
  if (frequency !== undefined && !frequencies.includes(frequency)) return false
  if (folder != null && (typeof folder !== 'string' || !isAbsolute(folder))) return false
  if (retention === undefined) return true
  return retention && typeof retention === 'object' && !Array.isArray(retention)
    && managedKinds.every(kind => !Object.hasOwn(retention, kind) || validRetention(kind, retention[kind]))
}

// A vanished configuration is different from a new installation. Share this
// empty marker with Tauri without copying even a sealed password or folder.
function rememberSettings(path) {
  const marker = path + '.seen'
  if (lstatSync(marker, { throwIfNoEntry: false })) return
  try { writeFileSync(marker, '', { mode: 0o600, flag: 'wx', flush: true }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
}

// Tolerant reads may be used to display a folder. All production actions with
// side effects require the original settings, never defaults for damaged data.
function readConfig(appData, { requireValid = false } = {}) {
  const path = configFile(appData)
  try {
    const stored = JSON.parse(readFileSync(path, 'utf8'))
    if (requireValid) {
      if (!validConfig(stored)) throw new Error('Invalid backup settings')
      rememberSettings(path)
    }
    return {
      frequency: frequencies.includes(stored.frequency) ? stored.frequency : defaults.frequency,
      folder: typeof stored.folder === 'string' && stored.folder ? stored.folder : null,
      encrypt: stored.encrypt === true && typeof stored.password === 'string',
      password: typeof stored.password === 'string' ? stored.password : null,
      lastAutomatic: Number.isFinite(stored.lastAutomatic) ? stored.lastAutomatic : null,
      retention: Object.fromEntries(managedKinds.map((kind) => [
        kind, validRetention(kind, stored.retention?.[kind]) ? stored.retention[kind] : defaultRetention[kind],
      ])),
    }
  } catch (error) {
    if (requireValid && (error.code !== 'ENOENT' || lstatSync(path, { throwIfNoEntry: false })
      || lstatSync(path + '.seen', { throwIfNoEntry: false }))) throw error
    return { ...defaults, retention: { ...defaultRetention } }
  }
}

function writeSettings(appData, path, config) {
  mkdirSync(appData, { recursive: true })
  const temp = path + '.' + randomUUID() + '.partial'
  writeFileSync(temp, JSON.stringify(config) + '\n', { mode: 0o600, flag: 'wx', flush: true })
  try { renameSync(temp, path) } finally { try { unlinkSync(temp) } catch { /* Already moved. */ } }
  return config
}

function writeConfig(appData, config) {
  const path = configFile(appData)
  writeSettings(appData, path, config)
  rememberSettings(path)
  return config
}

// The settings snapshot contains only the OS-sealed credential. Do not
// expose it to the page or fetch a plaintext password just to detect change.
function writeToken(folder, config) {
  const { encrypt, password, frequency, retention, lastAutomatic } = config
  return createHash('sha256').update(JSON.stringify([folder, encrypt, password, frequency, retention, lastAutomatic])).digest('hex')
}

function defaultFolder(documents) {
  return join(documents, 'New World Backups')
}

function folderOf(config, documents) {
  return config.folder ?? defaultFolder(documents)
}

/** Whether an automatic backup is due. */
function due(config, now = Date.now()) {
  if (config.frequency === 'off') return false
  return config.lastAutomatic === null || now - config.lastAutomatic >= intervals[config.frequency]
}

function filenames(folder, kind) {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && backupKind(entry.name) === kind)
      .map(({ name }) => name).sort()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function excessBackups(folder, kind, limit) {
  if (!validRetention(kind, limit) || limit === null) return []
  const names = filenames(folder, kind)
  return names.slice(0, Math.max(0, names.length - limit))
}

// A recovery attempt can still fail after its safety ZIP has been written.
// Protect all picked inputs from automatic rotation until this process exits.
const restoreSources = new Set()
const identity = entry => [entry.dev, entry.ino, entry.size, entry.mtimeMs, entry.ctimeMs]
function protectRestoreSource(entry) {
  restoreSources.add(JSON.stringify(identity(entry)))
}

function fileStamp(folder, name) {
  const entry = lstatSync(join(folder, name), { throwIfNoEntry: false })
  return entry?.isFile() ? identity(entry) : undefined
}

/** Confirm both sides of the cutoff. The same deletion list is unsafe if
 * the copies expected to survive have been replaced in the meantime. */
function retentionPlan(folder, kind, limit) {
  const names = validRetention(kind, limit) && limit !== null ? filenames(folder, kind) : []
  const snapshots = names.map((name) => [name, fileStamp(folder, name)])
  const count = Math.max(0, names.length - (limit ?? 0))
  const token = createHash('sha256').update(JSON.stringify([folder, kind, limit, snapshots])).digest('hex')
  return { files: names.slice(0, count), entries: snapshots.slice(0, count), retained: snapshots.slice(count), token }
}

function pruneConfirmed(folder, kind, limit, token) {
  if (!validRetention(kind, limit)) return false
  const plan = retentionPlan(folder, kind, limit)
  const unchanged = ([name, stamp]) => stamp && JSON.stringify(fileStamp(folder, name)) === JSON.stringify(stamp)
  if (token !== plan.token || !plan.entries.every(unchanged)) return false
  for (const entry of plan.entries) {
    if (!plan.retained.every(unchanged) || !unchanged(entry)) return false
    unlinkSync(join(folder, entry[0]))
  }
  return true
}

// Read once in bounded chunks. A receipt keeps the digest of the bytes we
// checked against the writer, never a digest obtained from a later occupant.
function checkWrite(path, bytes, size = bytes?.length) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 2 * 1024 ** 3) throw new Error('Invalid backup size')
  const file = openSync(path, 'r')
  try {
    const stat = fstatSync(file)
    if (!stat.isFile() || stat.size !== size) throw new Error('Incomplete backup')
    const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, size))
    const digest = createHash('sha256')
    for (let at = 0; at < size;) {
      const read = readSync(file, chunk, 0, Math.min(chunk.length, size - at))
      const part = chunk.subarray(0, read)
      if (!read || (bytes && !part.equals(bytes.subarray(at, at + read)))) throw new Error('Backup write verification failed')
      digest.update(part)
      at += read
    }
    return digest.digest('hex')
  } finally { closeSync(file) }
}

function matchesReceipt(folder, [file, stamp, digest]) {
  const unchanged = () => JSON.stringify(fileStamp(folder, file)) === JSON.stringify(stamp)
  return unchanged() && checkWrite(join(folder, file), null, stamp[2]) === digest && unchanged()
}

// Known-good receipts are kept in app data, never inferred from ZIP names. Old installations,
// other profiles, changed files and missing journals all fall back to explicit review.
function recordCheckedBackup(appData, folder, name, oldest, digest) {
  const kind = backupKind(name)
  if (!managedKinds.includes(kind) || !/^[a-f0-9]{64}$/.test(digest)) return false
  const path = join(appData, 'NewWorld-electron-backup-receipts.json')
  let previous
  try { previous = JSON.parse(readFileSync(path, 'utf8')) } catch { /* No prior receipts. */ }
  const entries = previous?.folder === folder && Array.isArray(previous.entries) ? previous.entries : []
  const known = entries.filter(Array.isArray).filter(([file, stamp, hash]) =>
    typeof file === 'string' && managedKinds.includes(backupKind(file)) && file !== name &&
    Array.isArray(stamp) && /^[a-f0-9]{64}$/.test(hash) &&
    JSON.stringify(fileStamp(folder, file)) === JSON.stringify(stamp))
  const current = fileStamp(folder, name)
  if (!current) return false
  const keep = managedKinds.flatMap(type => known.filter(([file]) => backupKind(file) === type).slice(-20))
  keep.push([name, current, digest])
  writeSettings(appData, path, { folder, entries: keep })
  const candidate = oldest && known.find(([file]) => file === oldest && backupKind(file) === kind)
  if (!candidate || restoreSources.has(JSON.stringify(candidate[1]))) return false
  // Re-read at most two previous archives. If either one changed, keep everything.
  const retained = known.findLast(([file]) => backupKind(file) === kind && file !== oldest)
  return !!retained && matchesReceipt(folder, retained) && matchesReceipt(folder, candidate)
    && JSON.stringify(fileStamp(folder, retained[0])) === JSON.stringify(retained[1])
    && JSON.stringify(fileStamp(folder, name)) === JSON.stringify(current)
}

/** Write once, verify, persist scheduling state, then trim only the one expected older copy.
 * An existing excess or a clock rollback waits for explicit review. */
function saveBackup(folder, name, bytes, retention = {}, onSaved) {
  const kind = backupKind(name)
  if (!kind || basename(name) !== name) throw new Error('Invalid backup name')
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 2 * 1024 ** 3) throw new Error('Invalid backup size')
  const limit = retention[kind]
  const previous = validRetention(kind, limit) && limit !== null ? filenames(folder, kind) : []
  const oldest = previous.length === limit && previous[0] < name ? previous[0] : undefined
  const before = oldest && fileStamp(folder, oldest)
  mkdirSync(folder, { recursive: true })
  const path = join(folder, name)
  const temp = path + '.' + randomUUID() + '.partial'
  const fd = openSync(temp, 'wx', 0o600)
  let digest
  try {
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    digest = checkWrite(temp, bytes)
    try { linkSync(temp, path) }
    catch (error) {
      if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(error.code)) throw error
      copyFileSync(temp, path, constants.COPYFILE_EXCL)
      checkWrite(path, bytes)
    }
  } finally { try { unlinkSync(temp) } catch { /* Never remove a different file. */ } }
  const canTrim = onSaved?.(oldest, digest) === true
  if (oldest && before && canTrim) {
    try {
      const plan = retentionPlan(folder, kind, limit)
      if (plan.files.length === 1 && plan.files[0] === oldest
        && JSON.stringify(plan.entries[0][1]) === JSON.stringify(before)) pruneConfirmed(folder, kind, limit, plan.token)
    } catch { /* A locked file remains listed for review. */ }
  }
  return path
}

module.exports = {
  configFile, frequencies, managedKinds, readConfig, writeConfig, writeToken, defaultFolder, folderOf, due, saveBackup, recordCheckedBackup,
  backupKind, validRetention, excessBackups, retentionPlan, pruneConfirmed, protectRestoreSource,
}
