import { readFile } from 'node:fs/promises'
import { expect } from './app-test.mjs'

// Replace only the picker and permission prompts. File contents, directory entries,
// IndexedDB handles and file snapshots use the browser's real origin-private FS.
export async function pickerInOpfs(context) {
  await context.addInitScript(() => {
    window.showSaveFilePicker = undefined
    window.accessModes = []
    window.folderMutations = []
    window.showDirectoryPicker = async ({ mode }) => {
      window.accessModes.push(mode)
      return (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true })
    }
    const prototype = FileSystemDirectoryHandle.prototype
    prototype.queryPermission = async ({ mode }) => {
      window.accessModes.push(mode)
      return sessionStorage.getItem('folderPermission') || 'granted'
    }
    prototype.requestPermission = async ({ mode }) => {
      window.accessModes.push(mode)
      const answer = window.permissionAnswer || 'granted'
      sessionStorage.setItem('folderPermission', answer)
      return answer
    }
    for (const [type, name] of [[prototype, 'removeEntry'], [prototype, 'getFileHandle'], [FileSystemFileHandle.prototype, 'createWritable']]) {
      const original = type[name]
      type[name] = function (...args) {
        if (!window.seeding && (name !== 'getFileHandle' || args[1]?.create)) window.folderMutations.push(name)
        return original.apply(this, args)
      }
    }
  })
}

export async function seedFolder(page, files, remember = false) {
  await page.evaluate(async ({ contents, remember }) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true })
    window.seeding = true
    try {
      for (const [name, data] of Object.entries(contents)) {
        const file = await folder.getFileHandle(name, { create: true })
        const writer = await file.createWritable()
        await writer.write(Uint8Array.from(atob(data), c => c.charCodeAt(0)))
        await writer.close()
      }
      if (remember) {
        await new Promise((resolve, reject) => {
          const request = indexedDB.open('new-world-folder', 1)
          request.onupgradeneeded = () => request.result.createObjectStore('handles')
          request.onsuccess = () => {
            const tx = request.result.transaction('handles', 'readwrite')
            tx.objectStore('handles').put(folder, 'folder')
            tx.oncomplete = () => { request.result.close(); resolve() }
            tx.onabort = () => reject(tx.error)
          }
          request.onerror = () => reject(request.error)
        })
      }
    } finally {
      window.seeding = false
    }
  }, { contents: Object.fromEntries(Object.entries(files).map(([name, data]) => [name, data.toString('base64')])), remember })
}

// Compare actual bytes, including invalid UTF-8 and ZIP metadata, not decoded text.
export const folderFiles = (page) => page.evaluate(async () => {
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true })
  const files = {}
  for await (const entry of folder.values()) {
    const bytes = new Uint8Array(await (await entry.getFile()).arrayBuffer())
    let text = ''
    for (const b of bytes) text += String.fromCharCode(b)
    files[entry.name] = btoa(text)
  }
  return files
})

export async function expectUntouched(page, before) {
  expect(await page.evaluate(() => window.folderMutations)).toEqual([])
  expect(await folderFiles(page)).toEqual(before)
  expect(await page.evaluate(() => window.accessModes.every(mode => mode === 'read'))).toBe(true)
}

export async function exportedProject(page) {
  await page.goto('/#/writing')
  await page.locator('.book-menu-toggle').first().click()
  await page.getByRole('menuitem', { name: '导出 New_World 工程（.newworld）' }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '保存工程', exact: true }).click()
  const bytes = await readFile(await (await download).path())
  await expect(page.getByRole('dialog')).toHaveCount(0)
  return bytes
}

export const bookCount = (page) => page.evaluate(() => new Promise((resolve, reject) => {
  const request = indexedDB.open('new-world-library')
  request.onsuccess = () => {
    const count = request.result.transaction('books').objectStore('books').count()
    count.onsuccess = () => { request.result.close(); resolve(count.result) }
  }
  request.onerror = () => reject(request.error)
}))
