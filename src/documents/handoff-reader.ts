import { anchorMatches, sourceHash, validAnnotations } from '../annotations/model'
import { t } from '../i18n'
import { committed, openDatabase, resultOf } from '../library'
import { nextPaint } from '../ui'
import { anonymousChapter } from './anonymous-copy'
import type { HandoffChapter } from './handoff'
import { chapterText, maxChapters, wordCount } from './model'
import type { ChapterRecord, Edition } from './model'
import { documentNode } from './schema'

export interface DraftSummary { edition: Edition; label: string; chapters: HandoffChapter[]; words: number }
export interface Handoff { before: DraftSummary; after: DraftSummary }

const mismatch = () => new Error(t('handoff.changed'))
const invalid = () => new Error(t('handoff.incomplete'))

/** Both catalogs and their chapter records come from the same read-only
 * transaction. During a detail request, fetch just the requested chapters. */
async function snapshot(before: Edition, after: Edition, only?: { before?: string; after?: string }) {
  if (before.bookId !== after.bookId || before.library !== after.library || before.id === after.id) throw mismatch()
  const db = await openDatabase()
  const tx = db.transaction(['books', 'editions', 'chapters'], 'readonly')
  async function side(expected: Edition, chapterId?: string) {
    const key = [expected.library, expected.bookId, expected.id]
    const store = tx.objectStore('chapters')
    const chapters = !only ? resultOf(store.index('byEdition').getAll(key))
      : chapterId ? resultOf(store.get([...key, chapterId])).then(record => record ? [record] : []) : []
    const [edition, records]: [Edition | undefined, ChapterRecord[]] = await Promise.all([
      resultOf(tx.objectStore('editions').get(key)), chapters,
    ])
    if (!edition || edition.name !== expected.name || edition.revision !== expected.revision
      || edition.createdAt !== expected.createdAt) throw mismatch()
    if (!Array.isArray(edition.chapters) || !edition.chapters.length || edition.chapters.length > maxChapters
      || edition.chapters.some(item => !item || !item.id || typeof item.title !== 'string')
      || new Set(edition.chapters.map(item => item.id)).size !== edition.chapters.length) throw invalid()
    if (edition.chapters.length !== expected.chapters.length || edition.chapters.some(({ id, title }, index) =>
      expected.chapters[index]?.id !== id || expected.chapters[index].title !== title)) throw mismatch()
    if (only && chapterId && !records.length) throw mismatch()
    if (!only && records.length !== edition.chapters.length) throw invalid()
    return { edition, records: new Map(records.map(record => [record.id, record])) }
  }
  const [exists, first, second] = await Promise.all([
    resultOf(tx.objectStore('books').getKey([before.library, before.bookId])),
    side(before, only?.before), side(after, only?.after), committed(tx),
  ])
  if (!exists) throw new Error(t('store.thisWorkHasBeenRemovedFromTheLibrary'))
  return { before: first, after: second }
}

// Restoring a branch can reuse the numeric annotation revision. Only the
// anchors determine the counts. Keep neither quotes nor private notes in the report.
async function noteEvidence(notes: ChapterRecord['readingAnnotations']) {
  const damaged = notes !== undefined && !validAnnotations(notes)
  const anchorDigest = !damaged && notes?.items.length
    ? await sourceHash(JSON.stringify(notes.items.map(item => item.anchor))) : undefined
  return { annotationRevision: notes?.revision, damaged, anchorDigest }
}

// Use exactly the document serialization and positions used by documentSurface.
async function describe(record: ChapterRecord, title: string, position: number, keys: Map<string, number>): Promise<HandoffChapter> {
  const doc = documentNode(record.content)
  doc.check()
  if (doc.type.name !== 'doc' || !Number.isSafeInteger(record.revision) || record.revision < 0) throw invalid()
  const source = JSON.stringify(record.content)
  // Compare the actual editor trees. A missing empty content array or
  // the omission of an attribute with its default value is not a revision.
  // Retain the raw digest separately to detect replacement during review.
  const normalized = JSON.stringify(doc.toJSON())
  if (!keys.has(normalized)) keys.set(normalized, keys.size)
  const digest = await sourceHash(source)
  const notes = record.readingAnnotations
  const evidence = await noteEvidence(notes)
  let valid = 0, stale = 0
  if (notes && !evidence.damaged && notes.items.length) {
    const hash = normalized === source ? digest : await sourceHash(normalized)
    const quote = (from: number, to: number) => doc.textBetween(from, to, '\n', '\n')
    for (const item of notes.items) {
      if (anchorMatches(item.anchor, hash, 'document', doc.content.size, quote)) valid++
      else stale++
    }
  }
  const start = doc.firstChild?.type.name === 'heading' ? doc.firstChild.nodeSize : 0
  return {
    id: record.id, title, position, words: wordCount(record.content), key: keys.get(normalized)!,
    readable: Boolean(doc.textBetween(start, doc.content.size, '\n').trim()),
    digest, revision: record.revision, ...evidence, valid, stale,
  }
}

export async function readHandoff(before: Edition, after: Edition, signal: AbortSignal, labels: ReadonlyMap<string, string>): Promise<Handoff> {
  signal.throwIfAborted()
  const drafts = await snapshot(before, after)
  // Use exact string equality, not a similarity score or a digest as proof.
  // Only small numeric keys survive the initial scan.
  const keys = new Map<string, number>()
  async function summarize({ edition, records }: typeof drafts.before): Promise<DraftSummary> {
    let words = 0
    const chapters: HandoffChapter[] = []
    for (const [index, item] of edition.chapters.entries()) {
      if (index && index % 80 === 0) await nextPaint()
      signal.throwIfAborted()
      const record = records.get(item.id)
      if (!record) throw invalid()
      const chapter = await describe(record, item.title, index + 1, keys).catch(() => { throw invalid() })
      chapters.push(chapter)
      words += chapter.words
      records.delete(item.id)
    }
    return { edition, label: labels.get(edition.id) ?? edition.name, chapters, words }
  }
  return { before: await summarize(drafts.before), after: await summarize(drafts.after) }
}

async function verifiedChapter(records: Map<string, ChapterRecord>, chapter: HandoffChapter) {
  const record = records.get(chapter.id)
  if (!record || record.revision !== chapter.revision || record.readingAnnotations?.revision !== chapter.annotationRevision) {
    throw mismatch()
  }
  const evidence = await noteEvidence(record.readingAnnotations)
  if (evidence.damaged !== chapter.damaged || evidence.anchorDigest !== chapter.anchorDigest
    || await sourceHash(JSON.stringify(record.content)) !== chapter.digest) throw mismatch()
  records.delete(chapter.id)
  return record
}

/** A missing or unscoped notification could involve any row, including an
 * unpaired or filtered one. Verify the original snapshot without re-pairing. */
export async function verifyHandoff(summary: Handoff, signal: AbortSignal) {
  const drafts = await snapshot(summary.before.edition, summary.after.edition)
  for (const side of ['before', 'after'] as const) {
    for (const chapter of summary[side].chapters) {
      signal.throwIfAborted()
      await verifiedChapter(drafts[side].records, chapter)
    }
  }
}

export async function readHandoffText(summary: Handoff, before?: HandoffChapter, after?: HandoffChapter) {
  const drafts = await snapshot(summary.before.edition, summary.after.edition, { before: before?.id, after: after?.id })
  async function text(records: Map<string, ChapterRecord>, chapter?: HandoffChapter) {
    if (!chapter) return
    const record = await verifiedChapter(records, chapter)
    // Plain text only. Omit cover, image bytes, alt text, comments and private work fields.
    const copy = anonymousChapter({ title: chapter.title, content: record.content }, t('export.imageOmitted'))
    return chapterText(copy.content).split('\n')
  }
  return { before: await text(drafts.before.records, before), after: await text(drafts.after.records, after) }
}
