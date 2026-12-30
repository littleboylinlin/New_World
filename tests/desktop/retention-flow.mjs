import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'

export function setBackupFolder(root) {
  return writeFile(join(root, 'NewWorld-backup.json'), JSON.stringify({
    frequency: 'off', folder: join(root, 'saves'), retention: { 'before-restore': 5 },
  }))
}

// The renderer separately exercises the ZIP reader. These distinct byte markers
// exercise publication, receipts and the per-write rotation decision across IPC.
export async function checkSafetyRetention(root, evaluate) {
  const folder = join(root, 'saves')
  const names = Array.from({ length: 7 }, (_, i) => 'New-World-before-restore-2030-04-0' + (i + 1) + '-010101.zip')
  const send = (day, rotate) => evaluate(async ({ name, day, rotate }) => {
    const api = window.newWorldDesktop
    const settings = await api.getBackupState()
    await api.saveBackup(name, new Uint8Array([80, 75, day]), true, settings.writeToken, rotate)
  }, { name: names[day - 1], day, rotate })
  for (let day = 1; day <= 6; day++) await send(day, true)
  expect((await readdir(folder)).sort()).toEqual(names.slice(1, 6))
  await send(7, false)
  expect((await readdir(folder)).sort()).toEqual(names.slice(1))
  for (let i = 1; i < names.length; i++) {
    expect(Array.from(await readFile(join(folder, names[i])))).toEqual([80, 75, i + 1])
  }
}
