import { locale, t } from '../i18n'
import { decodeText, textEncodings } from '../formats'
import type { TextEncoding } from '../formats'
import { maxTextPreviewSize } from '../text-preview'
import { chapterCharacters, restoreTxtLines } from './text-layout'
import { downloadFile, element } from '../ui'
import { applyExportStyle, exportStyles, printPageStyle } from './export-style'
import type { ExportPreset } from './export-style'
import { chapterText, hasChapterHeading } from './model'
import type { ChapterInput } from './model'
import { toMarkup } from './schema'
import paperCSS from './export-paper.css?raw'
import './export-paper.css'
import { workInfoSection, workInfoText } from './work-export'
import type { ExportCopy, ExportWorkInfo } from './work-export'
import { verifyAnonymousArchive } from './anonymous-copy'

export const outputFormats = {
  txt: 'TXT',
  md: 'Markdown',
  html: 'HTML',
  docx: 'DOCX',
  pdf: 'PDF',
  epub: 'EPUB',
} as const

export type OutputFormat = keyof typeof outputFormats
type TextFormat = 'txt' | 'md'

export function isTextFormat(format: OutputFormat): format is TextFormat {
  return format === 'txt' || format === 'md'
}

export function usesExportStyle(format: OutputFormat): boolean {
  return format === 'html' || format === 'docx' || format === 'pdf'
}

function article(chapters: ChapterInput[], preset?: ExportPreset, information?: ExportWorkInfo) {
  const paper = element('article', 'export-paper')
  if (preset) applyExportStyle(paper, preset)
  const introduction = workInfoSection(information)
  if (introduction) paper.append(introduction)
  for (const chapter of chapters) {
    const section = element('section')
    if (!hasChapterHeading(chapter)) section.append(element('h1', '', chapter.title))
    const body = element('div')
    body.innerHTML = toMarkup(chapter.content)
    section.append(body)
    paper.append(section)
  }
  return paper
}

/** A body-only TXT uses the current selection, including unsaved edits. Read
 * an original only for a possible split inside a line of a complete draft. */
export async function txtBody(chapters: ChapterInput[], original?: () => Promise<Blob | undefined>) {
  const parts = chapters.map(chapter => chapterText(chapter.content))
  const body = parts.join('\n')
  // A split always starts a new chapter. The preceding block can be one
  // code unit short when a surrogate pair straddles the import limit.
  const possibleSplit = (part: string, index: number) =>
    index < parts.length - 1 && part.length - (part.lastIndexOf('\n') + 1) >= chapterCharacters - 1
  if (!original || !parts.some(possibleSplit)) return body
  const blob = await original()
  if (!blob || blob.size > maxTextPreviewSize) return body
  const bytes = new Uint8Array(await blob.arrayBuffer())
  // The import encoding may have been selected manually. Accept a reading
  // only if it reproduces all current text and every conversion boundary.
  for (const encoding of Object.keys(textEncodings) as TextEncoding[]) {
    let text: string
    try { text = decodeText(bytes, encoding).text } catch { continue }
    if (text === body) return body
    const joined = restoreTxtLines(body, text)
    if (joined !== body) return joined
  }
  return body
}

async function textExport(format: TextFormat, chapters: ChapterInput[], information?: ExportWorkInfo, bodyOnly?: string) {
  if (format === 'txt') {
    const body = bodyOnly ?? chapters.map((chapter) => {
      // One stored block becomes one line. Blank blocks alone add blank lines.
      const text = chapterText(chapter.content)
      const first = text.trimStart().split('\n', 1)[0].replace(/\s+/g, ' ').trim()
      return first === chapter.title || hasChapterHeading(chapter) ? text : chapter.title + '\n' + text
    }).join('\n')
    const introduction = workInfoText(information)
    return introduction ? introduction + '\n\n' + body : body
  }
  const [{ default: Turndown }, { gfm }] = await Promise.all([import('turndown'), import('turndown-plugin-gfm')])
  const convert = new Turndown({ headingStyle: 'atx', codeBlockStyle: 'fenced' })
  convert.use(gfm)
  convert.addRule('describeImages', { filter: 'img', replacement: (_, node) => {
    const alt = node.getAttribute('alt')
    return alt ? t('editor.imageAlt', [convert.escape(alt)]) : t('export.image144')
  } })
  return convert.turndown(article(chapters, undefined, information)) + '\n'
}

export async function renderExportPreview(format: OutputFormat, preset: ExportPreset, chapter: ChapterInput, information?: ExportWorkInfo, bodyOnly = false) {
  const sample = { ...chapter, content: { ...chapter.content, content: chapter.content.content?.slice(0, 8) } }
  if (isTextFormat(format)) {
    const plain = format === 'txt' && (bodyOnly || hasChapterHeading(chapter)) ? chapterText(sample.content) : undefined
    return element('pre', 'export-plain', await textExport(format, [sample], information, plain))
  }
  return article([sample], preset, information)
}

let finishPrint: (() => void) | undefined

async function printEdition(title: string, chapters: ChapterInput[], preset: ExportPreset, information?: ExportWorkInfo, language?: string) {
  finishPrint?.()
  const printable = element('main', 'print-edition')
  if (language) printable.lang = language
  printable.append(article(chapters, preset, information))
  const pageStyle = element('style', '', printPageStyle(preset))
  pageStyle.media = 'print'
  document.head.append(pageStyle)
  document.body.append(printable)
  const previousTitle = document.title
  const root = document.documentElement
  const cleanup = () => {
    if (finishPrint !== cleanup) return
    printable.remove()
    pageStyle.remove()
    root.classList.remove('printing-edition')
    if (document.title === title) document.title = previousTitle
    window.removeEventListener('afterprint', cleanup)
    finishPrint = undefined
  }
  finishPrint = cleanup
  try {
    await Promise.all(Array.from(printable.querySelectorAll('img'), (img) => img.decode().catch(() => {})))
    if (finishPrint !== cleanup) return
    document.title = title
    root.classList.add('printing-edition')
    if (window.newWorldDesktop) {
      if (!window.newWorldDesktop.savePdf) throw new Error(t('export.pdfUnavailable'))
      await window.newWorldDesktop.savePdf(title, preset.marginMm)
      cleanup()
    } else {
      window.addEventListener('afterprint', cleanup, { once: true })
      window.print()
    }
  } catch (error) {
    cleanup()
    throw error
  }
}

export function exportFilename(title: string) {
  return title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 130).trim() || t('export.newWorldManuscript')
}

export async function exportLanguage({ embedded, chapters }: ExportCopy, format: OutputFormat) {
  if (embedded.language || isTextFormat(format)) return embedded.language
  return (await import('./epub-export')).resolveDocumentLanguage(embedded.title, chapters, undefined, locale)
}

export async function exportEdition(
  format: OutputFormat,
  copy: ExportCopy,
  preset: ExportPreset = exportStyles.standard,
) {
  const { anonymous, title, chapters, embedded, information } = copy
  const filename = exportFilename(title)
  const language = await exportLanguage(copy, format)
  if (format === 'pdf') {
    if (anonymous) throw new Error(t('export.anonymousPdf'))
    await printEdition(filename, chapters, preset, information, language)
    return
  }
  let output: Blob
  if (format === 'docx') {
    const { wordExport } = await import('./docx-export')
    output = await wordExport(title, chapters, preset, information, language, anonymous)
  } else if (format === 'epub') {
    const { epubExport } = await import('./epub-export')
    output = await epubExport({
      ...embedded,
      language,
      chapters,
      information,
      labels: {
        toc: t('export.epubToc'),
        cover: t('export.epubCover'),
        author: t('work.author'),
        synopsis: t('work.synopsis'),
        imageFallback: t('export.image144'),
      },
    })
  } else if (isTextFormat(format)) {
    const type = format === 'txt' ? 'text/plain;charset=utf-8' : 'text/markdown;charset=utf-8'
    output = new Blob([await textExport(format, chapters, information, copy.txtBody)], { type })
  } else {
    const titleNode = element('title', '', title)
    const style = paperCSS + '\n' + printPageStyle(preset)
    const html = article(chapters, preset, information).outerHTML
    output = new Blob([
      `<!doctype html>\n<html lang="${language}" class="export-document"><head><meta charset="utf-8">`,
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      titleNode.outerHTML, '<style>', style, '</style></head><body>', html, '</body></html>',
    ], { type: 'text/html;charset=utf-8' })
  }
  if (anonymous && (format === 'docx' || format === 'epub')) {
    const verified = await verifyAnonymousArchive(format, output, language).catch(() => false)
    if (!verified) throw new Error(t('export.anonymousFailed'))
  }
  downloadFile(output, filename + '.' + format)
}
