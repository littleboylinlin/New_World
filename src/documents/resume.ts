import { t } from '../i18n'
import { openDatabase, resultOf } from '../library'
import type { Book } from '../library'
import { bookPath, link } from '../ui'
import { writingResolver } from './editor-prefs'
import type { ChapterInfo, Edition } from './model'

export interface WritingTarget {
  edition: Edition
  chapter: ChapterInfo
}

export function writingPath({ edition, chapter }: WritingTarget) {
  return `${bookPath(edition.library, edition.bookId, edition.id)}/chapter/${chapter.id}`
}

export function writingLink(target: WritingTarget) {
  const label = t('reader.continueEditing', [target.edition.name, target.chapter.title])
  const entry = link(writingPath(target), label, 'continue-editing')
  entry.title = label
  return entry
}

/** One metadata-only transaction, without opening manuscripts, attachments or original files. */
export async function writingTargets(books: Book[]) {
  const targets = new Map<Book, WritingTarget>()
  if (!books.length) return targets
  const resolve = writingResolver()
  const db = await openDatabase()
  const index = db.transaction('editions').objectStore('editions').index('byBook')
  await Promise.all(books.map(async (book) => {
    const editions = await resultOf<Edition[]>(index.getAll([book.library, book.id]))
    const target = resolve(editions)
    if (target) targets.set(book, target)
  }))
  return targets
}
