import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'

export const tauriBinary = resolve(process.env.NEW_WORLD_TAURI_BINARY || join(
  'src-tauri', 'target', 'debug', process.platform === 'win32' ? 'new-world.exe' : 'new-world',
))

export async function freePort() {
  const server = createServer()
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close((error) => error ? reject(error) : resolve(port))
    })
  })
}

export async function settings(root) {
  await mkdir(join(root, 'NewWorld-languages'), { recursive: true })
  await writeFile(join(root, 'NewWorld-languages', 'language.json'), JSON.stringify({ locale: 'zh-CN' }))
  await writeFile(join(root, 'NewWorld-backup.json'), JSON.stringify({ frequency: 'off', folder: join(root, 'saves') }))
}
