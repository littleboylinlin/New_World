'use strict'

const { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } = require('node:fs')
const { isAbsolute, join, relative, resolve } = require('node:path')

const configName = 'NewWorld-location.json'
const profileEntries = [
  'IndexedDB', 'Local Storage', 'Session Storage', 'Dictionaries',
  'Custom Dictionary.txt', 'Custom Dictionary.txt.backup', 'NewWorld-ai-providers.json',
]

function configFile(appData) {
  return join(appData, configName)
}

function defaultLocation(appData) {
  return join(appData, 'NewWorld')
}

function isDefaultLocation(current, appData) {
  const left = resolve(current)
  const right = resolve(defaultLocation(appData))
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function describe(current, appData, extra = {}) {
  return { current, custom: !isDefaultLocation(current, appData), ...extra }
}

function readLocation(appData) {
  try {
    const parsed = JSON.parse(readFileSync(configFile(appData), 'utf8'))
    if (typeof parsed.current !== 'string' || !isAbsolute(parsed.current)) throw new Error('Invalid library path')
    const current = parsed.current
    const raw = parsed.pending
    const pending = raw && typeof raw.from === 'string' && typeof raw.to === 'string'
      && isAbsolute(raw.from) && isAbsolute(raw.to) ? { from: raw.from, to: raw.to } : null
    if (raw != null && pending?.from !== current) throw new Error('Invalid pending move')
    return { current, custom: !isDefaultLocation(current, appData), pending }
  } catch (error) {
    return { current: defaultLocation(appData), custom: false, pending: null, invalid: error.code !== 'ENOENT' }
  }
}

function writeLocation(appData, value) {
  mkdirSync(appData, { recursive: true })
  const stage = mkdtempSync(join(appData, '.new-world-location-'))
  try {
    const path = join(stage, configName)
    writeFileSync(path, JSON.stringify(value) + '\n', { flush: true, mode: 0o600 })
    renameSync(path, configFile(appData))
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

function isWithin(child, parent) {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function validateTarget(target, { current, appData, programDir }) {
  if (typeof target !== 'string' || !target.trim() || !isAbsolute(target) || target.length > 240) {
    return "storageLocation.chooseAValidFolder"
  }
  const to = resolve(target)
  if (to === resolve(current)) return "storageLocation.theLibraryIsAlreadyStoredHere"
  if (isWithin(to, current) || isWithin(current, to)) return "storageLocation.theNewLocationCannotBeInsideTheCurrent"
  if (to === resolve(appData)) return "storageLocation.chooseASeparateFolderNotTheRootUser"
  if (programDir && isWithin(to, programDir)) return "storageLocation.theLibraryCannotBeStoredInTheNew"
  if (existsSync(to)) {
    if (!statSync(to).isDirectory()) return "storageLocation.thisLocationIsNotAFolder"
    const entries = readdirSync(to)
    if (entries.length && !entries.includes('IndexedDB')) return "storageLocation.chooseAnEmptyFolderOrAPreviouslyUsed"
  }
  return null
}

function copyLibrary(from, to) {
  const source = realpathSync(from)
  mkdirSync(to, { recursive: true })
  const target = realpathSync(to)
  if (isWithin(target, source) || isWithin(source, target)) throw new Error('Overlapping library paths')
  const entries = readdirSync(source)
  if (!entries.includes('IndexedDB')) throw new Error('Missing source database')
  const stage = mkdtempSync(join(target, '.new-world-move-'))
  try {
    for (const name of profileEntries) {
      if (!entries.includes(name)) continue
      cpSync(join(source, name), join(stage, name), {
        recursive: true,
        filter(path) {
          if (lstatSync(path).isSymbolicLink()) throw new Error('Unexpected library link')
          return true
        },
      })
    }
    // Keep the previous contents recoverable even if the process stops between renames.
    const previous = readdirSync(target).filter((name) => profileEntries.includes(name))
    if (previous.length) {
      const backup = mkdtempSync(join(target, '.new-world-previous-'))
      for (const name of previous) renameSync(join(target, name), join(backup, name))
    }
    for (const name of readdirSync(stage)) renameSync(join(stage, name), join(target, name))
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

function hasDirectory(path) {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

function applyPending(appData, { programDir } = {}) {
  const { current, pending, custom, invalid } = readLocation(appData)
  if (invalid || (custom && !hasDirectory(join(current, 'IndexedDB')))) {
    throw new Error('Cannot open the configured library')
  }
  if (!pending) return describe(current, appData, { moved: false, error: null })
  const problem = pending.to === pending.from
    ? "storageLocation.theLocationHasNotChanged" : validateTarget(pending.to, { current: pending.from, appData, programDir })
  if (problem) {
    writeLocation(appData, { current: pending.from, pending: null })
    return describe(pending.from, appData, { moved: false, error: problem })
  }
  try {
    copyLibrary(pending.from, pending.to)
    writeLocation(appData, { current: pending.to, pending: null })
    return describe(pending.to, appData, { moved: true, error: null })
  } catch {
    writeLocation(appData, { current: pending.from, pending: null })
    return describe(pending.from, appData, { moved: false, error: "storageLocation.theLibraryCouldNotBeMovedItsOriginal" })
  }
}

function setLocation(appData, target, { programDir } = {}) {
  const { current } = readLocation(appData)
  const problem = validateTarget(target, { current, appData, programDir })
  if (problem) return { error: problem }
  const to = resolve(target)
  writeLocation(appData, { current, pending: { from: current, to } })
  return { error: null, from: current, to }
}

function resetLocation(appData) {
  const { current } = readLocation(appData)
  const to = defaultLocation(appData)
  if (current === to) return { error: null, unchanged: true, to }
  writeLocation(appData, { current, pending: { from: current, to } })
  return { error: null, unchanged: false, from: current, to }
}

module.exports = {
  configFile, defaultLocation, readLocation, writeLocation,
  validateTarget, copyLibrary, applyPending, setLocation, resetLocation,
}
