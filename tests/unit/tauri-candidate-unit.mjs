import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkTauriCandidate, requireCheckout } from '../../scripts/check-tauri-candidate.mjs'
import { manifestFor, releaseFiles } from '../../scripts/tauri-release.mjs'

const tag = 'v0.33.0'
const sums = 'TAURI-SHA256SUMS.txt'
const update = 'tauri-update.json'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

async function fixture(t, mutate = () => {}) {
  const directory = await mkdtemp(join(tmpdir(), 'nw-candidate-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const files = {}
  const signatures = {}
  for (const name of releaseFiles(tag)) {
    if (name.endsWith('.sig')) {
      // Synthetic metadata only. No keys or real signatures participate.
      signatures[name] = Buffer.from('trusted comment: test\tversion:0.33.0').toString('base64')
      files[name] = signatures[name] + '\n'
    } else {
      files[name] = 'Synthetic installer or archive ' + name
    }
  }
  const manifest = manifestFor(tag, 'Test fixture', '2026-12-20T00:00:00Z', signatures)
  mutate(manifest)
  files[update] = JSON.stringify(manifest)
  files[sums] = Object.entries(files).map(([name, data]) => hash(data) + '  ' + name).join('\n') + '\n'
  for (const [name, data] of Object.entries(files)) await writeFile(join(directory, name), data)
  return { directory, files }
}

test('Candidate preflight binds the checkout to a complete clean tracked commit', () => {
  const id = 'a'.repeat(40)
  requireCheckout(id, id, '')
  assert.throws(() => requireCheckout(id, 'b'.repeat(40), ''), /full commit/)
  assert.throws(() => requireCheckout('abc', 'abc', ''), /full commit/)
  assert.throws(() => requireCheckout(id, id, 'M src/example.ts'), /Tracked changes/)
})

test('A complete Tauri inventory gives exact file sizes and hashes without marking native checks or verification passed', async t => {
  const { directory, files } = await fixture(t)
  const result = await checkTauriCandidate(directory, tag)
  assert.equal(result.files.length, Object.keys(files).length)
  for (const entry of result.files) {
    assert.equal(entry.bytes, Buffer.byteLength(files[entry.name]))
    assert.equal(entry.sha256, hash(files[entry.name]))
    assert.equal(await readFile(join(directory, entry.name), 'utf8'), files[entry.name])
  }
  assert.deepEqual((await readdir(directory)).sort(), Object.keys(files).sort())
  assert.equal(result.signatureVerification, 'not run')
  assert.equal(result.nativeTests, 'not run')
})

test('A missing checksum, ambiguous row or modified installer stops candidate verification', async t => {
  const { directory, files } = await fixture(t)
  const path = join(directory, sums)
  const rows = files[sums].trimEnd().split('\n')
  await writeFile(path, rows.slice(1).join('\n'))
  await assert.rejects(checkTauriCandidate(directory, tag), /Missing checksum/)
  await writeFile(path, files[sums] + rows[0])
  await assert.rejects(checkTauriCandidate(directory, tag), /repeated/)
  await writeFile(path, files[sums])
  await writeFile(join(directory, releaseFiles(tag).find(name => name.endsWith('.dmg'))), 'changed')
  await assert.rejects(checkTauriCandidate(directory, tag), /SHA-256 mismatch/)
})

test('Even a self-consistent checksum list cannot mix updater versions or platform URLs', async t => {
  for (const mutate of [
    m => { m.version = '0.32.1' },
    m => { delete m.platforms['darwin-aarch64'] },
    m => { m.platforms['windows-x86_64'].url = m.platforms['darwin-x86_64'].url },
  ]) {
    const { directory } = await fixture(t, mutate)
    await assert.rejects(checkTauriCandidate(directory, tag), /Updater metadata/)
  }
})
