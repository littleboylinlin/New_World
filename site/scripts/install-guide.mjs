import {
  bridgeTag, firstTauriTag, installerName, isNewerTag, isStableTag, maxInstallerBytes,
  releasePages, tauriInstallerName,
} from '../../desktop/release.mjs'

const platforms = [
  ['windows-x64', 'windows', 'win32', 'x64', 'Windows x64', 'Windows x64'],
  ['macos-arm64', 'macos-arm64', 'darwin', 'arm64', 'Mac · Apple 芯片', 'Mac · Apple silicon'],
  ['macos-x64', 'macos-x64', 'darwin', 'x64', 'Mac · Intel 芯片', 'Mac · Intel'],
]
const tagUrl = tag => releasePages + 'tag/' + tag
const both = (zh, en) => '<span data-l="zh">' + zh + '</span><span data-l="en" lang="en">' + en + '</span>'

// Both the main page and the self-contained regional notice must agree with
// the actual Worker routes. Only render a checksum for a validated installer.
export function installationGuide(latest) {
  const { tag, assets } = latest
  if (!isStableTag(tag) || latest.version !== tag.slice(1) || latest.releaseUrl !== tagUrl(tag)) {
    throw new Error('Invalid release tag or URL for the installation guide')
  }
  let channel
  const rows = []
  for (const [key, route, system, arch, zh, en] of platforms) {
    const asset = assets[key]
    if (!asset) continue
    const tauri = asset.name === tauriInstallerName(tag, system, arch)
    const type = tauri ? 'Tauri' : 'Electron'
    if ((tauri ? isNewerTag(firstTauriTag, latest.version) : asset.name !== installerName(tag, system, arch))
      || (channel && channel !== type) || (asset.tag ?? tag) !== tag
      || asset.url !== releasePages + 'download/' + tag + '/' + asset.name
      || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > maxInstallerBytes
      || typeof asset.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(asset.sha256)) {
      throw new Error('Invalid installer for the installation guide: ' + key)
    }
    channel = type
    const path = '/download/' + route
    const size = (asset.size / 1048576).toFixed(2)
    rows.push('<li data-installer="' + key + '">' +
      '<a class="platform-link" href="' + path + '">' + both(zh, en) + '</a>' +
      '<span class="file-size">' + size + ' MiB · ' + asset.size + ' B</span>' +
      '<code>' + asset.name + '</code><code>SHA-256 <span>' + asset.sha256 + '</span></code>' +
      '<a href="' + path + '?from=mirror">' + both('国内镜像', 'China mirror') + '</a>' +
      '<a href="' + path + '?from=github">GitHub</a></li>')
  }
  if (!channel) throw new Error('The installation guide requires a platform installer')
  const tauri = channel === 'Tauri'
  const sums = tauri ? 'TAURI-SHA256SUMS.txt' : 'SHA256SUMS.txt'
  const install = tauri ? latest.releaseUrl : tagUrl(firstTauriTag)
  return {
    CHANNEL: channel,
    BRIDGE_TAG: bridgeTag,
    BRIDGE_URL: tagUrl(bridgeTag),
    INSTALL_URL: install,
    CHECKSUM_FILE: sums,
    CHECKSUM_URL: releasePages + 'download/' + tag + '/' + sums,
    INSTALLER_ROWS: rows.join('\n'),
    FALLBACK_LABEL: tauri ? both('桌面版下载', 'Desktop downloads') : both('Electron 过渡版', 'Electron migration'),
    INSTALL_HINT: tauri
      ? both('新安装选 Tauri。已有 Electron 书库？', 'New install? Choose Tauri. Using Electron?')
      : both('当前安装包供旧版迁移。新装请选 <a href="' + install + '">Tauri 桌面版</a>。', 'These installers are for Electron migration. For a new install, get <a href="' + install + '">Tauri</a>.'),
  }
}
