import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { firstTauriTag, isNewerTag, isStableTag, mirrorInstallerUrl, readTauriTransition, releasePages, tauriInstallerName, tauriUpdateUrl } from '../desktop/release.mjs'

const platforms = [
  { key: 'windows-x86_64', os: 'win32', arch: 'x64', folder: 'nsis', installer: '-setup.exe' },
  { key: 'darwin-aarch64', os: 'darwin', arch: 'arm64', folder: 'dmg', installer: '.dmg' },
  { key: 'darwin-x86_64', os: 'darwin', arch: 'x64', folder: 'dmg', installer: '.dmg' },
]

function filesFor(tag, target) {
  const installer = tauriInstallerName(tag, target.os, target.arch)
  if (!installer) throw new Error('Unsupported Tauri release target')
  const archive = target.os === 'win32' ? installer : installer.replace(/\.dmg$/, '.app.tar.gz')
  return { installer, archive, signature: archive + '.sig' }
}

export function releaseFiles(tag) {
  return [...new Set(platforms.flatMap((platform) => Object.values(filesFor(tag, platform))))].sort()
}

export function manifestFor(tag, notes, date, signatures, assetUrl = (tag, name) => releasePages + 'download/' + tag + '/' + name) {
  if (!isStableTag(tag)) throw new Error('Expected a stable Tauri release tag')
  return {
    version: tag.slice(1),
    notes,
    pub_date: date,
    platforms: Object.fromEntries(platforms.map((platform) => {
      const { archive, signature } = filesFor(tag, platform)
      const signed = signatures[signature]
      if (!signed || signed.length > 4096 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signed)) {
        throw new Error(`Missing or invalid updater signature for ${platform.key}`)
      }
      const signedVersion = Buffer.from(signed, 'base64').toString('utf8').split('\n')
        .find((line) => line.startsWith('trusted comment:'))
        ?.split('\t').find((field) => field.startsWith('version:'))
      if (signedVersion !== 'version:' + tag.slice(1)) throw new Error('Signature version does not match ' + tag)
      return [platform.key, { url: assetUrl(tag, archive), signature: signed }]
    })),
  }
}

async function readSignatures(tag, directory) {
  const names = releaseFiles(tag).filter((name) => name.endsWith('.sig'))
  const pairs = await Promise.all(names.map(async (name) => [name, (await readFile(join(directory, name), 'utf8')).trim()]))
  return Object.fromEntries(pairs)
}

async function copyUnique(from, to, suffix) {
  const files = (await readdir(from)).filter((name) => name.endsWith(suffix))
  if (files.length !== 1) throw new Error(`Expected one ${suffix} in ${from}`)
  await copyFile(join(from, files[0]), to)
}

async function collect(tag, destination) {
  const target = platforms.find(({ os, arch }) => os === process.platform && arch === process.arch)
  if (!target) throw new Error('Unsupported build host')
  const { installer, archive, signature } = filesFor(tag, target)
  const source = 'src-tauri/target/release/bundle'
  const packages = join(source, target.folder)
  const updates = target.os === 'win32' ? packages : join(source, 'macos')
  const archiveSuffix = target.os === 'win32' ? target.installer : '.app.tar.gz'
  await mkdir(destination, { recursive: true })
  await copyUnique(packages, join(destination, installer), target.installer)
  if (archive !== installer) await copyUnique(updates, join(destination, archive), archiveSuffix)
  await copyUnique(updates, join(destination, signature), archiveSuffix + '.sig')
}

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function assemble(tag, destination, notesFile) {
  const notes = (await readFile(notesFile, 'utf8')).trim()
  const manifest = manifestFor(tag, notes, new Date().toISOString(), await readSignatures(tag, destination))
  await writeFile(join(destination, 'tauri-update.json'), JSON.stringify(manifest, null, 2) + '\n')
  const hashes = []
  for (const name of [...releaseFiles(tag), 'tauri-update.json']) {
    hashes.push(await sha256(join(destination, name)) + '  ' + name)
  }
  await writeFile(join(destination, 'TAURI-SHA256SUMS.txt'), hashes.join('\n') + '\n')
}

async function verifyPublished(tag, destination, releaseFile) {
  const release = JSON.parse(await readFile(releaseFile, 'utf8'))
  if (release.tag_name !== tag || release.draft !== false || release.prerelease !== false) throw new Error('Expected a published Tauri release')
  for (const name of [...releaseFiles(tag), 'tauri-update.json', 'TAURI-SHA256SUMS.txt']) {
    const asset = release.assets?.find((asset) => asset.name === name && asset.state === 'uploaded'
      && asset.browser_download_url === releasePages + 'download/' + tag + '/' + name)
    if (!asset || asset.digest !== 'sha256:' + await sha256(join(destination, name))) throw new Error('GitHub asset checksum mismatch for ' + name)
  }
  const manifest = JSON.parse(await readFile(join(destination, 'tauri-update.json'), 'utf8'))
  const signatures = await readSignatures(tag, destination)
  const expected = manifestFor(tag, manifest.notes, manifest.pub_date, signatures)
  if (manifest.version !== expected.version
    || JSON.stringify(manifest.platforms) !== JSON.stringify(expected.platforms)) throw new Error('Published updater manifest does not match the signed assets')
  const mirrored = manifestFor(tag, manifest.notes, manifest.pub_date, signatures, mirrorInstallerUrl)
  await writeFile(join(destination, 'tauri-update-mirror.json'), JSON.stringify(mirrored) + '\n')
  const { tag_name, draft, prerelease, body, published_at, assets } = release
  const shipped = new Set([...releaseFiles(tag), 'tauri-update.json', 'TAURI-SHA256SUMS.txt'])
  const reduced = assets.filter(({ name }) => shipped.has(name))
    .map(({ name, state, size, digest, browser_download_url }) => ({ name, state, size, digest, browser_download_url }))
  const installers = JSON.stringify({ tag_name, draft, prerelease, body, published_at, assets: reduced }) + '\n'
  await writeFile(join(destination, 'tauri-installers.json'), installers)
  if (tag === firstTauriTag) {
    for (const { os, arch } of platforms) {
      if (!readTauriTransition(release, os, arch)) throw new Error('One platform is missing from the bridge release')
    }
    await writeFile(join(destination, 'tauri-transition.json'), installers)
  }
}

export async function signingConfig(path, platform = process.platform) {
  const key = process.env.TAURI_UPDATER_PUBLIC_KEY?.trim()
  // A Tauri updater public key is base64-encoded minisign public-key text.
  if (!key || !/^[A-Za-z0-9+/]+={0,2}$/.test(key) || !Buffer.from(key, 'base64').toString('utf8').startsWith('untrusted comment:')) {
    throw new Error('Set TAURI_UPDATER_PUBLIC_KEY to the updater public key')
  }
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY) throw new Error('Set TAURI_SIGNING_PRIVATE_KEY')
  const config = {
    productName: 'New World',
    identifier: 'com.littleboylinlin.newworld',
    bundle: { createUpdaterArtifacts: true },
    plugins: { updater: { pubkey: key, endpoints: [tauriUpdateUrl], requireSignedVersion: true } },
  }
  if (platform === 'win32') {
    const thumbprint = process.env.TAURI_WINDOWS_CERTIFICATE_THUMBPRINT?.trim()
    if (thumbprint && !/^[0-9A-Fa-f]{40}$/.test(thumbprint)) throw new Error('Invalid Windows certificate thumbprint')
    if (thumbprint) config.bundle.windows = { certificateThumbprint: thumbprint, digestAlgorithm: 'sha256', timestampUrl: 'http://timestamp.digicert.com' }
    config.plugins.updater.windows = { installMode: 'quiet' }
  }
  if (platform === 'darwin') {
    const signingIdentity = process.env.APPLE_SIGNING_IDENTITY?.trim() || '-'
    if (signingIdentity !== '-' && !signingIdentity.startsWith('Developer ID Application:')) {
      throw new Error('Invalid macOS signing identity')
    }
    config.bundle.macOS = { signingIdentity }
  }
  await writeFile(path, JSON.stringify(config))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, argument, directory, notes] = process.argv.slice(2)
  if (command === 'version') {
    const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'))
    console.log(`v${config.version}`)
  } else if (command === 'config') {
    await signingConfig(argument)
  } else if (command === 'mirror-version') {
    // A manually re-mirrored release must never replace the channel with an older update.
    const current = JSON.parse(await readFile(directory, 'utf8'))
    if (!isStableTag(`v${current.version}`)) throw new Error('Invalid live Tauri update manifest')
    if (argument !== `v${current.version}` && !isNewerTag(argument, current.version)) {
      throw new Error('Cannot replace a newer Tauri update manifest')
    }
  } else {
    if (!isStableTag(argument)) throw new Error('Expected a stable Tauri tag')
    if (command === 'collect') await collect(argument, directory)
    else if (command === 'assemble') await assemble(argument, directory, notes)
    else if (command === 'verify-published') await verifyPublished(argument, directory, notes)
    else throw new Error('Invalid Tauri release command')
  }
}
