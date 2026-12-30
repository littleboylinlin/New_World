// A backup is one zip file with the whole library: a manifest of every record and the original
// files beside it. It can be AES-256 encrypted with a password. Restoring replaces the library.

import { BackupError, backupChecksum, formatName, formatVersion, parseBackupJson, readArchive, writeArchive } from './backup-archive'
import type { ArchiveResource } from './backup-archive'
import { encodeManifest, maxBackupTotalUncompressedBytes, maxSegmentedManifestBytes } from './backup-limits'
export { BackupError, isEncrypted } from './backup-archive'
export type { BackupProblem } from './backup-archive'
export { maxBackupZipEntries, maxBackupManifestBytes, maxBackupEntryBytes, maxBackupTotalUncompressedBytes } from './backup-limits'
import { t } from './i18n'
import { synchronousContentHash } from './confirm-state'
import { checkProtectedRows } from './restore-safety'
import type { ProtectedRows } from './restore-safety'
import { committed, coverOf, libraryChanges, libraryStores, maxTitleLength, openDatabase, resultOf } from './library'
import { validAnnotations } from './annotations/model'
import { formats } from './formats'
import { withTrialLibrary } from './trial-library'
import { checkFileStorage } from './file-import-storage'
import type { AiChapterBaseline, Book, BookFile, ChapterRevision, IdeaRevision, LibraryId, RevisionBlobRecord, TrashEntry } from './library'
import type { ChapterRecord, Edition } from './documents/model'
import { runningVersion } from './updates'
import type { WritingDay } from './writing-stats'
import type { Idea } from './ideas'
import { validateWorkMetadata } from './work-metadata'
import { taskStores, validateTasks } from './tasks/model'
import { styleChanges, styleStore } from './ai/styles'
import { validBookChats } from './ai/book-chat-model'
import type { BookChat } from './ai/book-chat-model'
import { validForeshadowingRows, validTrashedForeshadowing } from './foreshadowing/model'
import type { Foreshadowing } from './foreshadowing/model'
import { clearWritingSnapshotClock } from './documents/writing-history'
import type { TaskData } from './tasks/model'
import { decodeTaskResources, encodeTaskResources } from './tasks/transfer'
import { validateTaskAssets } from './tasks/resources'
import { announceTasks } from './tasks/store'
import { announceStoryChange } from './story-settings/changes'
import { upgradeBackupStories, validStoryRows } from './story-settings/model'
import type { StoryBoard } from './story-settings/model'

interface StoredFile {
  library: LibraryId
  id: string
  path: string
  type: string
}

interface StoredRevisionBlob {
  hash: string
  encoding: 'gzip' | 'json'
  rawBytes: number
  storedBytes: number
  createdAt: number
  path: string
}

type StoredTrashEntry = Omit<TrashEntry, 'files'> & { files: StoredFile[] }

interface Manifest {
  taskData?: TaskData
  storyBoards?: StoryBoard[]
  bookChats?: BookChat[]
  foreshadowing?: Foreshadowing[]
  format: typeof formatName
  version: number
  app: string
  createdAt: number
  books: Book[]
  files: StoredFile[]
  editions: Edition[]
  chapters: ChapterRecord[]
  trash: StoredTrashEntry[]
  /** Daily writing counts for the heatmap. Missing from backups made before v0.14.0. */
  writingDays?: WritingDay[]
  /** Quick notes. Missing from backups made before v0.14.0, which then leave the current ideas alone. */
  ideas?: Idea[]
  /** Pre-edit chapter revision snapshots. Missing from backups made before v0.15.1. */
  revisions?: ChapterRevision[]
  /** Deduplicated compressed revision payloads. Added in v0.15.2. */
  revisionBlobs?: StoredRevisionBlob[]
  /** Pre-edit idea revision snapshots. Added in v0.15.2. */
  ideaRevisions?: IdeaRevision[]
  /** Writing styles and each work's default style. Missing from older backups, which then leave the current ones alone. */
  writingStyles?: StyleRecord[]
  /** Persistent per-client AI cumulative-loss baselines. Added in backup format 3. */
  aiBaselines?: AiChapterBaseline[]
}

/** A row of the writing style store, kept as is. */
type StyleRecord = { type: 'style' | 'workDefault'; id: string } & Record<string, unknown>

export interface BackupSummary {
  createdAt: number
  app: string
  works: number
  chapters: number
  trash: number
}

export interface BackupContents {
  taskData?: TaskData
  storyBoards?: StoryBoard[]
  bookChats?: BookChat[]
  foreshadowing?: Foreshadowing[]
  summary: BackupSummary
  books: Book[]
  files: BookFile[]
  editions: Edition[]
  chapters: ChapterRecord[]
  trash: TrashEntry[]
  writingDays: WritingDay[]
  ideas?: Idea[]
  revisions?: ChapterRevision[]
  revisionBlobs?: RevisionBlobRecord[]
  ideaRevisions?: IdeaRevision[]
  writingStyles?: StyleRecord[]
  aiBaselines?: AiChapterBaseline[]
}

function validateAiBaselines(value: unknown): AiChapterBaseline[] {
  if (!Array.isArray(value)) throw new BackupError('format')
  const seen = new Set<string>()
  const baselines: AiChapterBaseline[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new BackupError('format')
    const row = item as Record<string, unknown>
    if (
      typeof row.clientId !== 'string' || !row.clientId
      || (row.library !== 'original' && row.library !== 'reference')
      || typeof row.bookId !== 'string' || !row.bookId
      || typeof row.editionId !== 'string' || !row.editionId
      || typeof row.chapterId !== 'string' || !row.chapterId
      || typeof row.peakWords !== 'number' || !Number.isFinite(row.peakWords) || row.peakWords < 0
      || typeof row.anchorWords !== 'number' || !Number.isFinite(row.anchorWords) || row.anchorWords < 0
      || typeof row.anchorText !== 'string'
      || typeof row.updatedAt !== 'number' || !Number.isFinite(row.updatedAt) || row.updatedAt < 0
    ) {
      throw new BackupError('format')
    }
    const key = `${row.clientId}\0${row.library}\0${row.bookId}\0${row.editionId}\0${row.chapterId}`
    if (seen.has(key)) throw new BackupError('format')
    seen.add(key)
    baselines.push({
      clientId: row.clientId,
      library: row.library,
      bookId: row.bookId,
      editionId: row.editionId,
      chapterId: row.chapterId,
      peakWords: row.peakWords,
      anchorWords: row.anchorWords,
      anchorText: row.anchorText,
      updatedAt: row.updatedAt,
    })
  }
  return baselines
}

function summarize(manifest: Pick<Manifest, 'createdAt' | 'app' | 'books' | 'chapters' | 'trash'>): BackupSummary {
  return {
    createdAt: manifest.createdAt,
    app: manifest.app,
    works: manifest.books.filter((book) => !book.workId).length,
    chapters: manifest.chapters.length,
    trash: manifest.trash.length,
  }
}

/** A name for a backup file, from its time. */
export function backupName(time: Date, kind: 'backup' | 'auto-backup' | 'before-restore' = 'backup') {
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}-${pad(time.getHours())}${pad(time.getMinutes())}${pad(time.getSeconds())}`
  return `New-World-${kind}-${stamp}.zip`
}

/** Reads the whole library at one moment and packs it into a zip, encrypted when a password is given. */
export async function createBackup(password?: string, protect = false) {
  const db = await openDatabase()
  const tx = db.transaction([...libraryStores, 'writingDays', 'ideas', 'revisions', 'revisionBlobs', 'ideaRevisions', 'aiBaselines', 'bookChats', styleStore, ...taskStores])
  const snapshot = new Map<string, unknown[]>()
  let empty = true
  const all = async (name: string) => {
    const rows = await resultOf(tx.objectStore(name).getAll())
    if (rows.length) empty = false
    if (protect) snapshot.set(name, rows)
    return rows
  }
  const [books, files, editions, chapters, storedTrash, writingDays, ideas, revisions, revisionBlobRows, ideaRevisions, aiBaselines, storedBoards, bookChats, foreshadowing, writingStyles, taskRows]: [
    Book[], BookFile[], Edition[], ChapterRecord[], TrashEntry[], WritingDay[], Idea[], ChapterRevision[], RevisionBlobRecord[], IdeaRevision[], AiChapterBaseline[], StoryBoard[], BookChat[], Foreshadowing[],
    StyleRecord[], (readonly [string, unknown[]])[], void,
  ] = await Promise.all([
    all('books'),
    all('files'),
    all('editions'),
    all('chapters'),
    all('trash'),
    all('writingDays'),
    all('ideas'),
    all('revisions'),
    all('revisionBlobs'),
    all('ideaRevisions'),
    all('aiBaselines'),
    all('storyBoards'),
    all('bookChats'),
    all('foreshadowing'),
    all(styleStore),
    Promise.all(taskStores.map(async name => [name, await all(name)] as const)),
    // A final successful request is not a successful transaction. An abort
    // at this boundary must block writes, rotation and library replacement.
    committed(tx),
  ])

  const { boards: storyBoards, trash } = upgradeBackupStories(storedBoards, storedTrash)
  const blobs: [string, Blob][] = []
  const store = (file: BookFile, folder: string): StoredFile => {
    const path = `${folder}/${file.library}/${file.id}`
    blobs.push([path, file.blob])
    return { library: file.library, id: file.id, path, type: file.blob.type }
  }
  const storedRevisionBlobs: StoredRevisionBlob[] = revisionBlobRows.map((row) => {
    const path = `revision-blobs/${row.hash}`
    const bytes = row.data instanceof Uint8Array ? Uint8Array.from(row.data) : new Uint8Array(row.data)
    blobs.push([path, new Blob([bytes])])
    return {
      hash: row.hash,
      encoding: row.encoding,
      rawBytes: row.rawBytes,
      storedBytes: row.storedBytes,
      createdAt: row.createdAt,
      path,
    }
  })
  // Cover images are blobs on the work records; they go beside the manifest like the original files.
  const pack = (book: Book, folder: string): Book => {
    if (book.metadata !== undefined) validateWorkMetadata(book.metadata)
    const { cover: _stored, ...rest } = book
    const cover = coverOf(book)
    if (!cover) {
      requireRecord(book.cover === undefined)
      return rest as Book
    }
    const path = `${folder}/${book.library}/${book.id}`
    blobs.push([path, cover])
    return { ...rest, cover: { path, type: cover.type } as unknown as Blob } as Book
  }
  const taskData = Object.fromEntries(taskRows) as unknown as TaskData
  validateTasks(taskData)
  await validateTaskAssets(taskData)
  const taskAssets = new Set<string>()
  const storedTasks = await encodeTaskResources(taskData, async (id, blob) => {
    const path = `tasks/assets/${id}.bin`
    if (!taskAssets.has(path)) { taskAssets.add(path); blobs.push([path, blob]) }
    return path
  })
  if (!validStoryRows(storyBoards, books, chapters, trash)) throw new BackupError('story')
  if (!validBookChats(bookChats, books, trash)) throw new BackupError('format')
  if (!validForeshadowingRows(foreshadowing, books) || !validTrashedForeshadowing(trash)) throw new BackupError('format')
  const manifest: Manifest = {
    storyBoards,
    bookChats,
    foreshadowing,
    taskData: storedTasks,
    format: formatName, version: formatVersion, app: runningVersion, createdAt: Date.now(),
    editions, chapters, writingDays, ideas, revisions,
    revisionBlobs: storedRevisionBlobs,
    ideaRevisions,
    aiBaselines,
    writingStyles,
    books: books.map((book) => pack(book, 'covers')),
    files: files.map((file) => store(file, 'files')),
    trash: trash.map((entry) => ({
      ...entry,
      books: entry.books.map((book) => pack(book, `trash/${entry.id}/covers`)),
      files: entry.files.map((file) => store(file, `trash/${entry.id}`)),
    })),
  }

  const json = encodeManifest(manifest)
  if (!json) throw new BackupError('tooLarge')
  const blob = await writeArchive(json, blobs, password)
  // No success, rotation or replacement until the regular restore decoder accepts the actual ZIP.
  const { summary } = await readBackup(blob, password)
  return { blob, summary, snapshot, empty }
}

function list(value: unknown) {
  if (!Array.isArray(value)) throw new BackupError('format')
  return value as Record<string, unknown>[]
}

function requireRecord(valid: unknown): asserts valid {
  if (!valid) throw new BackupError('format')
}

function keysOf(rows: unknown, ...keys: string[]) {
  const seen = new Set<string>()
  if (rows === undefined) return seen
  for (const row of list(rows)) {
    requireRecord(row && keys.every(name => typeof row[name] === 'string' && row[name].length > 0))
    const key = JSON.stringify(keys.map(name => row[name]))
    requireRecord(!seen.has(key))
    seen.add(key)
  }
  return seen
}

// Work routes have required lowercase UUIDs since v0.1. Apply the project
// format's rule only to real, navigable entities. Historical records and
// detached references are allowed to use their original opaque keys.
const manuscriptId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const revisionNumber = (value: number) => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER
function validateManuscriptKeys(data: Pick<Manifest, 'books' | 'editions' | 'chapters'>) {
  for (const rows of [data.books, data.editions, data.chapters]) {
    for (const row of rows) {
      if (typeof row?.id !== 'string' || !manuscriptId.test(row.id)) throw new BackupError('identity')
    }
  }
  const books = keysOf(data.books, 'library', 'id')
  const sources = new Set<string>()
  for (const book of data.books) {
    requireRecord(typeof book.title === 'string')
    if (book.format !== 'draft') {
      requireRecord(typeof book.format === 'string' && Object.hasOwn(formats, book.format)
        && typeof book.originalName === 'string' && book.originalName.length && book.size > 0)
      const notes = book.readingAnnotations
      if (notes !== undefined) requireRecord(notes && typeof notes === 'object' && !Array.isArray(notes)
        && Object.values(notes).every(validAnnotations))
    }
    if (book.workId !== undefined) {
      requireRecord(book.library === 'reference' && book.format !== 'draft'
        && typeof book.workId === 'string' && book.workId.length && book.workId !== book.id)
      sources.add(JSON.stringify([book.library, book.id]))
    }
  }
  // These fields are consumed directly on editor mount and the first save.
  // Include standalone recycled chapters which have no edition in their row.
  for (const edition of data.editions) {
    requireRecord(Array.isArray(edition.notes) && edition.notes.every(note => typeof note === 'string')
      && revisionNumber(edition.revision))
  }
  for (const chapter of data.chapters) {
    requireRecord(revisionNumber(chapter.revision)
      && (chapter.readingAnnotations === undefined || validAnnotations(chapter.readingAnnotations)))
  }
  return { books, sources }
}

/** Check each edition against its own chapter records, including editions held
 * inside one trash item. A chapter removed separately is no longer in this list. */
function validateDirectory(rows: Pick<Manifest, 'editions' | 'chapters'>, books: Set<string>) {
  keysOf(rows.editions, 'library', 'bookId', 'id')
  keysOf(rows.editions, 'library', 'bookId', 'name')
  const chapters = keysOf(rows.chapters, 'library', 'bookId', 'editionId', 'id')
  for (const edition of rows.editions) {
    requireRecord(books.has(JSON.stringify([edition.library, edition.bookId])) && Array.isArray(edition.chapters) && edition.chapters.length > 0)
    for (const chapter of edition.chapters) {
      requireRecord(typeof chapter.title === 'string'
        && chapters.delete(JSON.stringify([edition.library, edition.bookId, edition.id, chapter.id])))
    }
  }
  requireRecord(!chapters.size)
}

/** A trash row can round-trip through IndexedDB even when restoring it would
 * orphan the text. Check exactly what restoreTrash needs within the row.
 * Parent works/editions can be trashed separately or permanently removed. */
function validateTrash(entry: StoredTrashEntry) {
  const { kind, library, bookId, books, files, editions, chapters, position, ideas } = entry
  requireRecord((library === 'original' || library === 'reference') && typeof bookId === 'string'
    && (kind === 'idea' || bookId.length > 0) && typeof entry.title === 'string' && Number.isFinite(entry.deletedAt))
  requireRecord(Array.isArray(books) && Array.isArray(files) && Array.isArray(editions) && Array.isArray(chapters))
  const { books: bookKeys } = validateManuscriptKeys(entry)
  requireRecord(ideas === undefined || Array.isArray(ideas))
  if (kind !== 'idea') requireRecord(!ideas?.length)
  if (kind !== 'chapter') requireRecord(position === undefined)

  if (kind === 'book' || kind === 'original') {
    keysOf(files, 'library', 'id')
    for (const book of books) requireRecord(book.library === library && (book.workId ?? book.id) === bookId)
    if (kind === 'original') {
      // The first source shares its ID with the active continuation work.
      requireRecord(books.length === 1 && files.length === 1 && !editions.length && !chapters.length)
      return
    }
    requireRecord(bookKeys.has(JSON.stringify([library, bookId])))
  } else requireRecord(!books.length && !files.length)

  if (kind === 'book' || kind === 'edition') {
    requireRecord(kind === 'book' || editions.length === 1)
    validateDirectory(entry, new Set([JSON.stringify([library, bookId])]))
    return
  }
  requireRecord(!editions.length)
  if (kind === 'chapter') {
    keysOf(chapters, 'library', 'bookId', 'editionId', 'id')
    requireRecord(chapters.length === 1 && chapters[0].library === library && chapters[0].bookId === bookId
      && position && position.editionId === chapters[0].editionId && Number.isSafeInteger(position.index) && position.index >= 0)
    return
  }
  requireRecord(!chapters.length)
  if (kind === 'idea') {
    requireRecord(ideas?.length === 1 && typeof ideas[0].text === 'string')
    keysOf(ideas, 'id')
  } else requireRecord(kind === 'storyCard') // Card contents are validated by validStoryRows.
}

/** Mirror key paths and the unique edition index. A damaged optional row must never be silently
 * filtered out of an apparently successful backup. Historical formats may omit entire stores. */
function validateRecords(m: Manifest) {
  requireRecord(typeof m.app === 'string' && Number.isFinite(m.createdAt))
  const { books, sources } = validateManuscriptKeys(m)
  const files = keysOf(m.files, 'library', 'id')
  for (const book of m.books) {
    if (book.workId) {
      const parent = JSON.stringify([book.library, book.workId])
      requireRecord(books.has(parent) && !sources.has(parent))
    }
    if (book.format !== 'draft') requireRecord(files.delete(JSON.stringify([book.library, book.id])))
  }
  requireRecord(files.size === 0)
  // An attached source must belong to a root. An edition can still be
  // opened on that source's own reader route in older projects.
  validateDirectory(m, books)
  for (const chapter of m.chapters) requireRecord(chapter.content?.type === 'doc' && Array.isArray(chapter.content.content))
  keysOf(m.trash, 'id')
  for (const entry of m.trash) validateTrash(entry)
  keysOf(m.revisions, 'id')
  keysOf(m.revisionBlobs, 'hash')
  keysOf(m.writingDays, 'date')
  keysOf(m.ideas, 'id')
  keysOf(m.ideaRevisions, 'id')
  keysOf(m.writingStyles, 'id')
  for (const day of m.writingDays ?? []) requireRecord(Number.isFinite(day.words))
  for (const idea of m.ideas ?? []) requireRecord(typeof idea.text === 'string')
  for (const rev of m.ideaRevisions ?? []) {
    requireRecord(typeof rev.ideaId === 'string' && typeof rev.text === 'string')
    checkInlineHash(rev.contentHash, {
      text: rev.text, library: rev.library ?? null, bookId: rev.bookId ?? null, usedAt: rev.usedAt ?? null,
    })
  }
  for (const row of m.writingStyles ?? []) requireRecord(row.type === 'style' || row.type === 'workDefault')
}

// Older inline snapshots can have an opaque or absent marker. When the
// v0.15.1 fingerprint is present it must identify the exact historical text.
function checkInlineHash(hash: string | undefined, content: object) {
  requireRecord(hash === undefined || (typeof hash === 'string' && hash.length > 0))
  if (typeof hash === 'string' && /^[0-9a-f]{16}$/.test(hash)) {
    requireRecord(synchronousContentHash(JSON.stringify(content)) === hash)
  }
}

// A history payload may itself contain gzip. The outer ZIP limit cannot bound that expansion.
async function validateRevision(item: StoredRevisionBlob, blob: Blob) {
  requireRecord(blob.size === item.storedBytes && Number.isSafeInteger(item.rawBytes) && item.rawBytes > 0)
  if (item.rawBytes > maxSegmentedManifestBytes) throw new BackupError('tooLarge')
  let data = blob
  if (item.encoding === 'gzip') {
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let size = 0
    await blob.stream().pipeThrough(new DecompressionStream('gzip')).pipeTo(new WritableStream({
      write(chunk) {
        size += chunk.byteLength
        if (size > item.rawBytes) throw new BackupError('format')
        chunks.push(Uint8Array.from(chunk))
      },
    }))
    data = new Blob(chunks)
  }
  requireRecord(data.size === item.rawBytes)
  // The key since v0.15.2 is computed over the original, uncompressed JSON.
  // A perfectly readable document can still be the wrong historical draft.
  return parseBackupJson(data, text => synchronousContentHash(text) === item.hash)
}

export async function readBackup(file: Blob, password?: string): Promise<BackupContents> {
  return (await readArchive(file, password, false, decodeContents)).contents
}

/** Inspection deliberately exposes no restorable records. Oversize historical packages can only
 * be copied to a new checked container. An encrypted source always retains its password. */
export async function inspectBackup(file: Blob, password?: string) {
  const { contents, details, migration } = await readArchive(file, password, true, decodeContents)
  const books = new Map(contents.books.map(b => [JSON.stringify([b.library, b.id]), b.title]))
  const migrate = migration ? async (protectPlainCopy?: string) => {
    const protection = password ?? protectPlainCopy
    const blob = await writeArchive(migration.json, migration.resources, protection)
    await readBackup(blob, protection)
    return blob
  } : undefined
  return {
    ...contents.summary, ...details, migrate,
    titles: contents.books.filter(b => !b.workId).map(b => b.title),
    sections: contents.editions.map(e => ({ name: e.name, count: e.chapters.length, last: e.chapters.at(-1)?.title,
      book: books.get(JSON.stringify([e.library, e.bookId])) })),
    tryRestore: !migration ? () => trialRestore(file, password) : undefined,
    editions: contents.editions.length, files: contents.files.length, tasks: contents.taskData?.tasks.length,
  }
}

async function decodeContents(value: unknown, read: ArchiveResource): Promise<BackupContents> {
  const manifest = value as Manifest
  if (manifest?.format !== formatName || !Number.isSafeInteger(manifest.version) || manifest.version < 1) throw new BackupError('format')
  if (manifest.version > formatVersion) throw new BackupError('newer')
  if ((manifest.version < 2 && manifest.taskData !== undefined) || (manifest.version >= 2 && manifest.taskData === undefined)) throw new BackupError('format')
  if ((manifest.version < 3 && manifest.aiBaselines !== undefined) || (manifest.version >= 3 && !Array.isArray(manifest.aiBaselines))) throw new BackupError('format')
  for (const name of ['books', 'files', 'editions', 'chapters', 'trash'] as const) list(manifest[name])
  if (manifest.version < 4 && (manifest.storyBoards !== undefined
    || manifest.trash.some((entry) => entry?.kind === 'storyCard' || entry?.storyBoard !== undefined || entry?.storyCard !== undefined))) throw new BackupError('format')
  // A backup made by an earlier build of the story canvas restores in the current format.
  if (manifest.version >= 4 && Array.isArray(manifest.storyBoards)) {
    const upgraded = upgradeBackupStories(manifest.storyBoards, manifest.trash)
    manifest.storyBoards = upgraded.boards
    manifest.trash = upgraded.trash
  }
  const storyBoards = manifest.version < 4 ? [] : manifest.storyBoards
  for (const record of [...manifest.books, ...manifest.editions, ...manifest.chapters]) {
    if (!record || (record.library !== 'original' && record.library !== 'reference')) {
      throw new BackupError('format')
    }
  }

  validateRecords(manifest)
  // A successful IDB round trip cannot detect an unreadable ProseMirror tree.
  // Check every path back to the editor, including old inline history and trash.
  const { checkBackupDocument } = await import('./documents/schema')
  for (const chapter of manifest.chapters) checkBackupDocument(chapter.content)
  for (const entry of manifest.trash) {
    for (const chapter of entry.chapters) checkBackupDocument(chapter.content)
  }
  if (!validStoryRows(storyBoards, manifest.books, manifest.chapters, manifest.trash)) throw new BackupError('story')
  if (manifest.version < 5 ? manifest.bookChats !== undefined : !validBookChats(manifest.bookChats, manifest.books, manifest.trash)) {
    throw new BackupError('format')
  }
  if (manifest.version < 6
    ? manifest.foreshadowing !== undefined || manifest.trash.some((entry) => entry.foreshadowing !== undefined)
    : !validForeshadowingRows(manifest.foreshadowing, manifest.books) || !validTrashedForeshadowing(manifest.trash)) {
    throw new BackupError('format')
  }

  const restoreFiles = async (rows: StoredFile[], owners: Book[]) => {
    const sources = new Map(owners.filter(b => b.format !== 'draft').map(b => [JSON.stringify([b.library, b.id]), b]))
    const restored: BookFile[] = []
    for (const stored of rows) {
      const key = JSON.stringify([stored.library, stored.id])
      const book = sources.get(key)
      requireRecord(book && typeof stored.path === 'string')
      const blob = await read(stored.path, stored.type)
      requireRecord(book.size === blob.size && await backupChecksum(blob) === book.digest)
      restored.push({ library: stored.library, id: stored.id, blob })
      sources.delete(key)
    }
    requireRecord(sources.size === 0)
    return restored
  }
  const unpack = async (book: Book): Promise<Book> => {
    if (book.metadata !== undefined) validateWorkMetadata(book.metadata)
    const cover = book.cover as unknown as { path?: unknown; type?: unknown } | undefined
    const { cover: _stored, ...rest } = book
    if (cover === undefined) return rest as Book
    requireRecord(cover && typeof cover.path === 'string' && typeof cover.type === 'string')
    const image = await read(cover.path, cover.type)
    requireRecord(image.size > 0)
    return { ...rest, cover: image } as Book
  }
  const books: Book[] = []
  for (const book of manifest.books) books.push(await unpack(book))
  const files = await restoreFiles(manifest.files, books)
  const trash: TrashEntry[] = []
  for (const entry of manifest.trash) {
    const entryBooks: Book[] = []
    for (const book of list(entry.books) as unknown as Book[]) entryBooks.push(await unpack(book))
    const entryFiles = await restoreFiles(list(entry.files) as unknown as StoredFile[], entryBooks)
    trash.push({ ...entry, books: entryBooks, files: entryFiles })
  }
  let revisionBlobs: RevisionBlobRecord[] | undefined
  const checkedBlobs = new Map<string, StoredRevisionBlob>()
  let historyBytes = 0
  if (Array.isArray(manifest.revisionBlobs)) {
    revisionBlobs = []
    for (const item of manifest.revisionBlobs) {
      if (
        !item ||
        typeof item.hash !== 'string' ||
        item.path !== `revision-blobs/${item.hash}` ||
        (item.encoding !== 'gzip' && item.encoding !== 'json') ||
        !Number.isFinite(item.rawBytes) ||
        !Number.isFinite(item.storedBytes)
      ) {
        throw new BackupError('format')
      }
      historyBytes += item.rawBytes
      if (historyBytes > maxBackupTotalUncompressedBytes) throw new BackupError('tooLarge')
      const rawBlob = await read(item.path)
      checkBackupDocument(await validateRevision(item, rawBlob))
      const bytes = new Uint8Array(await rawBlob.arrayBuffer())
      revisionBlobs.push({
        hash: item.hash,
        encoding: item.encoding,
        data: bytes,
        rawBytes: item.rawBytes,
        storedBytes: item.storedBytes,
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
      })
      checkedBlobs.set(item.hash, item)
    }
  }
  for (const revision of manifest.revisions ?? []) {
    requireRecord(typeof revision.chapterId === 'string' && revision.chapterId.length
      && typeof revision.chapterTitle === 'string' && revision.chapterTitle.trim().length > 0
      && revision.chapterTitle.trim().length <= maxTitleLength && Number.isSafeInteger(revision.words) && revision.words >= 0
      && (revision.plainText === undefined || typeof revision.plainText === 'string'))
    if (revision.content !== undefined) {
      checkBackupDocument(revision.content) // v0.15.1 stored the document inline.
      checkInlineHash(revision.contentHash, revision.content)
      continue
    }
    const block = revision.blobHash && checkedBlobs.get(revision.blobHash)
    requireRecord(block && revision.contentHash === block.hash)
    requireRecord(revision.rawBytes === undefined || revision.rawBytes === block.rawBytes)
    if (revision.storedBytes !== undefined && revision.storedBytes !== block.storedBytes) {
      // An edit can reuse a block compressed in another browser. Older writers
      // recorded the size of their own proposed encoding even when deduplicating.
      // Normalize this estimate on the decoded copy only, after checking the
      // actual stored bytes, expanded length, document and both reference IDs.
      requireRecord(Number.isSafeInteger(revision.storedBytes)
        && revision.storedBytes > 0 && revision.storedBytes <= block.rawBytes)
      revision.storedBytes = block.storedBytes
    }
  }
  let taskData: TaskData | undefined
  if (manifest.taskData !== undefined) {
    const attachments = [...manifest.taskData.taskAttachments, ...manifest.taskData.taskTemplates.flatMap(t => t.attachments)]
    const types = new Map(attachments.map(a => [(a.content as unknown as { $taskResource?: string })?.$taskResource, a.type]))
    taskData = await decodeTaskResources(manifest.taskData, async (path) => {
      if (!/^tasks\/assets\/[a-f0-9]{64}\.bin$/.test(path) || !types.has(path)) throw new BackupError('format')
      return read(path, types.get(path)!, 16 * 1024 * 1024)
    })
    validateTasks(taskData)
    await validateTaskAssets(taskData)
  }
  return {
    ...(taskData ? { taskData } : {}),
    summary: summarize(manifest),
    storyBoards,
    bookChats: manifest.bookChats,
    foreshadowing: manifest.foreshadowing,
    books, files, editions: manifest.editions, chapters: manifest.chapters, trash,
    writingDays: manifest.writingDays ?? [],
    ideas: manifest.ideas,
    revisions: manifest.revisions,
    revisionBlobs, ideaRevisions: manifest.ideaRevisions, writingStyles: manifest.writingStyles,
    aiBaselines: manifest.aiBaselines !== undefined ? validateAiBaselines(manifest.aiBaselines) : undefined,
  }
}

async function applyBackup(db: IDBDatabase, contents: BackupContents, snapshot: ProtectedRows) {
  const storyBoards = structuredClone(contents.storyBoards ?? [])
  if (!validStoryRows(storyBoards, contents.books, contents.chapters, contents.trash)) throw new BackupError('format')
  const bookChats = structuredClone(contents.bookChats ?? [])
  if (!validBookChats(bookChats, contents.books, contents.trash)) throw new BackupError('format')
  const foreshadowing = structuredClone(contents.foreshadowing ?? [])
  if (!validForeshadowingRows(foreshadowing, contents.books) || !validTrashedForeshadowing(contents.trash)) throw new BackupError('format')
  const incomingTasks = contents.taskData === undefined ? undefined : structuredClone(contents.taskData)
  if (incomingTasks) { validateTasks(incomingTasks); await validateTaskAssets(incomingTasks) }
  // These are the exact rows to write and (for a trial) compare with the committed state.
  const rows: Record<string, unknown[]> = {
    books: contents.books, files: contents.files, editions: contents.editions,
    chapters: contents.chapters, trash: contents.trash, storyBoards,
    foreshadowing: foreshadowing.map(row => ({ ...row, revision: crypto.randomUUID() })),
    bookChats, revisions: contents.revisions ?? [], revisionBlobs: contents.revisionBlobs ?? [],
    aiBaselines: contents.aiBaselines ?? [],
  }
  // A stream in another window must not finish a pending turn from the restored snapshot.
  for (const chat of bookChats) for (const turn of chat.turns) if (!turn.reply) turn.id = crypto.randomUUID()
  if (contents.writingStyles) rows[styleStore] = contents.writingStyles
  if (incomingTasks) for (const name of taskStores) rows[name] = incomingTasks[name]
  if (contents.ideas) rows.ideas = contents.ideas
  if (contents.ideas || contents.ideaRevisions) rows.ideaRevisions = contents.ideaRevisions ?? []

  const tx = db.transaction([...libraryStores, 'writingDays', 'ideas', 'revisions', 'revisionBlobs', 'ideaRevisions', 'aiBaselines', 'bookChats', styleStore, ...taskStores], 'readwrite', { durability: 'strict' })
  try {
    await checkProtectedRows(tx, snapshot)
    for (const [name, records] of Object.entries(rows)) {
      const store = tx.objectStore(name)
      store.clear()
      for (const row of records) store.add(row)
    }
    // Preserve activity history across restores. On an empty trial DB this writes the exact rows.
    const days = tx.objectStore('writingDays')
    for (const day of contents.writingDays) {
      const stored = days.get(day.date)
      stored.onsuccess = () => {
        const current = stored.result as WritingDay | undefined
        if (!current || day.words > current.words) days.put(day)
      }
    }
    await committed(tx)
  } catch (error) {
    try { tx.abort() } catch { /* Already completed or aborted. */ }
    if (error instanceof DOMException && ['ConstraintError', 'DataError'].includes(error.name)) throw new BackupError('format')
    throw error
  }
  return { ...rows, writingDays: contents.writingDays } as Record<string, unknown[]>
}

// A profile that can store text may still fail or hang on a single File/Blob.
// Probe in an isolated database before writing any manuscript or clearing any store.
export async function checkRestoreStorage({ books, files, trash, taskData }: BackupContents) {
  if (files.length || books.some(coverOf) || trash.some(row => row.files.length || row.books.some(coverOf))
    || taskData?.taskAttachments.length || taskData?.taskTemplates.some(template => template.attachments.length)) {
    await checkFileStorage()
  }
}

async function trialRestore(file: Blob, password?: string) {
  const contents = await readBackup(file, password)
  await checkRestoreStorage(contents)
  await withTrialLibrary(async (db, stores) => {
    const empty = new Map(stores.map(name => [name, []]))
    const records = await applyBackup(db, contents, empty)
    const tx = db.transaction(stores)
    const expected = new Map<string, unknown[]>()
    for (const name of stores) {
      const path = tx.objectStore(name).keyPath!
      const key = (row: unknown) => {
        const record = row as Record<string, IDBValidKey>
        return typeof path === 'string' ? record[path] : path.map(part => record[part])
      }
      expected.set(name, (records[name] ?? []).slice().sort((a, b) => indexedDB.cmp(key(a), key(b))))
    }
    // A readback is inconclusive if the transaction aborts after its last
    // request. The handoff must never record this as a successful trial.
    await Promise.all([checkProtectedRows(tx, expected), committed(tx)])
  })
}

/** Replace the live library only after comparing the protected snapshot in the write transaction.
 * A trial never runs the live caches, notifications or window reload below. */
export async function restoreBackup(contents: BackupContents, snapshot: ProtectedRows) {
  await checkRestoreStorage(contents)
  const { clearAllBaselines } = await import('./ai/guard')
  await applyBackup(await openDatabase(), contents, snapshot)
  clearAllBaselines()
  clearWritingSnapshotClock()
  libraryChanges.dispatchEvent(new Event('update'))
  if (contents.writingStyles) styleChanges.dispatchEvent(new Event('change'))
  announceTasks()
  announceStoryChange()
}
