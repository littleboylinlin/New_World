// Read-only preflight for one assembled Tauri release directory. This checks
// file identity, not signatures, binary provenance or installed behaviour.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, open, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { firstTauriTag, isNewerTag, isStableTag } from '../desktop/release.mjs'
import { manifestFor, releaseFiles } from './tauri-release.mjs'

const listName = 'TAURI-SHA256SUMS.txt'
const updateName = 'tauri-update.json'
const repository = fileURLToPath(new URL('../', import.meta.url))

async function inspectFile(directory, name, textLimit = 0) {
  const path = join(directory, name)
  const original = await lstat(path)
  if (!original.isFile() || !original.size || (textLimit && original.size > textLimit)) {
    throw new Error('Expected a nonempty regular candidate file within size limits: ' + name)
  }
  const handle = await open(path, 'r')
  try {
    const digest = createHash('sha256')
    const chunks = []
    let bytes = 0
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      bytes += chunk.length
      if (textLimit && bytes > textLimit) throw new Error('Candidate metadata grew during inspection: ' + name)
      digest.update(chunk)
      if (textLimit) chunks.push(chunk)
    }
    const current = await lstat(path)
    if (bytes !== original.size || current.size !== original.size || current.ino !== original.ino
        || current.mtimeMs !== original.mtimeMs || !current.isFile()) throw new Error('Candidate changed during inspection: ' + name)
    return {
      file: { name, bytes, sha256: digest.digest('hex') },
      text: textLimit ? Buffer.concat(chunks).toString('utf8') : undefined,
    }
  } finally {
    await handle.close()
  }
}

export async function checkTauriCandidate(directory, tag) {
  if (!isStableTag(tag) || isNewerTag(firstTauriTag, tag.slice(1))) throw new Error('Expected a stable Tauri tag')
  const required = [...releaseFiles(tag), updateName]
  const list = await inspectFile(directory, listName, 64 * 1024)
  const sums = new Map()
  for (const line of list.text.trimEnd().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})  ([a-zA-Z0-9.-]+)$/.exec(line)
    if (!match || !required.includes(match[2]) || sums.has(match[2])) throw new Error('Unexpected or repeated checksum row')
    sums.set(match[2], match[1])
  }
  const files = [list.file]
  const signatures = {}
  let update
  for (const name of required) {
    if (!sums.has(name)) throw new Error('Missing checksum for ' + name)
    const limit = name === updateName ? 1024 * 1024 : name.endsWith('.sig') ? 8192 : 0
    const { file, text } = await inspectFile(directory, name, limit)
    if (file.sha256 !== sums.get(name)) throw new Error('SHA-256 mismatch for ' + name)
    if (name === updateName) update = JSON.parse(text)
    else if (name.endsWith('.sig')) signatures[name] = text.trim()
    files.push(file)
  }
  const expected = manifestFor(tag, update.notes, update.pub_date, signatures)
  if (update.version !== expected.version || !isDeepStrictEqual(update.platforms, expected.platforms)) {
    throw new Error('Updater metadata does not match the candidate version, platforms or files')
  }
  return { tag, files, signatureVerification: 'not run', nativeTests: 'not run' }
}

export function requireCheckout(expected, actual, trackedChanges) {
  if (!/^[0-9a-f]{40}$/.test(expected) || expected !== actual) throw new Error('Expected the full commit ID of this checkout')
  if (trackedChanges) throw new Error('Tracked changes present in the candidate checkout')
}

async function main() {
  const [directory, expected] = process.argv.slice(2)
  if (!directory || !expected || process.argv.length !== 4) {
    throw new Error('Usage: node scripts/check-tauri-candidate.mjs <artifact-directory> <candidate-commit>')
  }
  const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim()
  const commit = git('rev-parse', 'HEAD')
  requireCheckout(expected, commit, git('status', '--porcelain', '--untracked-files=no'))
  const config = JSON.parse(await readFile(join(repository, 'src-tauri/tauri.conf.json'), 'utf8'))
  const result = await checkTauriCandidate(resolve(directory), 'v' + config.version)
  requireCheckout(expected, git('rev-parse', 'HEAD'), git('status', '--porcelain', '--untracked-files=no'))
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), checkoutCommit: commit, ...result }, null, 2))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1 })
}
