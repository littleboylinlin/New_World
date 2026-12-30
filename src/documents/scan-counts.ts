import { wordCount } from './word-count'
import type { ChapterRecord } from './model'

export type CountRow = { key: string[]; revision: number; words: number }
export const countKey = (chapter: ChapterRecord) => [chapter.library, chapter.bookId, chapter.editionId, chapter.id]

/** Short, bounded reads leave gaps for strict editor writes. The caller discards
 * the scan if a relevant or unidentifiable write spans the batches. */
export async function scanCounts(db: IDBDatabase, edition?: string[], progress?: () => void) {
  const rows: CountRow[] = []
  let after: string[] | undefined
  const limit = 8
  const upper = edition && [...edition, []]
  let yielded = performance.now()
  for (;;) {
    const range = edition
      ? IDBKeyRange.bound(after ?? edition, upper, !!after)
      : after ? IDBKeyRange.lowerBound(after, true) : undefined
    const records = await new Promise<ChapterRecord[]>((resolve, reject) => {
      const request = db.transaction('chapters').objectStore('chapters').getAll(range, limit)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    })
    for (const chapter of records) {
      after = countKey(chapter)
      rows.push({ key: after, revision: chapter.revision, words: wordCount(chapter.content) })
    }
    if (records.length < limit) return rows
    if (progress) {
      if (rows.length % 64 === 0) progress()
    } else if (performance.now() - yielded > 8) {
      await new Promise(resolve => setTimeout(resolve, 0))
      yielded = performance.now()
    }
  }
}
