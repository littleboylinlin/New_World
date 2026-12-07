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
  local: [string, string][]
}

type Migration = { status: 'ready' } | { status: 'needs-staging' } | { status: 'staged' | 'importing'; manifest: Snapshot }

const names = ['new-world-library', 'new-world-ai-providers']
const chunkSize = 256 * 1024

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
        const tx = db.transaction(name, 'readwrite')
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

async function migrate() {
  let migration = await call<Migration>('legacyStatus')
  if (migration.status === 'needs-staging') {
    const status = document.createElement('p')
    status.className = 'shell main-content language-startup'
    status.setAttribute('role', 'status')
    status.textContent = '正在导入旧书库，请稍候。 / Importing your existing library…'
    document.body.append(status)
    introReady()
    try {
      await call('legacyPrepare')
      migration = await call<Migration>('legacyStatus')
    } finally {
      status.remove()
    }
  }
  if (migration.status === 'ready') return
  if (migration.status === 'needs-staging') throw new Error('legacy-reader-failed')
  const { manifest } = migration
  validate(manifest)
  if (migration.status === 'staged') {
    const existing = await indexedDB.databases()
    if (existing.some(({ name }) => name && names.includes(name))) throw new Error('existing-tauri-library')
    await call('legacyBegin')
  }
  // A failed import cannot have reached the app. Discard only the databases from that partial import.
  for (const database of manifest.databases) {
    const deleting = indexedDB.deleteDatabase(database.name)
    const deleted = request(deleting)
    await Promise.race([deleted, new Promise((_, reject) => {
      deleting.onblocked = () => reject(new Error('The migration database is in use'))
    })])
    await restoreDatabase(database)
  }
  for (const [key, value] of manifest.local) {
    if (key.startsWith('new-world:') && typeof value === 'string') localStorage.setItem(key, value)
  }
  await call('legacyFinish')
}

export async function prepareLegacyProfile(): Promise<boolean> {
  try {
    await migrate()
    return true
  } catch (error) {
    const panel = document.createElement('main')
    panel.className = 'shell main-content language-startup'
    panel.setAttribute('role', 'alert')
    const message = document.createElement('p')
    const explanation: Record<string, string> = {
      'legacy-in-use': '旧书库正在使用。请退出 Electron 版 New World，再重试。 / Quit the Electron version of New World and retry.',
      'legacy-reader-unavailable': '此安装包缺少旧书库读取组件。请重新安装完整的 Tauri 版 New World。 / Reinstall New World from the complete Tauri installer to recover the library reader.',
      'legacy-reader-failed': '无法读取旧书库。请退出 Electron 版 New World，再重试。 / The existing library could not be read. Quit the Electron version of New World and retry.',
      'pending-location': '请先在 Electron 完成存储位置切换，再关闭 Electron 并重试。 / Complete the storage move in Electron before retrying.',
      'existing-tauri-library': '检测到已有 Tauri 书库，已暂停导入。 / A Tauri library already exists. Import is paused.',
    }
    const reason = error instanceof Error ? error.message : ''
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
  }
}
