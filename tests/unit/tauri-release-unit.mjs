import assert from 'node:assert/strict'
import test from 'node:test'
import { findTauriTransition, readTauriTransition, releaseEndpoint, releasePages, tauriInstallerName, tauriTransitionUrl } from '../../desktop/release.mjs'
import { manifestFor, releaseFiles } from '../../scripts/tauri-release.mjs'

const tag = 'v0.33.0'
function asset(name) {
  return { name, state: 'uploaded', size: 1234, digest: 'sha256:' + 'a'.repeat(64), browser_download_url: releasePages + 'download/' + tag + '/' + name }
}
const windows = tauriInstallerName(tag, 'win32', 'x64')
const release = { tag_name: tag, draft: false, prerelease: false, body: 'Available', assets: [asset(windows), asset('tauri-update.json')] }

test('Electron only offers the first published Tauri installer for its own platform', () => {
  assert.deepEqual(readTauriTransition(release, 'win32', 'x64'), { tag, notes: 'Available', url: releasePages + 'tag/' + tag })
  assert.equal(readTauriTransition(release, 'darwin', 'arm64'), undefined)
  assert.equal(readTauriTransition({ ...release, draft: true }, 'win32', 'x64'), undefined)
  assert.equal(readTauriTransition({ ...release, assets: [asset(windows)] }, 'win32', 'x64'), undefined)
  const invalid = { ...asset(windows), browser_download_url: 'https://example.com/install.exe' }
  assert.equal(readTauriTransition({ ...release, assets: [invalid, asset('tauri-update.json')] }, 'win32', 'x64'), undefined)
})

test('Electron can fall back to GitHub without treating the Tauri installer as an Electron update', async () => {
  const requests = []
  assert.equal(await findTauriTransition(() => assert.fail('The previous version must use the Electron channel'), '0.32.0', 'win32', 'x64'), undefined)
  const offer = await findTauriTransition(async (url, options) => {
    requests.push(url)
    assert.equal(options.redirect, 'error')
    return url === tauriTransitionUrl ? new Response(null, { status: 404 }) : Response.json(release)
  }, '0.32.1', 'win32', 'x64')
  assert.equal(offer.tag, tag)
  assert.deepEqual(requests, [tauriTransitionUrl, releaseEndpoint + '/tags/' + tag])
})

test('Tauri release manifest points to an NSIS installer and the two signed app archives', () => {
  const signature = Buffer.from('trusted comment: timestamp:0\tfile:fixture\tversion:0.33.0\n').toString('base64')
  const signatures = Object.fromEntries(releaseFiles(tag).filter((name) => name.endsWith('.sig')).map((name) => [name, signature]))
  const manifest = manifestFor(tag, '', '2026-12-07T00:00:00Z', signatures)
  assert.equal(manifest.version, '0.33.0')
  assert.match(manifest.platforms['windows-x86_64'].url, /windows-x64-setup\.exe$/)
  assert.match(manifest.platforms['darwin-aarch64'].url, /macos-arm64\.app\.tar\.gz$/)
  assert.match(manifest.platforms['darwin-x86_64'].url, /macos-x64\.app\.tar\.gz$/)
  assert.throws(() => manifestFor(tag, '', manifest.pub_date, {}), /signature/)
  assert.throws(() => manifestFor('v0.34.0', '', manifest.pub_date,
    Object.fromEntries(Object.entries(signatures).map(([name, value]) => [name.replace('0.33.0', '0.34.0'), value]))), /Signature version/)
})
