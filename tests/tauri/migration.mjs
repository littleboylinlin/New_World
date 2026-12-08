import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect } from '@playwright/test'
import electronBinary from 'electron'

const exec = promisify(execFile)
const fixture = fileURLToPath(new URL('./fixture.cjs', import.meta.url))
export const archivePath = (root) => join(root, 'NewWorld', 'NewWorld-migration', 'library.ndjson')
export const markerPath = (root) => join(root, 'NewWorld', 'NewWorld-tauri-profile.json')

function environment(root) {
  return { ...process.env, NEW_WORLD_ELECTRON_TEST_APP_DATA: root, NEW_WORLD_DISABLE_INTRO: '1' }
}

export async function seedElectron(root, providerUrl) {
  const env = environment(root)
  if (providerUrl) Object.assign(env, { NEW_WORLD_TEST_CREDENTIALS: '1', NEW_WORLD_TEST_PROVIDER_URL: providerUrl })
  await exec(electronBinary, [fixture], { env, timeout: 30_000 })
}

export async function exportElectron(root) {
  const path = archivePath(root)
  const prior = await readFile(path).catch((problem) => {
    if (problem.code !== 'ENOENT') throw problem
  })
  const app = spawn(electronBinary, ['.'], { env: environment(root), stdio: ['ignore', 'ignore', 'inherit'] })
  const exited = once(app, 'exit')
  let contents
  try {
    await expect.poll(async () => {
      contents = await readFile(path).catch(() => null)
      return Boolean(contents && !prior?.equals(contents))
    }, { timeout: 30_000 }).toBe(true)
  } finally {
    if (app.exitCode === null && app.signalCode === null) app.kill()
    await exited
  }
  const lines = contents.toString('utf8').trimEnd().split('\n')
  const checksum = JSON.parse(lines.pop()).sha256
  expect(checksum).toBe(createHash('sha256').update(lines.join('\n') + '\n').digest('hex'))
  expect(JSON.parse(lines[0])).toMatchObject({ kind: 'header', format: 'NewWorld', schema: 1, sourceVersion: '0.32.1' })
  return checksum
}

export const expectedLibrary = {
  version: 15, count: 1, fileName: '手稿.txt', text: '跨引擎的正文', tail: '尾', size: 300_021,
  title: '旧库手稿', theme: 'beige',
}

export { importedLibrary } from './migration-browser.js'
