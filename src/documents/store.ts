import { editionWordCounts, noteSingleEdit } from './count-cache'
import { t } from '../i18n'
import { ConfirmStateConflictError, computeChapterDeleteFingerprint, computeEditionDeleteFingerprint, hashDocumentContent } from '../confirm-state'
import { announced, committed, maxTitleLength, openDatabase, resultOf, trashEntry, writing } from '../library'
import type { Book, ChapterRevision, LibraryId, TrashEntry, WrittenBook } from '../library'
import { emptyChapter, maxChapters, wordCount } from './model'
import type { ChapterInput, ChapterRecord, DocumentContent, Edition, EditionBundle, EditionKey } from './model'
import { validateWorkMetadata } from '../work-metadata'
import { firstChapterTitle } from '../work-language'
import type { WorkMetadata } from '../work-metadata'
import { recordWriting } from '../writing-stats'
import { announceStoryChange } from '../story-settings/changes'
import { buildDeduplicatedRevision } from './revisions'
import { keptWritingSnapshots, noteWritingSnapshot, noteWritingStart, planWritingSnapshot } from './writing-history'
import type { WritingSnapshot } from './writing-history'

const editionKey = (edition: EditionKey) => [edition.library, edition.bookId, edition.id]
const chapterKey = (edition: EditionKey, id: string) => [...editionKey(edition), id]

function checkedTitle(value: string) {
  const title = value.trim()
  if (!title || title.length > maxTitleLength) throw new Error(t('store.enterAValidName'))
  return title
}

// Queue writes while the IndexedDB callback owns the active transaction, including in Safari.
function updateRecord<T, R>(tx: IDBTransaction, request: IDBRequest<T>, write: (record: T) => R) {
  const { step, done } = writing<R>(tx)
  request.onsuccess = step(() => write(request.result))
  return done()
}

type EditionOptions = Pick<Edition, 'source'> & Partial<Pick<Edition, 'notes' | 'copiedFrom' | 'originalId'>>
  & { sourceDigest?: string } // Transaction guard only. Never stored on an edition.

function assembleEdition(book: Book, name: string, inputs: ChapterInput[], options: EditionOptions) {
  if (!inputs.length || inputs.length > maxChapters) throw new Error(t('store.aManuscriptMustHaveBetween1AndChapters', [maxChapters]))
  const id = crypto.randomUUID()
  const edition: Edition = {
    library: book.library, bookId: book.id, id, name: checkedTitle(name),
    source: options.source, notes: options.notes ?? [], copiedFrom: options.copiedFrom, originalId: options.originalId,
    chapters: inputs.map((chapter) => ({ id: crypto.randomUUID(), title: checkedTitle(chapter.title) })),
    createdAt: Date.now(), revision: 0,
  }
  const records = inputs.map((chapter, index) => newChapter(edition, edition.chapters[index].id, chapter.content))
  return { edition, records }
}

function newChapter(edition: EditionKey, id: string, content: DocumentContent): ChapterRecord {
  return { library: edition.library, bookId: edition.bookId, editionId: edition.id, id, content, revision: 0 }
}

function addRecords(tx: IDBTransaction, edition: Edition, records: ChapterRecord[]) {
  tx.objectStore('editions').add(edition)
  const chapters = tx.objectStore('chapters')
  for (const chapter of records) chapters.add(chapter)
}

export async function createNovel(library: LibraryId, name: string, metadata?: WorkMetadata) {
  if (!globalThis.crypto?.randomUUID) throw new Error(t('store.openNewWorldOverHttpsOrOnLocalhost'))
  if (metadata !== undefined) validateWorkMetadata(metadata)
  const book: WrittenBook = { library, id: crypto.randomUUID(), title: checkedTitle(name), format: 'draft', importedAt: Date.now(), ...(metadata !== undefined ? { metadata: structuredClone(metadata) } : {}) }
  const { edition, records } = assembleEdition(book, t('store.manuscript'), [emptyChapter(firstChapterTitle(metadata))], { source: 'blank' })
  const db = await openDatabase()
  const tx = db.transaction(['books', 'editions', 'chapters'], 'readwrite', { durability: 'strict' })
  tx.objectStore('books').add(book)
  addRecords(tx, edition, records)
  await committed(tx)
  return { book, edition }
}

export async function createEdition(book: Book, inputs: ChapterInput[], options: EditionOptions, name?: string) {
  const draft = assembleEdition(book, name ?? t('store.manuscript'), inputs, options)
  const db = await openDatabase()
  const tx = db.transaction(['books', 'editions', 'chapters'], 'readwrite', { durability: 'strict' })
  const exists = tx.objectStore('books').get([book.library, book.id])
  const original = options.sourceDigest && options.originalId && options.originalId !== book.id
    ? tx.objectStore('books').get([book.library, options.originalId]) : exists
  const existing = tx.objectStore('editions').index('byBook').getAll([book.library, book.id])
  const created = await updateRecord(tx, existing, (editions: Edition[]) => {
    if (!exists.result) throw new Error(t('store.thisWorkHasBeenRemovedFromTheLibrary'))
    if (exists.result.workId) throw new Error(t('continuation.createOnProject'))
    if (options.sourceDigest !== undefined && (original.result?.digest !== options.sourceDigest
      || (original.result.workId ?? original.result.id) !== book.id)) throw new Error(t('import.sourceChanged'))
    if (name === undefined) {
      const names = new Set(editions.map((edition) => edition.name))
      for (let i = 2; names.has(draft.edition.name); i++) draft.edition.name = t('store.manuscript193', [i])
    }
    addRecords(tx, draft.edition, draft.records)
    return draft.edition
  })
  announceStoryChange({ library: book.library, bookId: book.id })
  return created
}

export async function listEditions(library: LibraryId, bookId: string): Promise<Edition[]> {
  return (await listEditionGroups(library, [bookId]))[0]
}

/** Fetch only edition directories, in one read transaction for all sources. */
export async function listEditionGroups(library: LibraryId, bookIds: string[]): Promise<Edition[][]> {
  const db = await openDatabase()
  const index = db.transaction('editions').objectStore('editions').index('byBook')
  return Promise.all(bookIds.map(async bookId => {
    const editions: Edition[] = await resultOf(index.getAll([library, bookId]))
    return editions.sort((left, right) => left.createdAt - right.createdAt)
  }))
}

export async function readChapter(edition: EditionKey, id: string): Promise<ChapterRecord> {
  const db = await openDatabase()
  const chapter = await resultOf(db.transaction('chapters').objectStore('chapters').get(chapterKey(edition, id)))
  if (!chapter) throw new Error(t('store.thisChapterHasBeenRemoved'))
  return chapter
}

/** Autosaves stay off libraryChanges to keep typing light; listeners that need them use this instead. */
export const chapterSaves = new EventTarget()

export async function saveChapter(edition: EditionKey, chapter: ChapterRecord, content: DocumentContent) {
  const now = Date.now()
  let snapshot: WritingSnapshot | undefined
  try { snapshot = await planWritingSnapshot(edition, chapter, content, now) } catch { /* History never holds up a save. */ }
  let outcome: { saved: ChapterRecord; kept: boolean } | undefined
  if (snapshot) {
    try {
      outcome = await writeChapter(edition, chapter, content, snapshot)
      if (outcome.kept) noteWritingSnapshot(edition, chapter.id, snapshot.at)
    } catch {
      // Keeping the old text must never cost the save itself (a full disk, say); a real conflict fails again below.
    }
  }
  outcome ??= await writeChapter(edition, chapter, content)
  if (!outcome.kept && !wordCount(chapter.content) && wordCount(content) > 0) noteWritingStart(edition, chapter.id, now)
  chapterSaves.dispatchEvent(new CustomEvent('save', {
    detail: { library: edition.library, bookId: edition.bookId, editionId: edition.id, chapterId: chapter.id, snapshot: outcome.kept },
  }))
  return outcome.saved
}

// Two restored branches can have the same chapter ID and revision. Compare the entire
// JSON tree (including marks and image attributes) without serializing embedded images.
export function sameContent(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, index) => sameContent(value, b[index]))
  if (Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key)
    && sameContent((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

/** A revision number alone does not identify the contents after a backup restore.
 * Annotation changes are independent of manuscript text. */
export function sameChapterText(saved: ChapterRecord, stored?: ChapterRecord) {
  return !!stored && saved.library === stored.library && saved.bookId === stored.bookId
    && saved.editionId === stored.editionId && saved.id === stored.id
    && saved.revision === stored.revision && sameContent(saved.content, stored.content)
}

async function writeChapter(edition: EditionKey, chapter: ChapterRecord, content: DocumentContent, snapshot?: WritingSnapshot) {
  const db = await openDatabase()
  const stores = snapshot ? ['chapters', 'writingDays', 'editions', 'revisions', 'revisionBlobs'] : ['chapters', 'writingDays']
  const tx = db.transaction(stores, 'readwrite', { durability: 'strict' })
  const chapters = tx.objectStore('chapters')
  let kept = false
  const saved = await updateRecord(tx, chapters.get(chapterKey(edition, chapter.id)), (stored: ChapterRecord | undefined) => {
    if (!stored) throw new Error(t('store.thisChapterHasBeenRemovedTheCurrentText'))
    if (!sameChapterText(chapter, stored)) {
      throw new Error(t('store.thisChapterWasUpdatedInAnotherPageSave'))
    }
    const next = { ...stored, content, revision: stored.revision + 1 }
    chapters.put(next)
    const words = wordCount(content)
    noteSingleEdit(tx, next, words)
    const delta = words - wordCount(stored.content)
    if (delta > 0) recordWriting(tx.objectStore('writingDays'), delta)
    // Only when the stored text is still the one the snapshot was prepared from.
    if (snapshot && hashDocumentContent(stored.content) === snapshot.payload.blob.hash) {
      keepWritingSnapshot(tx, edition, stored, snapshot, () => { kept = true })
    }
    return next
  })
  return { saved, kept }
}

/** Adds the text a save replaces to the chapter's history and drops writing snapshots beyond the kept number. */
function keepWritingSnapshot(tx: IDBTransaction, edition: EditionKey, stored: ChapterRecord, snapshot: WritingSnapshot, onKept: () => void) {
  const blobs = tx.objectStore('revisionBlobs')
  const revisions = tx.objectStore('revisions')
  const editionReq = tx.objectStore('editions').get(editionKey(edition))
  const blobReq = blobs.get(snapshot.payload.blob.hash)
  const rowsReq = revisions.index('byChapter').getAll(chapterKey(edition, stored.id))
  rowsReq.onsuccess = () => {
    try {
      const info: Edition | undefined = editionReq.result
      if (!info) return
      const existing = rowsReq.result as ChapterRevision[]
      if (existing.some((row) => row.chapterRevision === stored.revision && row.contentHash === snapshot.payload.blob.hash)) return
      if (!blobReq.result) blobs.put(snapshot.payload.blob)
      const chapterTitle = info.chapters.find((entry) => entry.id === stored.id)?.title ?? stored.id
      const added = buildDeduplicatedRevision({
        edition: info, chapter: stored, chapterTitle, source: 'writing', action: snapshot.action, createdAt: snapshot.at,
      }, snapshot.payload)
      revisions.add(added)
      onKept()
      const extra = [...existing, added].filter((row) => row.source === 'writing')
        .sort((a, b) => b.createdAt - a.createdAt || (b.chapterRevision ?? 0) - (a.chapterRevision ?? 0))
        .slice(keptWritingSnapshots)
      if (!extra.length) return
      const gone = new Set(extra.map((row) => row.id))
      for (const row of extra) revisions.delete(row.id)
      const unused = new Set(extra.flatMap((row) => row.blobHash ? [row.blobHash] : []))
      const allReq = revisions.getAll()
      allReq.onsuccess = () => {
        try {
          for (const row of allReq.result as ChapterRevision[]) if (!gone.has(row.id) && row.blobHash) unused.delete(row.blobHash)
          for (const hash of unused) blobs.delete(hash)
        } catch {
          try { tx.abort() } catch { /* Already completed or aborted. */ }
        }
      }
    } catch {
      try { tx.abort() } catch { /* Already completed or aborted. */ }
    }
  }
}

export async function readBundle(key: EditionKey): Promise<EditionBundle> {
  const db = await openDatabase()
  const tx = db.transaction(['editions', 'chapters'])
  const [edition, chapters]: [Edition | undefined, ChapterRecord[]] = await Promise.all([
    resultOf(tx.objectStore('editions').get(editionKey(key))),
    resultOf(tx.objectStore('chapters').index('byEdition').getAll(editionKey(key))),
  ])
  if (!edition) throw new Error(t('store.thisEditableVersionHasBeenRemoved'))
  const byId = new Map(chapters.map((chapter) => [chapter.id, chapter.content]))
  return { edition, chapters: edition.chapters.map(({ id, title }) => {
    const content = byId.get(id)
    if (!content) throw new Error(t('store.someChaptersCouldNotBeReadFromThe'))
    return { title, content }
  }) }
}

/** An export is bound to the titles and order the author actually selected.
 * Ignore unrelated edits, but never read a catalog and its text in different
 * transactions or fall back to a removed chapter. */
export async function readExportChapters(expected: Edition, ids: Set<string>) {
  const db = await openDatabase()
  const tx = db.transaction(['books', 'editions', 'chapters'])
  const store = tx.objectStore('chapters')
  const selected = expected.chapters.filter(info => ids.has(info.id))
  const records: Promise<(ChapterRecord | undefined)[]> = selected.length === expected.chapters.length
    ? resultOf(store.index('byEdition').getAll(editionKey(expected)))
    : Promise.all(selected.map(({ id }) => resultOf(store.get(chapterKey(expected, id)))))
  const [work, edition, values] = await Promise.all([
    resultOf(tx.objectStore('books').getKey([expected.library, expected.bookId])),
    resultOf<Edition | undefined>(tx.objectStore('editions').get(editionKey(expected))),
    records, committed(tx),
  ])
  if (!work) throw new Error(t('store.thisWorkHasBeenRemovedFromTheLibrary'))
  if (!edition) throw new Error(t('store.thisEditableVersionHasBeenRemoved'))
  const order = edition.chapters.filter(info => ids.has(info.id))
  const byId = new Map(values.filter((r): r is ChapterRecord => !!r).map(record => [record.id, record]))
  if (order.length !== ids.size || selected.length !== ids.size || selected.some(info => !byId.has(info.id))) {
    throw new Error(t('export.aSelectedChapterHasBeenRemovedChooseChapters'))
  }
  if (edition.name !== expected.name || order.some(({ id, title }, i) => id !== selected[i].id || title !== selected[i].title)) {
    throw new Error(t('export.sourceChanged'))
  }
  return order.map(({ id, title }) => ({ id, title, content: byId.get(id)!.content }))
}

export async function readChapterRecords(key: EditionKey): Promise<ChapterRecord[]> {
  const db = await openDatabase()
  return resultOf(db.transaction('chapters').objectStore('chapters').index('byEdition').getAll(editionKey(key)))
}

type ChapterChange = { type: 'add'; title: string } | { type: 'rename'; id: string; title: string }
  | { type: 'move'; id: string; offset: -1 | 1 } | { type: 'reorder'; order: string[] } | { type: 'delete'; id: string; expectedFingerprint?: string }

export async function chapterWordCounts(key: EditionKey) {
  return editionWordCounts(await openDatabase(), key)
}

export async function changeChapters(edition: Edition, change: ChapterChange) {
  const db = await openDatabase()
  const reset = change.type === 'delete' && edition.chapters.length === 1
  const stores = ['editions', 'chapters', 'trash']
  if (reset) stores.push('books')
  const tx = db.transaction(stores, 'readwrite', { durability: 'strict' })
  const work = reset ? tx.objectStore('books').get([edition.library, edition.bookId]) : undefined
  const editions = tx.objectStore('editions')
  const records = tx.objectStore('chapters')
  // A deleted chapter is read before the directory so its text can move to the trash.
  const removed = change.type === 'delete' ? records.get(chapterKey(edition, change.id)) : undefined
  const expectedFingerprint = change.type === 'delete' ? change.expectedFingerprint : undefined
  const conflictMsg = 'Chapter changed before confirmation completed.'
  let trashed: TrashEntry | undefined
  const changed = await announced(updateRecord(tx, editions.get(editionKey(edition)), (stored: Edition | undefined) => {
    if (!stored) {
      if (expectedFingerprint !== undefined) throw new ConfirmStateConflictError(conflictMsg)
      throw new Error(t('store.thisEditableVersionHasBeenRemoved'))
    }
    if (stored.revision !== edition.revision) {
      if (expectedFingerprint !== undefined) throw new ConfirmStateConflictError(conflictMsg)
      throw new Error(t('store.theChapterListWasUpdatedInAnotherPage'))
    }
    const chapters = [...stored.chapters]
    let selected: string
    function append(title: string) {
      const id = crypto.randomUUID()
      chapters.push({ id, title: checkedTitle(title) })
      records.add(newChapter(stored!, id, emptyChapter().content))
      return id
    }

    if (change.type === 'add') {
      if (chapters.length >= maxChapters) throw new Error(t('store.eachEditableVersionCanContainUpToChapters', [maxChapters]))
      selected = append(change.title)
    } else if (change.type === 'reorder') {
      if (change.order.length !== chapters.length) {
        throw new Error('Invalid chapter reorder: chapter count mismatch.')
      }
      const seen = new Set<string>()
      const byId = new Map(chapters.map((chapter) => [chapter.id, chapter]))
      const reordered: typeof chapters = []
      for (const id of change.order) {
        if (seen.has(id)) throw new Error('Invalid chapter reorder: duplicate chapter id.')
        const found = byId.get(id)
        if (!found) throw new Error('Invalid chapter reorder: unknown chapter id.')
        seen.add(id)
        reordered.push(found)
      }
      chapters.splice(0, chapters.length, ...reordered)
      selected = chapters[0]?.id ?? ''
    } else {
      const index = chapters.findIndex((chapter) => chapter.id === change.id)
      if (index < 0) {
        if (expectedFingerprint !== undefined) throw new ConfirmStateConflictError(conflictMsg)
        throw new Error(t('store.thisChapterHasBeenRemoved'))
      }
      selected = change.id
      if (change.type === 'rename') chapters[index] = { ...chapters[index], title: checkedTitle(change.title) }
      if (change.type === 'move') {
        const target = index + change.offset
        if (target < 0 || target >= chapters.length) return { edition: stored, selected }
        const moved = chapters[index]
        chapters[index] = chapters[target]
        chapters[target] = moved
      }
      if (change.type === 'delete') {
        if (!removed?.result) {
          if (expectedFingerprint !== undefined) throw new ConfirmStateConflictError(conflictMsg)
          throw new Error(t('store.theChapterWasNotFoundInThisEditable'))
        }
        if (
          expectedFingerprint !== undefined &&
          computeChapterDeleteFingerprint(stored, removed.result, index) !== expectedFingerprint
        ) {
          throw new ConfirmStateConflictError(conflictMsg)
        }
        trashed = trashEntry('chapter', stored.library, stored.bookId, chapters[index].title)
        trashed.chapters = [removed.result]
        trashed.position = { editionId: stored.id, index }
        tx.objectStore('trash').add(trashed)
        chapters.splice(index, 1)
        records.delete(chapterKey(stored, change.id))
        selected = chapters.length ? chapters[Math.min(index, chapters.length - 1)].id : append(firstChapterTitle(work?.result?.metadata) ?? t('editor.firstChapter'))
      }
    }
    const next = { ...stored, chapters, revision: stored.revision + 1 }
    editions.put(next)
    return { edition: next, selected, trashed }
  }))
  announceStoryChange({ library: edition.library, bookId: edition.bookId })
  return changed
}

export async function deleteEdition(edition: EditionKey, expectedFingerprint?: string) {
  const db = await openDatabase()
  const tx = db.transaction(['editions', 'chapters', 'trash'], 'readwrite', { durability: 'strict' })
  const editions = tx.objectStore('editions')
  const chapters = tx.objectStore('chapters')
  const { step, done } = writing<TrashEntry>(tx)
  const conflictMsg = 'Edition changed before confirmation completed.'
  const stored = editions.get(editionKey(edition))
  const records = chapters.index('byEdition').getAll(editionKey(edition))
  records.onsuccess = step(() => {
    const current: Edition | undefined = stored.result
    if (!current) {
      if (expectedFingerprint !== undefined) throw new ConfirmStateConflictError(conflictMsg)
      throw new Error(t('store.thisEditableVersionHasBeenRemoved'))
    }
    const editionRecords = records.result as ChapterRecord[]
    if (expectedFingerprint !== undefined && computeEditionDeleteFingerprint(current, editionRecords) !== expectedFingerprint) {
      throw new ConfirmStateConflictError(conflictMsg)
    }
    const entry = trashEntry('edition', current.library, current.bookId, current.name)
    entry.editions = [current]
    entry.chapters = editionRecords
    editions.delete(editionKey(current))
    for (const chapter of entry.chapters) chapters.delete(chapterKey(current, chapter.id))
    tx.objectStore('trash').add(entry)
    return entry
  })
  const deleted = await announced(done())
  announceStoryChange({ library: edition.library, bookId: edition.bookId })
  return deleted
}
