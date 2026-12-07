import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { archivePath, expectedLibrary, exportElectron, markerPath, seedElectron } from './migration.mjs'
import { settings, tauriBinary } from './native.mjs'
import { verifyPdf } from './pdf.mjs'

const windows = process.platform === 'win32'
const engine = windows ? 'WebView2' : 'WKWebView'
test.skip(!['darwin', 'win32'].includes(process.platform), 'Requires a packaged native Windows or macOS webview.')

async function run(root, pdf = false) {
  const output = join(root, 'native-smoke.json')
  await unlink(output).catch((error) => { if (error.code !== 'ENOENT') throw error })
  const app = spawn(tauriBinary, [], {
    env: { ...process.env, NEW_WORLD_TAURI_TEST_APP_DATA: root, NEW_WORLD_TAURI_NATIVE_SMOKE: '1', NEW_WORLD_DISABLE_INTRO: '1', ...(pdf ? { NEW_WORLD_TAURI_PDF_SMOKE: '1' } : {}) },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const exited = once(app, 'exit')
  try {
    await expect.poll(() => app.exitCode, { timeout: 35_000 }).toBe(0)
    const result = JSON.parse(await readFile(output, 'utf8'))
    expect(result.error).toBeUndefined()
    expect(result.engine).toContain('AppleWebKit')
    if (windows) expect(result.engine).toContain('Chrome')
    else expect(result.engine).not.toContain('Chrome')
    return result
  } finally {
    if (app.exitCode === null && app.signalCode === null) app.kill()
    await exited
  }
}

test(`${engine} 校验桥接版导出并保留原稿和偏好`, async () => {
  test.setTimeout(180_000)
  const root = await mkdtemp(join(tmpdir(), 'new-world-wkwebview-'))
  try {
    await settings(root)
    await seedElectron(root)
    expect((await run(root)).alert).toContain('请先打开一次旧版完成导出')
    await expect(access(markerPath(root))).rejects.toMatchObject({ code: 'ENOENT' })
    await exportElectron(root)
    const broken = (await readFile(archivePath(root), 'utf8')).replace('旧库手稿', '损坏数据')
    await writeFile(archivePath(root), broken)
    expect((await run(root)).alert).toContain('校验失败')
    await expect(access(markerPath(root))).rejects.toMatchObject({ code: 'ENOENT' })
    const checksum = await exportElectron(root)
    expect((await run(root)).library).toEqual(expectedLibrary)
    expect(JSON.parse(await readFile(markerPath(root), 'utf8'))).toMatchObject({ status: 'ready', importedSha256: checksum })
    await exportElectron(root)
    expect((await run(root)).library).toEqual(expectedLibrary)
    await access(archivePath(root))
    await access(join(root, 'NewWorld', 'IndexedDB'))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

test(`${engine} 写出带正文的两页 A4 PDF`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-world-wkwebview-pdf-'))
  try {
    await settings(root)
    await seedElectron(root)
    await exportElectron(root)
    expect((await run(root, true)).library).toEqual(expectedLibrary)
    await verifyPdf(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
