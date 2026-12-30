import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { bridgeTag, firstTauriTag, tauriInstallerName } from '../../desktop/release.mjs'

// Versioned examples are fine. New users and the legacy update path must stay distinct.
for (const name of ['README.md', 'README.en.md']) {
  test(`${name} 不写死当前版本号`, async () => {
    const text = await readFile(new URL(`../../${name}`, import.meta.url), 'utf8')
    assert.doesNotMatch(text, /New World v\d+\.\d+/, 'the opening names no version')
    assert.doesNotMatch(text, /当前正式版[^。]*v\d+\.\d+|current stable release[^.]*v\d+\.\d+/i, 'the download section names no version')
    assert.match(text, /releases\/latest/, 'it links to the latest release')
  })

  test(name + ' 区分首次安装、旧桌面迁移及网页备份，双源与实际平台文件名一致', async () => {
    const text = await readFile(new URL('../../' + name, import.meta.url), 'utf8')
    const en = name === 'README.en.md'
    for (const line of text.split('\n').filter(line => line.includes('/releases/latest'))) {
      assert.ok(line.includes('/releases/tag/' + bridgeTag) && line.includes('Electron'), 'Latest stays on the Electron path')
    }
    assert.ok(text.includes('/releases/tag/' + firstTauriTag))
    assert.ok(text.includes('/releases/download/' + firstTauriTag + '/TAURI-SHA256SUMS.txt'))
    assert.ok(text.includes('/releases/download/' + bridgeTag + '/SHA256SUMS.txt'))
    for (const [platform, arch, route] of [['win32', 'x64', 'windows'], ['darwin', 'arm64', 'macos-arm64'], ['darwin', 'x64', 'macos-x64']]) {
      const filename = tauriInstallerName(firstTauriTag, platform, arch)
      const line = text.split('\n').find(line => line.includes(filename))
      for (const source of ['mirror', 'github']) assert.ok(line?.includes('https://writenewworld.com/download/' + route + '?from=' + source), filename + ' ' + source)
    }
    assert.ok(text.includes(en ? 'Download and install the new version' : '下载并安装新版'))
    assert.ok(text.includes(en ? 'untested' : '未实测'))
    assert.ok(text.includes('https://writenewworld.com/app/'))
    assert.ok(text.includes('docs/desktop-candidate.md'))
    assert.doesNotMatch(text, /where each work is written|每部作品以.*自动保存写入/)
  })
}
