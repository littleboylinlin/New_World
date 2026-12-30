import { countsCommitted } from './documents/count-cache'
import { t } from './i18n'
import { ConfirmStateConflictError, computeSourceDeleteFingerprint, computeWorkDeleteFingerprint } from './confirm-state'
import { checkFileStorage, storeImportedBook, waitForImport } from './file-import-storage'
import { fileFormat, maxImportSize } from './formats'
import type { Format } from './formats'
import type { ChapterRecord, DocumentContent, Edition } from './documents/model'
import type { ReadingAnnotations } from './annotations/model'
import type { Idea } from './ideas'
import { MetadataError, validateWorkMetadata } from './work-metadata'
import type { WorkMetadata } from './work-metadata'
import { taskStores, TaskDataError } from './tasks/model'
import { announceStoryChange } from './story-settings/changes'
import type { StoryBoard, StoryCard } from './story-settings/model'
import type { Foreshadowing } from './foreshadowing/model'

export type LibraryId = 'original' | 'reference'

interface BookIdentity {
  metadata?: WorkMetadata
  library: LibraryId
  id: string
  title: string
  importedAt: number
  workId?: string
  /** Set while the work is archived: kept out of its library's shelf but otherwise unchanged. */
  archivedAt?: number
  /** A cover image the writer chose, stored exactly as uploaded. Without one the shelf draws the default cover. */
  cover?: Blob
}

export interface ImportedBook extends BookIdentity {
  readingAnnotations?: Record<string, ReadingAnnotations>
  originalName: string
  format: Format
  size: number
  digest: string
}

export interface WrittenBook extends BookIdentity {
  format: 'draft'
}

export type Book = ImportedBook | WrittenBook

export interface BookFile {
  library: LibraryId
  id: string
  blob: Blob
}

// A deleted item keeps every record it owned, so restoring puts the same rows back.
export interface TrashEntry {
  id: string
  kind: 'book' | 'original' | 'edition' | 'chapter' | 'idea' | 'storyCard'
  library: LibraryId
  bookId: string
  title: string
  deletedAt: number
  books: Book[]
  files: BookFile[]
  editions: Edition[]
  chapters: ChapterRecord[]
  ideas?: Idea[]
  storyBoard?: StoryBoard
  storyCard?: StoryCard
  foreshadowing?: Foreshadowing[]
  position?: { editionId: string; index: number }
}

/** `writing` keeps the text from before ordinary saves: every ten minutes of writing, and before large changes. */
export type RevisionSource = 'ai' | 'user-restore' | 'writing'

export interface ChapterRevision {
  id: string
  library: LibraryId
  bookId: string
  editionId: string
  chapterId: string
  chapterTitle: string
  editionName: string
  chapterRevision: number
  /** Inline content (legacy v0.15.1 rows/backups or direct callers); omitted when stored in `revisionBlobs`. */
  content?: DocumentContent
  /** Inline preview text (legacy v0.15.1 rows); reconstructed dynamically from `blobHash` otherwise. */
  plainText?: string
  /** Content-addressed reference to deduplicated compressed payload in `revisionBlobs`. */
  blobHash?: string
  rawBytes?: number
  storedBytes?: number
  words: number
  createdAt: number
  source: RevisionSource
  clientId?: string
  clientName?: string
  action: string
  contentHash: string
}

export interface RevisionBlobRecord {
  hash: string
  encoding: 'gzip' | 'json'
  data: Uint8Array
  rawBytes: number
  storedBytes: number
  createdAt: number
}

export interface IdeaRevision {
  id: string
  ideaId: string
  text: string
  library?: LibraryId
  bookId?: string
  usedAt?: number
  ideaCreatedAt: number
  createdAt: number
  source: RevisionSource
  clientId?: string
  clientName?: string
  action: string
  contentHash: string
}

export interface AiChapterBaseline {
  clientId: string
  library: LibraryId
  bookId: string
  editionId: string
  chapterId: string
  peakWords: number
  anchorWords: number
  anchorText: string
  updatedAt: number
}

export const libraryChanges = new EventTarget()
export const libraryStores = ['books', 'files', 'editions', 'chapters', 'trash', 'storyBoards', 'foreshadowing']

let connection: Promise<IDBDatabase> | undefined
export const maxTitleLength = 255

export function openLibrary(name: string, trialProof?: string) {
  const request = indexedDB.open(name, 15)
  request.onupgradeneeded = (event) => {
    const db = request.result
    if (trialProof) {
      // Never use an existing database for a trial, even on an identifier collision.
      if (event.oldVersion !== 0) { request.transaction!.abort(); return }
      db.createObjectStore(trialProof)
    }
    if (event.oldVersion < 1) {
      const books = db.createObjectStore('books', { keyPath: ['library', 'id'] })
      books.createIndex('byLibrary', 'library')
      books.createIndex('byLibraryDigest', ['library', 'digest'], { unique: true })
      db.createObjectStore('files', { keyPath: ['library', 'id'] })
    }
    if (event.oldVersion < 2) {
      const editions = db.createObjectStore('editions', { keyPath: ['library', 'bookId', 'id'] })
      editions.createIndex('byBook', ['library', 'bookId'])
      editions.createIndex('byName', ['library', 'bookId', 'name'], { unique: true })
      const chapters = db.createObjectStore('chapters', { keyPath: ['library', 'bookId', 'editionId', 'id'] })
      chapters.createIndex('byBook', ['library', 'bookId'])
      chapters.createIndex('byEdition', ['library', 'bookId', 'editionId'])
    }
    if (event.oldVersion < 3) db.createObjectStore('trash', { keyPath: 'id' })
    // Daily writing activity is global history, so it stays out of libraryStores and survives book deletion.
    if (event.oldVersion < 4) db.createObjectStore('writingDays', { keyPath: 'date' })
    // Ideas noted down for later, with or without a work they belong to.
    if (event.oldVersion < 5) db.createObjectStore('ideas', { keyPath: 'id' })
    if (event.oldVersion < 6) {
      // Pre-edit chapter snapshots and persistent AI cumulative-loss baselines survive restarts.
      const revisions = db.createObjectStore('revisions', { keyPath: 'id' })
      revisions.createIndex('byChapter', ['library', 'bookId', 'editionId', 'chapterId'])
      revisions.createIndex('byEdition', ['library', 'bookId', 'editionId'])
      revisions.createIndex('byBook', ['library', 'bookId'])
      const baselines = db.createObjectStore('aiBaselines', {
        keyPath: ['clientId', 'library', 'bookId', 'editionId', 'chapterId'],
      })
      baselines.createIndex('byEdition', ['library', 'bookId', 'editionId'])
      baselines.createIndex('byBook', ['library', 'bookId'])
    }
    if (event.oldVersion < 7) {
      // Content-addressed compressed payloads deduplicate chapter snapshots across edits and restores.
      db.createObjectStore('revisionBlobs', { keyPath: 'hash' })
      // Pre-edit snapshots for ideas ensure AI note edits are recoverable and atomic.
      const ideaRevisions = db.createObjectStore('ideaRevisions', { keyPath: 'id' })
      ideaRevisions.createIndex('byIdea', 'ideaId')
      ideaRevisions.createIndex('byBook', ['library', 'bookId'])
    }
    if (event.oldVersion < 8) {
      // Project copies own independent source records even when the original bytes match.
      // importBook still checks this index inside its serialized readwrite transaction.
      const books = request.transaction!.objectStore('books')
      books.deleteIndex('byLibraryDigest')
      books.createIndex('byLibraryDigest', ['library', 'digest'])
    }
    if (event.oldVersion < 9) {
      for (const name of taskStores) db.createObjectStore(name, { keyPath: 'id' })
    }
    if (event.oldVersion < 10) request.transaction!.objectStore('trash').createIndex('byDeletedAt', 'deletedAt')
    // Writing styles for the AI, and which style each work uses by default. Backups carry them.
    if (event.oldVersion < 11) db.createObjectStore('writingStyles', { keyPath: 'id' })
    if (event.oldVersion < 12) request.transaction!.objectStore('trash').createIndex('byWorkKind', ['library', 'bookId', 'kind'])
    if (event.oldVersion < 13) db.createObjectStore('storyBoards', { keyPath: ['library', 'bookId'] })
    if (event.oldVersion < 14) db.createObjectStore('bookChats', { keyPath: 'id' }).createIndex('byBook', ['library', 'bookId'])
    if (event.oldVersion < 15) {
      const foreshadowing = db.createObjectStore('foreshadowing', { keyPath: ['library', 'bookId', 'id'] })
      foreshadowing.createIndex('byBook', ['library', 'bookId'])
    }
  }
  return request
}

export function openDatabase() {
  if (connection) return connection
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = openLibrary('new-world-library')
    let blocked = false
    request.onsuccess = () => {
      const db = request.result
      const disconnect = () => {
        db.close()
        if (connection === opening) connection = undefined
      }
      db.onversionchange = disconnect
      db.onclose = disconnect
      if (blocked) disconnect()
      else resolve(db)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => {
      blocked = true
      reject(new Error(t('library.anotherNewWorldPageIsUsingAnOlder')))
    }
  })
  connection = opening
  void opening.catch(() => {
    if (connection === opening) connection = undefined
  })
  return opening
}

export function resultOf<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      try { countsCommitted(transaction) } catch { /* Statistics never decide if a save committed. */ }
      resolve()
    }
    transaction.onabort = () => reject(transaction.error ?? new Error(t('library.theLibraryOperationWasInterrupted')))
  })
}

// Run a write step inside an IndexedDB callback. A thrown error aborts the transaction and is reported as is.
export function writing<R>(tx: IDBTransaction) {
  let result: R
  let failure: unknown
  const step = (action: () => R) => () => {
    try {
      result = action()
    } catch (error) {
      failure = error
      tx.abort()
    }
  }
  const done = () => committed(tx).then(() => result, (error) => { throw failure ?? error })
  return { step, done }
}

export async function announced<T>(change: Promise<T>) {
  const result = await change
  libraryChanges.dispatchEvent(new Event('update'))
  return result
}

export function trashEntry(kind: TrashEntry['kind'], library: LibraryId, bookId: string, title: string): TrashEntry {
  return { id: crypto.randomUUID(), kind, library, bookId, title, deletedAt: Date.now(), books: [], files: [], editions: [], chapters: [] }
}

/** Works on the shelf: every book except archived works (originals of a continuation project stay). */
export async function listShelf(library: LibraryId): Promise<Book[]> {
  return (await listBooks(library)).filter((book) => !book.workId && !book.archivedAt)
}

/** Archived works of both libraries, most recently archived first. */
export async function listArchived(): Promise<Book[]> {
  const db = await openDatabase()
  const books: Book[] = await resultOf(db.transaction('books').objectStore('books').getAll())
  return books.filter((book) => !book.workId && book.archivedAt).sort((a, b) => b.archivedAt! - a.archivedAt!)
}

export async function setArchived(library: LibraryId, id: string, archived: boolean) {
  const db = await openDatabase()
  const tx = db.transaction('books', 'readwrite', { durability: 'strict' })
  const books = tx.objectStore('books')
  const { step, done } = writing<Book>(tx)
  const request = books.get([library, id])
  request.onsuccess = step(() => {
    const book: Book | undefined = request.result
    if (!book || book.workId) throw new Error(t('store.thisWorkHasBeenRemovedFromTheLibrary'))
    const { archivedAt: _previous, ...rest } = book
    const next = (archived ? { ...rest, archivedAt: Date.now() } : rest) as Book
    books.put(next)
    return next
  })
  return announced(done())
}

export const maxCoverSize = 32 * 1024 * 1024
const coverTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']

/** A cover from storage, or nothing when the record holds something other than an image. */
export function coverOf(book: Book) {
  return book.cover instanceof Blob && book.cover.size ? book.cover : undefined
}

/** Sets a work's cover image as uploaded, without resizing, or goes back to the default with null. */
export async function setCover(library: LibraryId, id: string, image: Blob | null) {
  if (image) {
    if (!coverTypes.includes(image.type)) throw new Error(t('shelf.coverType'))
    if (!image.size || image.size > maxCoverSize) throw new Error(t('shelf.coverSize', [maxCoverSize / 1024 / 1024]))
  }
  const db = await openDatabase()
  const tx = db.transaction('books', 'readwrite', { durability: 'strict' })
  const books = tx.objectStore('books')
  const { step, done } = writing<Book>(tx)
  const request = books.get([library, id])
  request.onsuccess = step(() => {
    const book: Book | undefined = request.result
    if (!book || book.workId) throw new Error(t('store.thisWorkHasBeenRemovedFromTheLibrary'))
    const { cover: _previous, ...rest } = book
    const next = (image ? { ...rest, cover: image } : rest) as Book
    books.put(next)
    return next
  })
  return announced(done())
}

/** Only needed when none of the recent works are available. Stop at the
 * first active root instead of loading a full library to choose an empty state. */
export async function homeShelfState() {
  const db = await openDatabase()
  const tx = db.transaction('books')
  const state = new Promise<'empty' | 'archived' | 'active'>((resolve, reject) => {
    const scan = tx.objectStore('books').openCursor()
    let archived = false
    scan.onerror = () => reject(scan.error)
    scan.onsuccess = () => {
      const cursor = scan.result
      if (!cursor) return resolve(archived ? 'archived' : 'empty')
      const book = cursor.value as Book
      if (!book.workId) {
        if (!book.archivedAt) return resolve('active')
        archived = true
      }
      cursor.continue()
    }
  })
  const [result] = await Promise.all([state, committed(tx)])
  return result
}

export async function listBooks(library: LibraryId): Promise<Book[]> {
  const db = await openDatabase()
  const index = db.transaction('books').objectStore('books').index('byLibrary')
  const books: Book[] = await resultOf(index.getAll(library))
  return books.sort((a, b) => b.importedAt - a.importedAt || a.title.localeCompare(b.title, 'zh-CN'))
}

export async function readBook(library: LibraryId, id: string) {
  const db = await openDatabase()
  const tx = db.transaction(['books', 'files'])
  const key = [library, id]
  const [book, file]: [Book | undefined, BookFile | undefined] = await Promise.all([
    resultOf(tx.objectStore('books').get(key)),
    resultOf(tx.objectStore('files').get(key)),
  ])
  if (!book) return null
  if (book.format === 'draft') return { book, blob: null } as const
  if (!file) throw new Error(t('library.theOriginalFileForThisWorkIsMissing'))
  return { book, blob: file.blob }
}

export async function importBook(library: LibraryId, file: File, workId?: string, signal?: AbortSignal) {
  const format = fileFormat(file.name)
  if (!format) throw new Error(t('library.thisFileExtensionIsNotSupportedForImport'))
  if (file.size === 0) throw new Error(t('library.theFileIsEmpty'))
  if (file.size > maxImportSize) throw new Error(t('library.aSingleFileCannotExceed128Mib'))
  if (!globalThis.crypto?.subtle) throw new Error(t('store.openNewWorldOverHttpsOrOnLocalhost'))

  await checkFileStorage(signal)
  const bytes = await waitForImport(file.arrayBuffer(), signal)
  const hash = new Uint8Array(await waitForImport(crypto.subtle.digest('SHA-256', bytes), signal))
  const digest = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
  const book: ImportedBook = {
    library, format, digest, workId,
    id: crypto.randomUUID(),
    title: (file.name.replace(/\.[^.]+$/, '').trim() || file.name).slice(0, maxTitleLength),
    originalName: file.name,
    size: file.size,
    importedAt: Date.now(),
  }

  const db = await waitForImport(openDatabase(), signal)
  return storeImportedBook(db, book, file, signal)
}

export async function renameBook(library: LibraryId, id: string, value: string) {
  const title = value.trim()
  if (!title || title.length > maxTitleLength) throw new Error(t('library.enterAValidWorkTitle'))
  const db = await openDatabase()
  const tx = db.transaction('books', 'readwrite', { durability: 'strict' })
  const books = tx.objectStore('books')
  const request = books.get([library, id])
  let found = false
  request.onsuccess = () => {
    const book: Book | undefined = request.result
    if (book) {
      found = true
      books.put({ ...book, title })
    }
  }
  await committed(tx)
  if (!found) throw new Error(t('store.thisWorkHasBeenRemovedFromTheLibrary'))
  announceStoryChange({ library, bookId: id })
}

/** Updates work information without replacing sources, covers or another window's metadata. */
export async function saveWorkInformation(book: Book, title: string, metadata?: WorkMetadata) {
  const name = title.trim()
  if (!name || name.length > maxTitleLength) throw new Error(t('library.enterAValidWorkTitle'))
  if (metadata !== undefined) validateWorkMetadata(metadata)
  const prepared = metadata !== undefined ? structuredClone(metadata) : undefined
  const expected = { title: book.title, metadata: JSON.stringify(book.metadata) }
  const db = await openDatabase()
  const tx = db.transaction('books', 'readwrite', { durability: 'strict' })
  const store = tx.objectStore('books')
  const request = store.get([book.library, book.id])
  const { step, done } = writing<Book>(tx)
  request.onsuccess = step(() => {
    const current: Book | undefined = request.result
    if (!current || current.workId) throw new Error(t('store.thisWorkHasBeenRemovedFromTheLibrary'))
    if (current.title !== expected.title || JSON.stringify(current.metadata) !== expected.metadata) throw new Error(t('work.conflict'))
    const { metadata: _old, ...rest } = current
    const next = { ...rest, title: name, ...(prepared !== undefined ? { metadata: prepared } : {}) } as Book
    store.put(next)
    return next
  })
  const saved = await announced(done())
  announceStoryChange({ library: book.library, bookId: book.id })
  return saved
}

// Older clients could write an edition directly on a secondary source.
// Queue both index checks inside the caller's snapshot, before its last read.
export function sourceDraftCounts(tx: IDBTransaction, library: LibraryId, id: string) {
  return ['editions', 'chapters'].map(name => tx.objectStore(name).index('byBook').count([library, id]))
}

// Deleting moves a work and its owned records to the trash in one transaction.
export async function deleteBook(library: LibraryId, id: string, expectedFingerprint?: string) {
  const db = await openDatabase()
  const tx = db.transaction(libraryStores, 'readwrite', { durability: 'strict' })
  const books = tx.objectStore('books')
  const files = tx.objectStore('files')
  const editions = tx.objectStore('editions')
  const chapters = tx.objectStore('chapters')
  const boards = tx.objectStore('storyBoards')
  const foreshadowing = tx.objectStore('foreshadowing')
  const key = [library, id]
  const { step, done } = writing<TrashEntry>(tx)
  const conflictMsg = 'The target work changed before confirmation completed; nothing was deleted.'
  const members = books.index('byLibrary').getAll(library)
  members.onsuccess = step(() => {
    const owned: Book[] = members.result.filter((book: Book) => book.id === id || book.workId === id)
    const root = owned.find((book) => book.id === id)
    if (!root || root.workId) {
      if (expectedFingerprint !== undefined) throw new ConfirmStateConflictError(conflictMsg)
      throw new Error(t('store.thisWorkHasBeenRemovedFromTheLibrary'))
    }
    const entry = trashEntry('book', library, id, root.title)
    entry.books = owned
    // Requests on one transaction finish in order, so the last read sees every earlier result.
    const sourceDrafts = owned.flatMap(book => book.workId ? sourceDraftCounts(tx, library, book.id) : [])
    const storedFiles = owned.map((book) => files.get([library, book.id]))
    const storedEditions = editions.index('byBook').getAll(key)
    const storedChapters = chapters.index('byBook').getAll(key)
    const storedBoard = boards.get(key)
    const storedForeshadowing = foreshadowing.index('byBook').getAll(key)
    storedForeshadowing.onsuccess = step(() => {
      if (sourceDrafts.some(check => check.result)) throw new Error(t('continuation.legacyProtected'))
      if (owned.some((book, i) => book.format !== 'draft' && !storedFiles[i].result)) {
        throw new Error(t('library.theOriginalFileForThisWorkIsMissing'))
      }
      const editionRows = storedEditions.result as Edition[]
      const chapterRows = storedChapters.result as ChapterRecord[]
      if (
        expectedFingerprint !== undefined &&
        computeWorkDeleteFingerprint(library, root, owned, editionRows, chapterRows) !== expectedFingerprint
      ) {
        throw new ConfirmStateConflictError(conflictMsg)
      }
      entry.files = storedFiles.map((request) => request.result).filter(Boolean)
      entry.editions = editionRows
      entry.chapters = chapterRows
      if (storedBoard.result) entry.storyBoard = storedBoard.result
      if (storedForeshadowing.result.length) entry.foreshadowing = storedForeshadowing.result
      for (const book of owned) {
        books.delete([library, book.id])
        files.delete([library, book.id])
      }
      for (const edition of entry.editions) editions.delete([library, id, edition.id])
      for (const chapter of entry.chapters) chapters.delete([library, id, chapter.editionId, chapter.id])
      boards.delete(key)
      for (const row of entry.foreshadowing ?? []) foreshadowing.delete([...key, row.id])
      tx.objectStore('trash').add(entry)
      return entry
    })
    return entry
  })
  const deleted = await announced(done())
  announceStoryChange({ library, bookId: id })
  return deleted
}

export async function removeWorkOriginal(workId: string, id: string, expectedFingerprint?: string) {
  const db = await openDatabase()
  const tx = db.transaction(['books', 'files', 'editions', 'chapters', 'trash'], 'readwrite', { durability: 'strict' })
  const books = tx.objectStore('books')
  const files = tx.objectStore('files')
  const key = ['reference', id]
  const { step, done } = writing<TrashEntry>(tx)
  const conflictMsg = 'Work source changed before confirmation completed; nothing was removed.'
  // The first original shares its ID with the project. Removing just its
  // file leaves the parent record and its drafts intact.
  const sourceDrafts = id === workId ? [] : sourceDraftCounts(tx, 'reference', id)
  const request = books.get(key)
  const stored = files.get(key)
  stored.onsuccess = step(() => {
    const book: Book | undefined = request.result
    if (!book || book.format === 'draft' || (book.workId ?? book.id) !== workId) {
      if (expectedFingerprint !== undefined) throw new ConfirmStateConflictError(conflictMsg)
      throw new Error(t('library.thisSourceHasBeenRemoved'))
    }
    if (!stored.result) throw new Error(t('library.theOriginalFileForThisWorkIsMissing'))
    if (sourceDrafts.some(check => check.result)) throw new Error(t('continuation.legacyProtected'))
    if (expectedFingerprint !== undefined && computeSourceDeleteFingerprint(workId, book) !== expectedFingerprint) {
      throw new ConfirmStateConflictError(conflictMsg)
    }
    const entry = trashEntry('original', 'reference', workId, book.originalName)
    entry.books = [book]
    entry.files = [stored.result]
    if (book.workId) books.delete(key)
    else {
      const { format: _format, originalName: _name, size: _size, digest: _digest, readingAnnotations: _annotations, ...work } = book
      books.put({ ...work, format: 'draft' } satisfies WrittenBook)
    }
    files.delete(key)
    tx.objectStore('trash').add(entry)
    return entry
  })
  return announced(done())
}

export function storageError(error: unknown) {
  if(error instanceof TaskDataError)return t('tasks.invalidData',[error.detail])
  if (error instanceof MetadataError) return t('work.invalid', [error.field])
  if (error instanceof DOMException) {
    if (error.name === 'QuotaExceededError') return t('library.localStorageIsFullTheLatestChangesWere')
    if (error.name === 'ConstraintError') return t('library.anEditableVersionWithThisNameAlreadyExists')
    if (error.name === 'SecurityError' || error.name === 'InvalidStateError') {
      return t('library.theLocalLibraryIsUnavailableInThisBrowser')
    }
    return t('library.theLocalLibraryOperationFailedTryAgain')
  }
  return error instanceof Error ? error.message : t('library.theLocalLibraryOperationFailedTryAgain')
}
