import { backupChecksum } from './backup-archive'
import { t } from './i18n'
import { committed, resultOf } from './library'

export type ProtectedRows = ReadonlyMap<string, readonly unknown[]>

// Blob I/O completes outside IndexedDB. Keep a request in flight, resuming the
// caller in the very same transaction. A stalled read must not lock the library.
async function duringTransaction<T>(store: IDBObjectStore, job: Promise<T>) {
  let done = false, failed = false
  let result!: T, error: unknown
  void job.then(value => { result = value }, cause => { failed = true; error = cause })
    .finally(() => { done = true })
  const deadline = performance.now() + 30_000
  while (!done) {
    if (performance.now() > deadline) throw new Error(t('backup.copyMismatch'))
    await resultOf(store.count())
  }
  if (failed) throw error
  return result
}

export async function sameBlob(a: Blob, b: Blob) {
  if (a.size !== b.size || a.type !== b.type) return false
  const block = 1024 * 1024
  for (let start = 0; start < a.size; start += block) {
    const [left, right] = await Promise.all([a, b].map(async file =>
      new Uint8Array(await file.slice(start, start + block).arrayBuffer())))
    if (left.length !== right.length || left.some((value, index) => value !== right[index])) return false
  }
  return true
}

function sameRows(a: unknown, b: unknown, blobs: [Blob, Blob][]): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (a instanceof Blob || b instanceof Blob) {
    if (!(a instanceof Blob && b instanceof Blob) || a.size !== b.size || a.type !== b.type) return false
    blobs.push([a, b])
    return true
  }
  if (a instanceof ArrayBuffer || b instanceof ArrayBuffer) {
    return a instanceof ArrayBuffer && b instanceof ArrayBuffer && sameRows(new Uint8Array(a), new Uint8Array(b), blobs)
  }
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    return a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i])
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameRows(x, b[i], blobs))
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key)
    && sameRows((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], blobs))
}

/** Compare inside the very transaction which will clear these stores. A same-revision edit, a
 * changed cover of the same length, or a new idea in another tab invalidates the safety ZIP. */
export async function checkProtectedRows(tx: IDBTransaction, snapshot: ProtectedRows) {
  const changed = () => new Error(t('backup.changedDuringProtection'))
  if (snapshot.size !== tx.objectStoreNames.length) throw changed()
  const blobs: [Blob, Blob][] = []
  for (const name of tx.objectStoreNames) {
    const rows = await resultOf(tx.objectStore(name).getAll())
    if (!sameRows(rows, snapshot.get(name), blobs)) throw changed()
  }
  for (const [before, current] of blobs) {
    if (!await duringTransaction(tx.objectStore('books'), sameBlob(before, current))) throw changed()
  }
}

// Separate from the library so clearing/replacing the library cannot invalidate its own
// protection. This keeps the library DB version readable by the transition desktop builds.
const store = 'copies'
interface SafetyCopy {
  id: string
  createdAt: number
  works: number
  encrypted: boolean
  size: number
  hashes: string[]
}

async function withSafety<T>(work: (db: IDBDatabase) => Promise<T>) {
  const request = indexedDB.open('new-world-restore-safety', 1)
  request.onupgradeneeded = () => {
    request.result.createObjectStore(store, { keyPath: 'id' })
    request.result.createObjectStore('blocks')
  }
  const db = await resultOf(request)
  try { return await work(db) } finally { db.close() }
}

// Safety metadata and blocks use separate short transactions. An individual
// request may succeed just before its transaction aborts. Do not authorize
// replacement (or a copy download) until that read has completed.
async function verifiedRead<T>(request: IDBRequest<T>) {
  const [value] = await Promise.all([resultOf(request), committed(request.transaction!)])
  return value
}

export function listSafetyCopies() {
  return withSafety(async db => {
    const rows: SafetyCopy[] = await verifiedRead(db.transaction(store).objectStore(store).getAll())
    return rows.sort((a, b) => b.createdAt - a.createdAt)
  })
}

export function removeSafetyCopy(id: string) {
  return withSafety(async db => {
    const tx = db.transaction([store, 'blocks'], 'readwrite', { durability: 'strict' })
    tx.objectStore(store).delete(id)
    tx.objectStore('blocks').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]))
    await committed(tx)
  })
}

// WebKit private contexts can reject IDB Blob writes or never finish the transaction.
// Keep bounded ArrayBuffers instead, and never fetch the whole history just to list it.
const blockBytes = 4 * 1024 * 1024

export function readSafetyCopy(copy: SafetyCopy) {
  return withSafety(async db => {
    const blocks: Blob[] = []
    for (const [index, hash] of copy.hashes.entries()) {
      const bytes = await verifiedRead(db.transaction('blocks').objectStore('blocks').get([copy.id, index]))
      if (!(bytes instanceof ArrayBuffer)) throw new Error(t('backup.copyMismatch'))
      const blob = new Blob([bytes])
      if (await backupChecksum(blob) !== hash) throw new Error(t('backup.copyMismatch'))
      blocks.push(blob)
    }
    const blob = new Blob(blocks, { type: 'application/zip' })
    if (blob.size !== copy.size) throw new Error(t('backup.copyMismatch'))
    return blob
  })
}

export async function preserveWebCopy(verified: Blob, works: number, encrypted: boolean, guard: () => void) {
  const id = crypto.randomUUID()
  const hashes: string[] = []
  // Publish every block and its manifest atomically. A killed tab, an aborted
  // transaction or a failed add cannot leave unlisted plaintext blocks behind.
  await withSafety(async db => {
    const tx = db.transaction([store, 'blocks'], 'readwrite', { durability: 'strict' })
    const copies = tx.objectStore(store)
    try {
      for (let start = 0; start < verified.size; start += blockBytes) {
        const block = verified.slice(start, start + blockBytes)
        const bytes = await duringTransaction(copies, block.arrayBuffer())
        guard()
        await resultOf(tx.objectStore('blocks').add(bytes, [id, hashes.length]))
        hashes.push(await duringTransaction(copies, backupChecksum(block)))
      }
      guard()
      await resultOf(copies.add({ id, createdAt: Date.now(), works, encrypted, size: verified.size, hashes } satisfies SafetyCopy))
      guard()
      await committed(tx)
    } catch (cause) {
      try { tx.abort() } catch { /* Already aborted. */ }
      throw cause
    }
  })
  try {
    const copy = (await listSafetyCopies()).find(row => row.id === id)
    if (!copy || !await sameBlob(verified, await readSafetyCopy(copy))) throw new Error(t('backup.copyMismatch'))
    guard()
  } catch (cause) {
    await removeSafetyCopy(id).catch(() => {})
    throw cause
  }
}
