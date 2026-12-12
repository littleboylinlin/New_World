import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { _electron, expect } from '@playwright/test'
import electronBinary from 'electron'

const exec = promisify(execFile)
const fixture = fileURLToPath(new URL('./fixture.cjs', import.meta.url))
export const archivePath = (root) => join(root, 'NewWorld', 'NewWorld-migration', 'library.ndjson')
export const markerPath = (root) => join(root, 'NewWorld', 'NewWorld-tauri-profile.json')

function environment(root) {
  return { ...process.env, NEW_WORLD_ELECTRON_TEST_APP_DATA: root, NEW_WORLD_DISABLE_INTRO: '1' }
}

const electronFlags = process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : []

export async function seedElectron(root, providerUrl, { paragraphs = false } = {}) {
  const env = environment(root)
  if (providerUrl) Object.assign(env, { NEW_WORLD_TEST_CREDENTIALS: '1', NEW_WORLD_TEST_PROVIDER_URL: providerUrl })
  if (paragraphs) env.NEW_WORLD_TEST_MANUSCRIPT = 'paragraphs'
  await exec(electronBinary, [...electronFlags, fixture], { env, timeout: 30_000 })
}

export function startElectron(root) {
  return _electron.launch({ executablePath: electronBinary, args: [...electronFlags, '.'], env: environment(root) })
}

export async function exportElectron(root) {
  const path = archivePath(root)
  const prior = await readFile(path).catch((problem) => {
    if (problem.code !== 'ENOENT') throw problem
  })
  const app = spawn(electronBinary, [...electronFlags, '.'], { env: environment(root), stdio: ['ignore', 'ignore', 'inherit'] })
  const exited = once(app, 'exit')
  try {
    await expect.poll(async () => {
      const contents = await readFile(path).catch(() => null)
      return Boolean(contents && !prior?.equals(contents))
    }, { timeout: 30_000 }).toBe(true)
  } finally {
    if (app.exitCode === null && app.signalCode === null) app.kill()
    await exited
  }
  // A normal Electron shutdown may replace the startup export one last time.
  return verifyExport(root)
}

export async function verifyExport(root) {
  const path = archivePath(root)
  const lines = (await readFile(path, 'utf8')).trimEnd().split('\n')
  const checksum = JSON.parse(lines.pop()).sha256
  expect(checksum).toBe(createHash('sha256').update(lines.join('\n') + '\n').digest('hex'))
  expect(JSON.parse(lines[0])).toMatchObject({ kind: 'header', format: 'NewWorld', schema: 1, sourceVersion: '0.32.1' })
  return checksum
}

export async function editBeforeElectronQuits(root) {
  const app = await startElectron(root)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('#main')).toContainText('最近项目')
    const path = archivePath(root)
    await expect.poll(() => readFile(path, 'utf8').catch(() => '')).toContain('旧库手稿')
    await page.evaluate(() => new Promise((resolve, reject) => {
      localStorage.setItem('new-world:preference-migration-test', 'changed before closing')
      const opening = indexedDB.open('new-world-library')
      opening.onerror = () => reject(opening.error)
      opening.onsuccess = () => {
        const db = opening.result
        const transaction = db.transaction('books', 'readwrite')
        const store = transaction.objectStore('books')
        const lookup = store.get(['reference', 'a0000000-0000-4000-a000-000000000001'])
        lookup.onsuccess = () => store.put({ ...lookup.result, title: '退出前最后保存的手稿' })
        transaction.onabort = () => { db.close(); reject(transaction.error) }
        transaction.oncomplete = () => { db.close(); resolve() }
      }
    }))
    const exited = app.waitForEvent('close', { timeout: 20_000 })
    void page.evaluate(() => window.newWorldDesktop.closeWindow()).catch(() => {})
    await exited
    expect(await readFile(path, 'utf8')).toContain('退出前最后保存的手稿')
  } finally {
    await app.close().catch(() => {})
  }
}

export const expectedLibrary = {
  version: 15, count: 1, fileName: '手稿.txt', text: '跨引擎的正文', tail: '尾', size: 300_021,
  title: '旧库手稿', theme: 'beige',
}

export { importedLibrary } from './migration-browser.js'
