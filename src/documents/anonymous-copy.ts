import type { JSONContent } from '@tiptap/core'
import type { ChapterInput } from './model'

export const reviewTitle = 'Review copy'

/** Work on a new tree. Keep visible text and structure, never the source image,
 * its alt text or its embedded metadata. Only formatting attributes are needed. */
export function anonymousChapter(chapter: ChapterInput, omitted: string): ChapterInput {
  function clean(node: JSONContent): JSONContent {
    if (node.type === 'image') return { type: 'paragraph', content: [{ type: 'text', text: omitted }] }
    const copy: JSONContent = { type: node.type }
    // A legacy JSON block may carry an extra text field ignored by the editor.
    if (node.type === 'text') copy.text = node.text
    else if (node.content) copy.content = node.content.map(clean)
    if (node.marks) copy.marks = node.marks.map(({ type }) => ({ type }))
    if (node.type === 'heading' && Number.isSafeInteger(node.attrs?.level)) copy.attrs = { level: node.attrs?.level }
    if (node.type === 'orderedList' && Number.isSafeInteger(node.attrs?.start)) copy.attrs = { start: node.attrs?.start }
    if (node.type === 'tableHeader' || node.type === 'tableCell') {
      const { colspan, rowspan, colwidth } = node.attrs ?? {}
      copy.attrs = {
        ...(Number.isSafeInteger(colspan) && { colspan }),
        ...(Number.isSafeInteger(rowspan) && { rowspan }),
        ...(Array.isArray(colwidth) && colwidth.every(Number.isSafeInteger) && { colwidth }),
      }
    }
    return copy
  }
  return { title: chapter.title, content: { type: 'doc', content: chapter.content.content?.map(clean) } }
}

// Intl.Locale only checks syntax. “Alice-Bell” can parse as a language
// and a script. Only carry known public subtags into a review copy. Use
// manuscript detection for everything else, leaving the stored tag alone.
const publicTags = {
  zh: { scripts: ['Hans', 'Hant'], regions: ['CN', 'TW', 'HK', 'MO', 'SG', 'MY'] },
  en: { scripts: ['Latn'], regions: ['GB', 'US', 'CA', 'AU', 'IE', 'NZ', 'IN', 'ZA', 'SG', 'HK', 'PH', 'MY', '001'] },
}

export function anonymousLanguage(language?: string) {
  if (!language) return undefined
  try {
    const { language: code, script, region } = new Intl.Locale(language)
    if (code !== 'zh' && code !== 'en') return undefined
    const { scripts, regions } = publicTags[code]
    return [code, script && scripts.includes(script) && script, region && regions.includes(region) && region].filter(Boolean).join('-')
  } catch {
    return undefined
  }
}

// Check the generated package, including fields that a book reader or word
// processor can display even without a visible title page. A missing or
// unreadable part is a verification failure, never permission to download.
export async function verifyAnonymousArchive(format: 'docx' | 'epub', output: Blob, language: string | undefined) {
  if (!language || anonymousLanguage(language) !== language) return false
  const { openPackage, xml } = await import('../archive-preview')
  const archive = await openPackage(output, new AbortController().signal)
  for (const name of archive.entries.keys()) {
    if (/(?:^|\/)(?:images\/|media\/|titlepage\.|cover\.)/i.test(name)) return false
  }
  const hasTitle = (doc: Document, tag: string) => {
    const titles = doc.getElementsByTagNameNS('*', tag)
    return titles.length === 1 && titles[0].textContent?.trim() === reviewTitle
  }
  const hidden = ['creator', 'description', 'lastModifiedBy', 'docAuthor', 'contributor', 'publisher', 'subject', 'keywords']
  const containsIdentity = (doc: Document) => hidden.some(name => doc.getElementsByTagNameNS('*', name).length > 0)
  if (format === 'epub') {
    const opf = xml(await archive.text('OEBPS/content.opf'))
    const ncx = xml(await archive.text('OEBPS/toc.ncx'))
    const languages = opf.getElementsByTagNameNS('*', 'language')
    if (languages.length !== 1 || languages[0].textContent !== language) return false
    if ([opf, ncx].some(doc => doc.documentElement.getAttribute('xml:lang') !== language)) return false
    return hasTitle(opf, 'title') && hasTitle(ncx, 'docTitle') && !containsIdentity(opf) && !containsIdentity(ncx)
  }
  const core = xml(await archive.text('docProps/core.xml'))
  if (!hasTitle(core, 'title') || containsIdentity(core)) return false
  const styles = xml(await archive.text('word/styles.xml'))
  const languages = [...styles.getElementsByTagNameNS('*', 'lang')]
  const eastAsia = language.startsWith('zh') ? language : 'zh-CN'
  if (!languages.length || languages.some(node => node.getAttribute('w:val') !== language || node.getAttribute('w:eastAsia') !== eastAsia)) return false
  for (const name of ['docProps/app.xml', 'docProps/custom.xml']) {
    if (!archive.entries.has(name)) continue
    const properties = xml(await archive.text(name))
    for (const field of ['Company', 'Manager', 'property']) {
      if ([...properties.getElementsByTagNameNS('*', field)].some(node => node.textContent?.trim())) return false
    }
  }
  return true
}
