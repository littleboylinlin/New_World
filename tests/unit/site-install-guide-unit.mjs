import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installationGuide } from '../../site/scripts/install-guide.mjs'
import { latestRelease } from '../../site/scripts/latest.mjs'
import {
  bridgeTag, firstTauriTag, installerName, releaseEndpoint, releasePages, tauriInstallerName, tauriInstallersUrl,
} from '../../desktop/release.mjs'

function release(tag, tauri) {
  const name = tauri ? tauriInstallerName : installerName
  const names = [name(tag, 'win32', 'x64'), name(tag, 'darwin', 'arm64'), name(tag, 'darwin', 'x64'),
    ...(tauri ? ['tauri-update.json'] : ['New-World-lang-en.json', 'New-World-lang-zh-CN.json'])]
  return {
    tag_name: tag, draft: false, prerelease: false, html_url: releasePages + 'tag/' + tag,
    assets: names.map((name, index) => ({
      name, state: 'uploaded', size: (index + 1) * 1048576, digest: 'sha256:' + String(index).repeat(64),
      browser_download_url: releasePages + 'download/' + tag + '/' + name,
    })),
  }
}

async function manifest(t, mirror, list = []) {
  const path = process.env.LATEST_JSON
  delete process.env.LATEST_JSON
  t.after(() => { if (path !== undefined) process.env.LATEST_JSON = path })
  const urls = []
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url)
    if (url === releaseEndpoint + '/latest') return Response.json(release(bridgeTag, false))
    if (url === tauriInstallersUrl && mirror) return Response.json(mirror)
    if (url === releaseEndpoint + '?per_page=30') return Response.json(list)
    return new Response(null, { status: 503 })
  })
  return { latest: await latestRelease(), urls }
}

test('The site can recommend Tauri without moving GitHub Latest or the Electron language packs', async t => {
  const { latest, urls } = await manifest(t, release(firstTauriTag, true))
  assert.deepEqual(urls, [releaseEndpoint + '/latest', tauriInstallersUrl])
  assert.equal(latest.tag, firstTauriTag)
  assert.equal(latest.assets['lang-en'].tag, bridgeTag)
  assert.equal(latest.assets['lang-zh-CN'].tag, bridgeTag)
  const guide = installationGuide(latest)
  assert.equal(guide.CHANNEL, 'Tauri')
  assert.equal(guide.CHECKSUM_URL, releasePages + 'download/' + firstTauriTag + '/TAURI-SHA256SUMS.txt')
  assert.equal(guide.INSTALL_URL, latest.releaseUrl)
  assert.equal(guide.BRIDGE_URL, releasePages + 'tag/' + bridgeTag)
  const html = guide.INSTALLER_ROWS
  for (const key of ['windows-x64', 'macos-arm64', 'macos-x64']) {
    const { name, sha256, size } = latest.assets[key]
    assert.ok(html.includes(name) && html.includes(sha256) && html.includes(size + ' B'))
  }
  assert.ok(!html.includes('lang-en'))
})

test('Incomplete Tauri mirror falls back to the newest complete public, stable GitHub build', async t => {
  const partial = release(firstTauriTag, true)
  partial.assets.pop()
  const published = release('v0.33.1', true)
  const { latest } = await manifest(t, partial, [
    release(firstTauriTag, true), published, { ...release('v0.33.2', true), draft: true },
    { ...release('v0.33.3', true), prerelease: true },
  ])
  assert.equal(latest.tag, published.tag_name)
  assert.equal(installationGuide(latest).CHANNEL, 'Tauri')
})

test('Unavailable Tauri metadata keeps the labelled Electron fallback and separate first-install link', async t => {
  const { latest } = await manifest(t, null)
  const guide = installationGuide(latest)
  assert.equal(guide.CHANNEL, 'Electron')
  assert.equal(guide.CHECKSUM_URL, releasePages + 'download/' + bridgeTag + '/SHA256SUMS.txt')
  assert.equal(guide.INSTALL_URL, releasePages + 'tag/' + firstTauriTag)
  assert.match(guide.INSTALL_HINT, /旧版迁移/)
})

test('Installation guide rejects mismatched platform, version, size, checksum and release source', async t => {
  const { latest } = await manifest(t, release(firstTauriTag, true))
  for (const fields of [
    { name: latest.assets['macos-x64'].name }, { size: -1 }, { sha256: 'missing' },
    { tag: bridgeTag }, { url: 'https://example.org/other.exe' },
  ]) {
    const copy = structuredClone(latest)
    Object.assign(copy.assets['windows-x64'], fields)
    assert.throws(() => installationGuide(copy), /Invalid installer/)
  }
  assert.throws(() => installationGuide({ ...latest, releaseUrl: 'https://example.org' }), /Invalid release/)
})
