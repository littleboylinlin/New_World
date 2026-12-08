import { readFile } from 'node:fs/promises'
import { REPO } from '../config.mjs'
import { isNewerTag, readTauriInstaller, releasePages, tauriInstallersUrl } from '../../desktop/release.mjs'

const INSTALLERS = {
  'windows-x64': /^New-World-Setup-.+-x64\.exe$/,
  'macos-arm64': /^New-World-.+-macos-arm64\.dmg$/,
  'macos-x64': /^New-World-.+-macos-x64\.dmg$/,
}
// The language packs are published with every release under fixed names (desktop/release-plan.mjs).
const LANGUAGE_PACKS = {
  'lang-zh-CN': /^New-World-lang-zh-CN\.json$/,
  'lang-en': /^New-World-lang-en\.json$/,
}
const targets = [
  ['windows-x64', 'win32', 'x64'],
  ['macos-arm64', 'darwin', 'arm64'],
  ['macos-x64', 'darwin', 'x64'],
]

async function github(path) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'new-world-site' }
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  const response = await fetch(`https://api.github.com/repos/${REPO}${path}`, { headers, signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`GitHub ${path}: ${response.status} ${response.statusText}`)
  return response.json()
}

function tauriInstallers(release) {
  const assets = {}
  for (const [key, platform, arch] of targets) {
    const installer = readTauriInstaller(release, platform, arch)
    if (!installer) return
    const { name, url, size, sha256 } = installer
    assets[key] = { name, url, size, sha256 }
  }
  const tag = release.tag_name
  return { tag, version: tag.slice(1), publishedAt: release.published_at, releaseUrl: releasePages + 'tag/' + tag, assets }
}

async function latestTauri() {
  try {
    const response = await fetch(tauriInstallersUrl, { redirect: 'error', signal: AbortSignal.timeout(5_000) })
    const latest = response.ok && tauriInstallers(await response.json())
    if (latest) return latest
  } catch { /* A published GitHub release also carries the platform installers. */ }
  try {
    const releases = await github('/releases?per_page=30')
    let latest
    for (const release of releases) {
      const candidate = tauriInstallers(release)
      if (candidate && (!latest || isNewerTag(candidate.tag, latest.version))) latest = candidate
    }
    return latest
  } catch { /* Keep the Electron downloads available while the Tauri channel is unavailable. */ }
}

async function checksums(release) {
  const sums = release.assets.find((asset) => asset.name === 'SHA256SUMS.txt')
  if (!sums) return new Map()
  const response = await fetch(sums.browser_download_url)
  if (!response.ok) throw new Error(`SHA256SUMS.txt: ${response.status}`)
  const text = await response.text()
  return new Map(text.split('\n').map((line) => line.trim().split(/\s+\*?/)).filter(([hash, name]) => name && /^[0-9a-f]{64}$/.test(hash)).map(([hash, name]) => [name, hash]))
}

export async function latestRelease() {
  if (process.env.LATEST_JSON) return JSON.parse(await readFile(process.env.LATEST_JSON, 'utf-8'))

  // /releases/latest only returns published releases that are neither drafts nor prereleases.
  const release = await github('/releases/latest')
  let sums
  const assets = {}
  // A release may cover only some platforms (release.json); the site offers what it has.
  for (const [platform, pattern] of Object.entries({ ...INSTALLERS, ...LANGUAGE_PACKS })) {
    const asset = release.assets.find((item) => pattern.test(item.name))
    if (!asset) continue
    let sha256 = asset.digest?.startsWith('sha256:') ? asset.digest.slice(7) : null
    if (!sha256) sha256 = (sums ??= await checksums(release)).get(asset.name) ?? null
    if (!sha256) throw new Error(`${asset.name} has no SHA-256 checksum`)
    assets[platform] = { name: asset.name, url: asset.browser_download_url, sha256, size: asset.size }
  }
  if (!Object.keys(INSTALLERS).some((platform) => assets[platform])) throw new Error(`${release.tag_name} has no installer`)
  const tauri = await latestTauri()
  if (tauri && isNewerTag(tauri.tag, release.tag_name.slice(1))) {
    for (const key of Object.keys(LANGUAGE_PACKS)) {
      if (assets[key]) tauri.assets[key] = { ...assets[key], tag: release.tag_name }
    }
    return tauri
  }
  return {
    version: release.tag_name.replace(/^v/, ''),
    tag: release.tag_name,
    publishedAt: release.published_at,
    releaseUrl: release.html_url,
    assets,
  }
}
