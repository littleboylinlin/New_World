import { spawnSync } from 'node:child_process'
import { chmod, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const here = dirname(fileURLToPath(import.meta.url))
const output = join(here, '../../src-tauri/migration-resources')
const archive = join(output, 'legacy-reader.tar.gz')
const temporary = join(output, `legacy-reader-${process.pid}.tmp`)
const runtime = process.platform === 'darwin' ? dirname(dirname(dirname(dirname(electron)))) : dirname(electron)

try {
  // Keep the stock macOS bundle intact, including executable bits and framework symlinks.
  const result = spawnSync('tar', ['-czf', temporary, '-C', runtime, '.', '-C', here,
    'bundled.cjs', 'reader.cjs', 'collect.js', 'preload.cjs'], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Could not package the offline legacy reader')
  await chmod(temporary, 0o644)
  await rename(temporary, archive)
} finally {
  await rm(temporary, { force: true })
}
