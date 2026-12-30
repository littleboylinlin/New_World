import { cornerTip } from './corner-tips'
import { t } from './i18n'
import type { FolderEntry, FolderProject } from './projects/folder'

// Never write through a remembered directory handle. The browser offers no
// atomic "create only if absent" or "replace if still this exact version".
const databaseName = 'new-world-folder'
const legacyKey = 'folder'
const handleKey = 'read-only-folder'
interface FolderLink { handle: FileSystemDirectoryHandle; token: string }
interface FolderState {
  name: string | null
  permission: FolderPermission | null
  scanning: boolean
  checked: number
  checkedAt: number | null
  entries: FolderEntry[]
}

function empty(): FolderState {
  return { name: null, permission: null, scanning: false, checked: 0, checkedAt: null, entries: [] }
}

export const folderChanges = new EventTarget()
let state = empty()
let folder: FolderLink | null = null
let scan: AbortController | undefined
let generation = 0

export function folderSupported() {
  return !window.newWorldDesktop && typeof window.showDirectoryPicker === 'function'
}

export function folderState(): Readonly<FolderState> {
  return state
}

function update(fields: Partial<FolderState>) {
  state = { ...state, ...fields }
  folderChanges.dispatchEvent(new Event('change'))
}

function openStore() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('handles')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function link(handle: FileSystemDirectoryHandle): FolderLink {
  return { handle, token: crypto.randomUUID() }
}

// Move the legacy handle to a different key in one transaction. A cached old
// build opened later will no longer find its automatic write destination.
async function stored(value?: FolderLink | null, migrate = false) {
  const db = await openStore()
  try {
    const tx = db.transaction('handles', migrate || value !== undefined ? 'readwrite' : 'readonly')
    const store = tx.objectStore('handles')
    let current = value ?? null
    let migrated = false
    if (value === null) {
      // A stale tab must not detach a newer association chosen in another tab.
      const token = folder?.token
      const request = store.get(handleKey)
      request.onsuccess = () => {
        if (request.result?.token === token) {
          store.delete(handleKey)
          store.delete(legacyKey)
        }
      }
    } else if (value) {
      store.put(value, handleKey)
      store.delete(legacyKey)
    } else {
      const request = store.get(handleKey)
      request.onsuccess = () => { current = request.result ?? null }
      if (migrate) {
        const legacy = store.get(legacyKey)
        legacy.onsuccess = () => {
          if (!legacy.result) return
          if (!current) {
            current = link(legacy.result)
            store.put(current, handleKey)
          }
          store.delete(legacyKey)
          migrated = true
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
    return { current: current as FolderLink | null, migrated }
  } finally {
    db.close()
  }
}

async function permission(handle: FileSystemDirectoryHandle, ask = false): Promise<FolderPermission> {
  const options = { mode: 'read' } as const
  const current = await handle.queryPermission?.(options) ?? 'granted'
  return current !== 'granted' && ask ? await handle.requestPermission?.(options) ?? 'denied' : current
}

function select(next: FolderLink | null, access: FolderPermission | null) {
  scan?.abort()
  folder = next
  update({ ...empty(), name: next?.handle.name ?? null, permission: access })
}

async function inspect(selected: FolderLink, previous: FolderEntry[] = []) {
  scan?.abort()
  const controller = new AbortController()
  scan = controller
  update({ scanning: true, checked: 0, checkedAt: null, entries: [] })
  try {
    const { inspectDirectory } = await import('./projects/folder')
    const entries = await inspectDirectory(selected.handle, controller.signal, (checked) => {
      if (!controller.signal.aborted && checked % 10 === 0) update({ checked })
    })
    if (controller.signal.aborted) return
    if ((await stored()).current?.token !== selected.token) throw new Error(t('webFolder.linkChanged'))
    if (controller.signal.aborted) return
    const before = new Map(previous.map((entry) => [entry.name, 'bytesKey' in entry ? entry.bytesKey : null]))
    for (const entry of entries) {
      if ('bytesKey' in entry && before.has(entry.name)) entry.changed = before.get(entry.name) !== entry.bytesKey
    }
    update({ entries, checked: entries.length, checkedAt: Date.now() })
  } catch (error) {
    if (controller.signal.aborted) return
    if (error instanceof DOMException && error.name === 'NotAllowedError') update({ permission: 'denied' })
    throw error
  } finally {
    if (!controller.signal.aborted) update({ scanning: false })
  }
}

export async function chooseFolder() {
  const turn = ++generation
  const handle = await window.showDirectoryPicker!({ id: 'new-world', mode: 'read' })
  if (await permission(handle, true) !== 'granted') throw new DOMException('Permission denied', 'NotAllowedError')
  if (turn !== generation) return
  const selected = link(handle)
  await stored(selected)
  if (turn !== generation) return
  select(selected, 'granted')
  await inspect(selected)
}

export async function reconnectFolder() {
  const selected = folder
  if (!selected) return
  const turn = ++generation
  const access = await permission(selected.handle, true)
  if (turn !== generation) return
  const previous = state.entries
  select(selected, access)
  if (access !== 'granted') throw new DOMException('Permission denied', 'NotAllowedError')
  await inspect(selected, previous)
}

export async function forgetFolder() {
  ++generation
  scan?.abort()
  update({ scanning: false, checkedAt: null, entries: [] })
  await stored(null)
  select(null, null)
}

/** Revalidate the selected file before preview and again at confirmation.
 * Only the validated preview is imported, never a subsequently re-read replacement. */
export async function checkedFolderFile(project: FolderProject) {
  const selected = folder
  const changed = () => new Error(t('webFolder.fileChanged'))
  if (!selected || !state.entries.includes(project)) throw changed()
  const { folderBytesKey } = await import('./projects/folder')
  let file: File
  try {
    const handle = await selected.handle.getFileHandle(project.name)
    file = await handle.getFile()
    if (await folderBytesKey(file) !== project.bytesKey) throw changed()
  } catch {
    throw changed()
  }
  if ((await stored()).current?.token !== selected.token || !state.entries.includes(project)) throw new Error(t('webFolder.linkChanged'))
  return file
}

export async function mountFolderAccess() {
  if (window.newWorldDesktop) return
  const turn = generation
  try {
    const { current, migrated } = await stored(undefined, true)
    if (!current || turn !== generation) return
    const access = await permission(current.handle).catch(() => 'denied' as const)
    if (turn !== generation) return
    select(current, access)
    if (migrated) {
      const close = () => tip.remove()
      const tip = cornerTip('folder-paused', t('webFolder.migration'), [
        { label: t('webFolder.review'), run: () => { location.hash = '#/settings/storage'; close() } },
        { label: t('webStorage.understood'), primary: true, run: close },
      ], close)
    }
  } catch {
    // A missing/unavailable handle store must never prevent opening a local library.
  }
}
