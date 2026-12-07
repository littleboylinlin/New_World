// This one-time reader uses Chromium on a private copy of the closed Electron profile.
const { app } = require('electron')
const { readSnapshot } = require('./reader.cjs')
const { cp, lstat, mkdtemp, readFile, rename, rm } = require('node:fs/promises')
const { join, isAbsolute } = require('node:path')
const { tmpdir } = require('node:os')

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

    const snapshot = await readSnapshot(copy, staging)
    await rename(staging, target)
    console.log(`Prepared ${snapshot.records} records for Tauri in ${target}`)
  } finally {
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
