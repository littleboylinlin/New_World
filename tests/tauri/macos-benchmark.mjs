import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, readFile, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { arch, cpus, release, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { exportElectron, seedElectron } from './migration.mjs'
import { settings } from './native.mjs'
import { verifyPdf } from './pdf.mjs'

const command = promisify(execFile)
const samplePrefix = 'New World benchmark '
const probe = await readFile(new URL('./macos-benchmark-page.js', import.meta.url), 'utf8')
const reader = (await readFile(new URL('./reader-timings.mjs', import.meta.url), 'utf8')).replace(/^export /, '')
const print = (await readFile(new URL('./print-probe.js', import.meta.url), 'utf8')).replace(/^export /, '')

async function instrumentBaseline(baseline) {
  const path = join(baseline, 'desktop', 'main.cjs')
  let source = await readFile(path, 'utf8')
  const profile = "const appData = app.getPath('appData')"
  const window = '  const contents = mainWindow.webContents\n  harden(contents, mainWindow, true)'
  const whenReady = '  app.whenReady().then(async () => {'
  const openWindow = '  mainWindow = new BrowserWindow({'
  const pdf = '  const { canceled, filePath } = await dialog.showSaveDialog(window, {\n    title: t(\'main.savePdf\')'
  if (![profile, window, pdf, whenReady, openWindow].every((hook) => source.includes(hook))) throw new Error('The v0.32.0 benchmark hooks could not be attached')
  const script = `(${probe})(value => console.log(${JSON.stringify(samplePrefix)} + JSON.stringify(value)), (${print}), (${reader}))`
  source = `function benchmarkPhase(phase) {
  if (process.env.NEW_WORLD_MACOS_BENCHMARK) console.log(${JSON.stringify(samplePrefix)} + JSON.stringify({ stage: 'native', phase }))
}
benchmarkPhase('mainEntered')
${source}`
  source = source.replace(whenReady, `${whenReady}\n    benchmarkPhase('applicationReady')`)
  source = source.replace(openWindow, `  benchmarkPhase('windowRequested')\n${openWindow}`)
  source = source.replace(profile, `const appData = process.env.NEW_WORLD_MACOS_BENCHMARK || app.getPath('appData')
if (process.env.NEW_WORLD_MACOS_BENCHMARK) app.setPath('appData', appData)`)
  source = source.replace(pdf, pdf.replace('= await', "= process.env.NEW_WORLD_MACOS_BENCHMARK\n    ? { filePath: join(appData, 'export-smoke.pdf') }\n    : await"))
  source = source.replace(window, `  benchmarkPhase('windowCreated')
${window}
  if (process.env.NEW_WORLD_MACOS_BENCHMARK) {
    contents.on('console-message', (event) => {
      if (event.message?.startsWith(${JSON.stringify(samplePrefix)})) console.log(event.message)
    })
    contents.on('did-finish-load', () => {
      benchmarkPhase('documentLoaded')
      void contents.executeJavaScript(${JSON.stringify(script)})
    })
  }`)
  await writeFile(path, source)
}

async function dmgIn(directory) {
  const files = (await readdir(directory)).filter((file) => file.endsWith('.dmg'))
  if (files.length !== 1) throw new Error(`Expected one DMG in ${directory}`)
  return join(directory, files[0])
}

async function install(dmg, name, directory) {
  const mount = join(directory, 'mount')
  const app = join(directory, `${name}.app`)
  await mkdir(mount, { recursive: true })
  await command('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, dmg], { timeout: 30_000 })
  try {
    await command('/usr/bin/ditto', [join(mount, `${name}.app`), app], { timeout: 60_000 })
  } finally {
    await command('/usr/bin/hdiutil', ['detach', mount], { timeout: 30_000 })
  }
  return app
}

async function prepare(root, baseline, paragraphs) {
  await settings(root)
  const manifest = JSON.parse(await readFile(join(baseline, 'public', 'locales', 'manifest.json'), 'utf8'))
  const cache = join(root, 'NewWorld-languages', 'packs', manifest.version)
  await mkdir(cache, { recursive: true })
  await copyFile(join(baseline, 'public', 'locales', manifest.packs['zh-CN'].file), join(cache, 'zh-CN.json'))
  await seedElectron(root, undefined, { paragraphs })
  await exportElectron(root)
}

async function processes() {
  const { stdout } = await command('/bin/ps', ['-axo', 'pid=,ppid=,rss=,comm='])
  return stdout.trim().split('\n').flatMap((row) => {
    const match = row.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/)
    return match ? [{ id: Number(match[1]), parent: Number(match[2]), rss: Number(match[3]), command: match[4] }] : []
  })
}

async function memory(root, before, engine) {
  const current = await processes()
  const tree = new Set([root])
  while (true) {
    const size = tree.size
    for (const { id, parent } of current) if (tree.has(parent)) tree.add(id)
    if (tree.size === size) break
  }
  if (engine === 'tauri') {
    // WKWebView's XPC services are launched by launchd outside the application’s process tree.
    for (const { id, command } of current) {
      if (!before.has(id) && /(?:^|\/)com\.apple\.WebKit\.(?:WebContent|Networking|GPU)(?:\.Development)?$/.test(command)) tree.add(id)
    }
  }
  const owned = current.filter(({ id }) => tree.has(id))
  if (owned.length < 2) throw new Error(`Missing ${engine} renderer processes in the memory sample`)
  return { residentBytes: 1024 * owned.reduce((sum, row) => sum + row.rss, 0), processes: owned.length }
}

async function sample(executable, root, engine) {
  await unlink(join(root, 'export-smoke.pdf')).catch((error) => { if (error.code !== 'ENOENT') throw error })
  const before = new Set((await processes()).map(({ id }) => id))
  const start = performance.now()
  const app = spawn(executable, [], {
    env: { ...process.env, NEW_WORLD_DISABLE_INTRO: '1', NEW_WORLD_MACOS_BENCHMARK: root, NEW_WORLD_TAURI_TEST_APP_DATA: root },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exited = once(app, 'exit')
  void exited.catch(() => {})
  const timeout = setTimeout(() => app.kill(), 40_000)
  const log = createInterface({ input: app.stdout })
  let homepage
  let idle
  let measured
  const startupPhasesMs = {}
  try {
    for await (const line of log) {
      if (!line.startsWith(samplePrefix)) continue
      const result = JSON.parse(line.slice(samplePrefix.length))
      if (result.stage === 'ready') {
        homepage = { homepageMs: performance.now() - start, rendererMs: result.rendererMs, focused: result.focused }
        idle = delay(3000).then(() => memory(app.pid, before, engine))
        void idle.catch(() => {})
      } else if (result.stage === 'measured') {
        measured = result
      } else if (result.stage === 'failed') {
        throw new Error(`${engine}: ${result.error}`)
      } else if (result.stage === 'native') {
        startupPhasesMs[result.phase] ??= performance.now() - start
      }
    }
    const [code] = await exited
    if (code !== 0 || !measured || !homepage) throw new Error(`${engine} exited before completing the benchmark (code ${code})`)
    for (const phase of ['mainEntered', 'applicationReady', 'windowRequested', 'windowCreated', 'documentLoaded']) {
      if (!Object.hasOwn(startupPhasesMs, phase)) throw new Error(`${engine} did not report ${phase}`)
    }
    await verifyPdf(root)
    const { stage, ...metrics } = measured
    return { ...homepage, startupPhasesMs, ...metrics, idle: await idle }
  } finally {
    clearTimeout(timeout)
    log.close()
    if (app.exitCode === null && app.signalCode === null) app.kill()
    await exited.catch(() => {})
  }
}

async function bundleBytes(app) {
  const { stdout } = await command('/usr/bin/du', ['-sk', app])
  return Number(stdout.trim().split(/\s/)[0]) * 1024
}

async function compare(baseline, output) {
  await mkdir(output, { recursive: true })
  const names = ['electron', 'tauri']
  const packages = {
    electron: await dmgIn(join(baseline, 'dist-macos')),
    tauri: await dmgIn(resolve('src-tauri/target/release/bundle/dmg')),
  }
  const report = { arch: arch(), kernel: release(), cpu: cpus()[0]?.model, logicalProcessors: cpus().length,
    memoryBytes: totalmem(), packages: {}, installedBytes: {}, samples: { electron: [], tauri: [] },
    paragraphSamples: { electron: [], tauri: [] }, complete: false }
  const profiles = [
    { root: join(output, 'continuous-profile'), samples: report.samples, paragraphs: false },
    { root: join(output, 'paragraph-profile'), samples: report.paragraphSamples, paragraphs: true },
  ]
  try {
    const apps = {}
    for (const name of names) {
      const bundle = await install(packages[name], name === 'electron' ? 'New World' : 'New World Tauri', join(output, name))
      report.packages[name] = (await stat(packages[name])).size
      report.installedBytes[name] = await bundleBytes(bundle)
      apps[name] = join(bundle, 'Contents', 'MacOS', name === 'electron' ? 'New World' : 'new-world')
    }
    for (const { root, samples, paragraphs } of profiles) {
      await prepare(root, baseline, paragraphs)
      for (const name of names) await sample(apps[name], root, name)
      for (let trial = 0; trial < 5; trial++) {
        for (const name of trial % 2 ? [...names].reverse() : names) {
          samples[name].push(await sample(apps[name], root, name))
        }
      }
    }
    report.complete = true
  } finally {
    const json = JSON.stringify(report, null, 2) + '\n'
    await writeFile(join(output, 'macos-release-results.json'), json)
    console.log(json)
    for (const { root } of profiles) await rm(root, { recursive: true, force: true })
  }
}

const [action, baseline, output] = process.argv.slice(2)
if (action === 'instrument' && baseline) await instrumentBaseline(baseline)
else if (action === 'compare' && baseline && output) await compare(baseline, output)
else throw new Error('Use instrument <baseline> or compare <baseline> <output>')
