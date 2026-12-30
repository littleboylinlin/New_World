import { t } from '../i18n'
import type { JSONContent } from '@tiptap/core'
import type { ReadingAnnotations } from '../annotations/model'
import type { LibraryId } from '../library'

export type DocumentContent = JSONContent & { type: 'doc' }

export interface ChapterInfo {
  id: string
  title: string
}

export interface ChapterInput {
  title: string
  content: DocumentContent
}

export interface EditionKey {
  library: LibraryId
  bookId: string
  id: string
}

export interface Edition extends EditionKey {
  name: string
  source: 'original' | 'blank' | 'copy'
  copiedFrom?: string
  originalId?: string
  notes: string[]
  chapters: ChapterInfo[]
  createdAt: number
  revision: number
}

export interface ChapterRecord {
  readingAnnotations?: ReadingAnnotations
  library: LibraryId
  bookId: string
  editionId: string
  id: string
  content: DocumentContent
  revision: number
}

export interface EditionBundle {
  edition: Edition
  chapters: ChapterInput[]
}

export const maxChapters = 2000
export const maxImageBytes = 4 * 1024 * 1024
export const maxEditionImageBytes = 24 * 1024 * 1024

export function emptyChapter(title = t('editor.firstChapter')): ChapterInput {
  return { title, content: { type: 'doc', content: [{ type: 'paragraph' }] } }
}

export function chapterText(content: DocumentContent, paragraphSeparator = '\n', imagePlaceholder?: string) {
  function text(node: JSONContent): string {
    if (node.type === 'image') return imagePlaceholder ?? (node.attrs?.alt ? t('docxExport.image', [node.attrs.alt]) : t('docxExport.image46'))
    if (node.type === 'hardBreak') return '\n'
    if (node.type === 'horizontalRule') return '\n——\n'
    const separator = node.type === 'doc' ? paragraphSeparator
      : node.type === 'tableRow' ? '\t'
        : /^(blockquote|table|tableCell|tableHeader|listItem|bulletList|orderedList)$/.test(node.type ?? '') ? '\n' : ''
    return node.type === 'text' ? node.text ?? '' : node.content?.map(text).join(separator) ?? ''
  }
  return text(content)
}

export { countText, wordCount } from './word-count'
export { hasChapterHeading, openingHeading } from './chapter-heading.mjs'
