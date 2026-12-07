import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, test } from '@playwright/test'
import { desktopProviderFlow } from './provider-flow.mjs'

test('Electron 主进程请求无需 CORS，取消关闭连接，v1 仍独立', async () => {
  const home = await mkdtemp(join(tmpdir(), 'new-world-provider-ipc-'))
  let app
  try {
    await mkdir(join(home, 'NewWorld-languages'), { recursive: true })
    await writeFile(join(home, 'NewWorld-languages', 'language.json'), JSON.stringify({ locale: 'zh-CN' }))
    const args = ['.', '--disable-gpu']
    if (process.platform === 'linux') args.push('--no-sandbox')
    app = await electron.launch({
      args, env: { ...process.env, XDG_CONFIG_HOME: home, APPDATA: home, NEW_WORLD_DISABLE_INTRO: '1' },
    })
    const page = await app.firstWindow()
    await desktopProviderFlow((fn, arg) => page.evaluate(fn, arg), { supportsIncomingApi: true })
  } finally {
    await app?.close()
    await rm(home, { recursive: true, force: true })
  }
})
