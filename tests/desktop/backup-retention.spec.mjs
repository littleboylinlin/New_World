import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { checkSafetyRetention, setBackupFolder } from './retention-flow.mjs'

test('Electron 保留过渡版的已核对保护副本，空库保护包不会触发自动删除', async () => {
  const home = await mkdtemp(join(tmpdir(), 'new-world-safety-ipc-'))
  let app
  try {
    await setBackupFolder(home)
    const args = ['.', '--disable-gpu']
    if (process.platform === 'linux') args.push('--no-sandbox')
    app = await electron.launch({
      args, env: { ...process.env, XDG_CONFIG_HOME: home, APPDATA: home, NEW_WORLD_DISABLE_INTRO: '1' },
    })
    const page = await app.firstWindow()
    await expect(page.locator('#main')).toBeVisible()
    await checkSafetyRetention(home, (fn, input) => page.evaluate(fn, input))
  } finally {
    await app?.close()
    await rm(home, { recursive: true, force: true })
  }
})
