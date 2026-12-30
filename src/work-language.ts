import type { WorkMetadata } from './work-metadata'

/** Older projects could put any inert JSON in metadata.language. Only a valid
 * language tag may affect markup. Keep the stored value intact on read. */
export function workLanguage(metadata?: WorkMetadata) {
  const value = metadata?.language
  if (typeof value !== 'string' || !value.trim() || value.length > 128) return undefined
  try { return new Intl.Locale(value.trim()).toString() } catch { return undefined }
}

export function firstChapterTitle(metadata?: WorkMetadata) {
  switch (workLanguage(metadata)?.split('-')[0]) {
    case 'en': return 'Chapter 1'
    case 'zh': return '第一章'
    default: return undefined // Use the existing interface-language default.
  }
}
