import { t } from './i18n'
import type { Book, BookFile, ImportedBook } from './library'

/** Pause a batch after an infrastructure failure. Invalid inputs are still reported per file. */
export class FileImportPaused extends Error {}

function problem(error: unknown, fallback: string) {
  if (error instanceof FileImportPaused) return error
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return new FileImportPaused(t('library.localStorageIsFullTheLatestChangesWere'))
  }
  return new FileImportPaused(t(fallback))
}

// Aborting a wait does not itself undo an IndexedDB transaction. The caller
// owns that transaction and must check its result before reporting a failure.
export async function waitForImport<T>(job: Promise<T>, signal?: AbortSignal, ms = 120_000): Promise<T> {
  let timer: number | undefined
  let cancel: (() => void) | undefined
  try {
    return await Promise.race([job, new Promise<never>((_, reject) => {
      cancel = () => reject(signal!.reason)
      if (signal?.aborted) return cancel()
      signal?.addEventListener('abort', cancel, { once: true })
      timer = window.setTimeout(() => reject(new FileImportPaused(t('bookImport.timeout'))), ms)
    })])
  } finally {
    window.clearTimeout(timer)
    if (cancel) signal?.removeEventListener('abort', cancel)
  }
}

function request<T>(value: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    value.onsuccess = () => resolve(value.result)
    value.onerror = () => reject(value.error)
  })
}

function abort(tx?: IDBTransaction) {
  try { tx?.abort() } catch { /* Already aborted or committed. */ }
}

let verified = false

/** Some temporary browser profiles store strings successfully but reject File
 * values, sometimes without a transaction abort event. Use only synthetic bytes
 * in a separate database so a stuck probe cannot lock the author's library. */
export async function checkFileStorage(signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (verified || window.newWorldDesktop) return
  const name = 'new-world-file-probe-' + crypto.randomUUID()
  let db: IDBDatabase | undefined
  let tx: IDBTransaction | undefined
  let closed = false
  const check = async () => {
    const open = indexedDB.open(name, 1)
    open.onupgradeneeded = () => { open.result.createObjectStore('samples') }
    db = await request(open)
    if (closed) { db.close(); return }
    const sample = new File(['NW'], 'check.txt')
    const write = db.transaction('samples', 'readwrite', { durability: 'strict' })
    tx = write
    await new Promise<void>((resolve, reject) => {
      write.oncomplete = () => resolve()
      write.onabort = () => reject(write.error)
      const add = write.objectStore('samples').add({ blob: sample }, 1)
      add.onerror = () => reject(add.error)
    })
    if (closed) return
    const row = await request(db.transaction('samples').objectStore('samples').get(1))
    if (!(row?.blob instanceof Blob) || await row.blob.text() !== 'NW') throw new Error('File was not retained')
  }
  try {
    await waitForImport(check(), signal, 5000)
    verified = true
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    throw problem(error, 'bookImport.storageUnsupported')
  } finally {
    closed = true
    abort(tx)
    db?.close()
    // A broken engine may never acknowledge closing the failed transaction.
    // Do not keep the UI waiting for deletion of this isolated test database.
    try { indexedDB.deleteDatabase(name) } catch { /* No manuscript was stored. */ }
  }
}

async function saved(db: IDBDatabase, book: ImportedBook) {
  const tx = db.transaction(['books', 'files'])
  const [stored, file]: [Book | undefined, BookFile | undefined] = await Promise.all([
    request(tx.objectStore('books').get([book.library, book.id])),
    request(tx.objectStore('files').get([book.library, book.id])),
  ])
  if (!stored && !file) return false
  if (stored && stored.format !== 'draft' && stored.digest === book.digest
    && file?.blob instanceof Blob && file.blob.size === book.size) return true
  return undefined
}

/** One serialized check-and-add for both tables. A retry always checks the digest
 * in the same write transaction, including when the last result was uncertain. */
export async function storeImportedBook(db: IDBDatabase, book: ImportedBook, file: File, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const { library, digest, workId } = book
  const tx = db.transaction(['books', 'files'], 'readwrite', { durability: 'strict' })
  let duplicate: Book | undefined
  let invalidParent = false
  const job = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    // Observe request errors directly as well as the transaction's final event.
    tx.onerror = event => reject((event.target as IDBRequest)?.error ?? tx.error)
    const books = tx.objectStore('books')
    const files = tx.objectStore('files')
    const parent = workId ? books.get([library, workId]) : undefined
    const existing = books.index('byLibraryDigest').get([library, digest])
    existing.onsuccess = () => {
      try {
        if (parent && (library !== 'reference' || !parent.result || parent.result.workId)) {
          invalidParent = true
          return
        }
        duplicate = existing.result
        if (!duplicate) {
          books.add(book)
          files.add({ library, id: book.id, blob: file } satisfies BookFile)
        }
      } catch (error) {
        // A synchronous cloning/quota error after books.add must roll back that row.
        abort(tx)
        reject(error)
      }
    }
  })
  try {
    await waitForImport(job, signal, 60_000)
  } catch (error) {
    abort(tx)
    if (!signal?.aborted) verified = false
    // An abort may race a completed commit. A new overlapping transaction is
    // serialized after it. Treat a blocked or incomplete result as unknown.
    const written = await waitForImport(saved(db, book), undefined, 3000).catch(() => undefined)
    if (written === undefined) {
      verified = false
      throw new FileImportPaused(t('bookImport.unconfirmed'))
    }
    if (!written) {
      if (signal?.aborted) throw signal.reason
      throw problem(error, 'bookImport.storageFailed')
    }
  }
  if (invalidParent) throw new Error(t('library.theContinuationProjectHasBeenRemoved'))
  return duplicate ? { book: duplicate, duplicate: true } : { book, duplicate: false }
}
