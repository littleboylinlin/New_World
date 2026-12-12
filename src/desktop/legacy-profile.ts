import { introReady } from '../intro'
import { call } from './tauri'

interface Store {
  name: string
  keyPath: string | string[] | null
  autoIncrement: boolean
  indexes: { name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }[]
  start: number
  end: number
}

interface Snapshot {
  databases: { name: string; version: number; stores: Store[] }[]
  records: number
  local: Preferences
}

type Preferences = [string, string][]
type Migration = { status: 'ready'; preferenceReceipt?: string | null } | { status: 'relaunch' } | { status: 'staged' | 'importing'; manifest: Snapshot }

const names = ['new-world-library', 'new-world-ai-providers']
const chunkSize = 256 * 1024
const preferenceReceiptKey = 'tauri:legacy-preferences'

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result)
    operation.onerror = () => reject(operation.error)
  })
}

async function decode(value: unknown): Promise<unknown> {
  if (!Array.isArray(value)) return value
  const [type, data, size, mime, name, lastModified] = value
  switch (type) {
    case 'undefined': return undefined
    case 'number': return Number(data)
    case 'date': return new Date(data)
    case 'object': {
      const entries: [string, unknown][] = []
      for (const [key, child] of data) entries.push([key, await decode(child)])
      return Object.fromEntries(entries)
    }
    case 'array': {
      const items = []
      for (const child of data) items.push(await decode(child))
      return items
    }
    case 'blob':
    case 'file':
    case 'bytes':
    case 'buffer': {
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid migration binary size')
      const chunks: Uint8Array<ArrayBuffer>[] = []
      for (let offset = 0; offset < size; offset += chunkSize) {
        const base64 = await call<string>('legacyBytes', data, offset, Math.min(chunkSize, size - offset))
        const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
        chunks.push(bytes)
      }
      const blob = new Blob(chunks, { type: mime })
      if (type === 'file') return new File([blob], name, { type: mime, lastModified })
      if (type === 'blob') return blob
      const buffer = await blob.arrayBuffer()
      return type === 'buffer' ? buffer : new Uint8Array(buffer)
    }
    default: throw new Error('Unknown migration record type')
  }
}

function validate(snapshot: Snapshot) {
  let next = 0
  const seen = new Set<string>()
  for (const { name, version, stores } of snapshot.databases) {
    if (!names.includes(name) || seen.has(name) || !Number.isSafeInteger(version) || version < 1) {
      throw new Error('Invalid migration database')
    }
    seen.add(name)
    for (const store of stores) {
      if (store.start !== next || !Number.isSafeInteger(store.end) || store.end < next) {
        throw new Error('Invalid migration record sequence')
      }
      next = store.end
    }
  }
  if (next !== snapshot.records || !Array.isArray(snapshot.local)) throw new Error('Incomplete profile snapshot')
}

async function restoreDatabase({ name, version, stores }: Snapshot['databases'][number]) {
  const opening = indexedDB.open(name, version)
  opening.onupgradeneeded = () => {
    for (const { name, keyPath, autoIncrement, indexes } of stores) {
      const store = opening.result.createObjectStore(name, { keyPath, autoIncrement })
      for (const { name, keyPath, unique, multiEntry } of indexes) {
        store.createIndex(name, keyPath, { unique, multiEntry })
      }
    }
  }
  const db = await request(opening)
  try {
    for (const { name, start, end } of stores) {
      for (let index = start; index < end; index += 1) {
        const [encodedKey, encodedValue] = await call<[unknown, unknown]>('legacyRecord', index)
        const key = await decode(encodedKey) as IDBValidKey
        const value = await decode(encodedValue)
        const tx = db.transaction(name, 'readwrite', { durability: 'strict' })
        const finished = new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error)
        })
        const store = tx.objectStore(name)
        if (store.keyPath === null) store.add(value, key)
        else store.add(value)
        await finished
      }
    }
  } finally {
    db.close()
  }
}

function restoreMissingPreferences(preferences: Preferences) {
  for (const [key, value] of preferences) {
    if (key.startsWith('new-world:') && typeof value === 'string' && localStorage.getItem(key) === null) {
      localStorage.setItem(key, value)
    }
  }
}

async function migrate() {
  const migration = await call<Migration>('legacyStatus')
  if (migration.status === 'relaunch') return 'relaunch'
  if (migration.status === 'ready') {
    const receipt = migration.preferenceReceipt
    if (receipt) {
      const preferences = await call<Preferences | null>('legacyPreferences', localStorage.getItem(preferenceReceiptKey) === receipt)
      if (preferences) {
        restoreMissingPreferences(preferences)
        localStorage.setItem(preferenceReceiptKey, receipt)
      }
    }
    return 'ready'
  }
  const { manifest } = migration
  validate(manifest)
  if (migration.status === 'staged') {
    const existing = await indexedDB.databases()
    if (existing.some(({ name }) => name && names.includes(name))) throw new Error('existing-tauri-library')
    await call('legacyBegin')
  }
  // A failed import cannot have reached the app. Discard only the databases from that partial import.
  for (const name of names) {
    const deleting = indexedDB.deleteDatabase(name)
    const deleted = request(deleting)
    await Promise.race([deleted, new Promise((_, reject) => {
      deleting.onblocked = () => reject(new Error('The migration database is in use'))
    })])
  }
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('new-world:')) localStorage.removeItem(key)
  }
  for (const database of manifest.databases) await restoreDatabase(database)
  // The app's normal schema upgrade must finish before views and desktop commands can open the library.
  const { openDatabase } = await import('../library')
  await openDatabase()
  restoreMissingPreferences(manifest.local)
  const receipt = await call<string | null>('legacyFinish')
  if (receipt) localStorage.setItem(preferenceReceiptKey, receipt)
}

export async function prepareLegacyProfile(): Promise<boolean> {
  const status = document.createElement('p')
  status.className = 'shell main-content language-startup'
  status.setAttribute('role', 'status')
  status.textContent = '正在检查书库，请稍候。 / Checking your library…'
  document.body.append(status)
  const introTimer = window.setTimeout(introReady, 600)
  let relaunching = false
  try {
    if (await migrate() === 'relaunch') {
      relaunching = true
      return false
    }
    return true
  } catch (error) {
    const panel = document.createElement('main')
    panel.className = 'shell main-content language-startup'
    panel.setAttribute('role', 'alert')
    const message = document.createElement('p')
    const explanation: Record<string, string> = {
      'legacy-export-missing': '请先打开一次旧版完成导出（Electron v0.32.1），然后重试。 / Open the previous Electron release (v0.32.1) once to export your library, then retry.',
      'legacy-export-invalid': '迁移文件不完整或校验失败。请重新打开 Electron v0.32.1 生成导出，再重试。 / The export could not be verified. Reopen Electron v0.32.1 to export again, then retry.',
      'pending-location': '请先在 Electron 完成存储位置切换，再关闭 Electron 并重试。 / Complete the storage move in Electron before retrying.',
      'existing-tauri-library': '检测到已有 Tauri 书库，已暂停导入。 / A Tauri library already exists. Import is paused.',
    }
    const reason = error instanceof Error ? error.message : ''
    if (!Object.hasOwn(explanation, reason)) console.error('New World library startup:', error)
    message.textContent = explanation[reason] ?? '无法读取迁移数据。 / Could not read migration data.'
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'button button-primary'
    retry.textContent = 'Retry / 重试'
    retry.onclick = () => location.reload()
    const quit = document.createElement('button')
    quit.type = 'button'
    quit.className = 'button button-quiet'
    quit.textContent = 'Quit / 退出'
    quit.onclick = () => window.newWorldDesktop?.closeWindow()
    panel.append(message, retry, quit)
    document.body.replaceChildren(panel)
    introReady()
    return false
  } finally {
    window.clearTimeout(introTimer)
    if (!relaunching) status.remove()
  }
}
