import { locale, t } from '../i18n'
import { downloadFile, element } from '../ui'
import { applyExportStyle, exportStyles, printPageStyle } from './export-style'
import type { ExportPreset } from './export-style'
import { chapterText, hasChapterHeading } from './model'
import type { ChapterInput } from './model'
import { toMarkup } from './schema'
import paperCSS from './export-paper.css?raw'
import './export-paper.css'
import { workInfoSection, workInfoText } from './work-export'
import type { ExportWorkInfo, WorkExportSource } from './work-export'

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

async function textExport(format: TextFormat, chapters: ChapterInput[], information?: ExportWorkInfo) {
  if (format === 'txt') {
    const body = chapters.map((chapter) => {
      const heading = hasChapterHeading(chapter) ? '' : chapter.title + '\n\n'
      return heading + chapterText(chapter.content, '\n\n')
    }).join('\n\n')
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

export async function renderExportPreview(format: OutputFormat, preset: ExportPreset, chapter: ChapterInput, information?: ExportWorkInfo) {
  const sample = { ...chapter, content: { ...chapter.content, content: chapter.content.content?.slice(0, 8) } }
  if (isTextFormat(format)) return element('pre', 'export-plain', await textExport(format, [sample], information))
  return article([sample], preset, information)
}

let finishPrint: (() => void) | undefined

async function printEdition(title: string, chapters: ChapterInput[], preset: ExportPreset, information?: ExportWorkInfo) {
  finishPrint?.()
  const printable = element('main', 'print-edition')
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

export async function exportEdition(
  format: OutputFormat,
  title: string,
  chapters: ChapterInput[],
  preset: ExportPreset = exportStyles.standard,
  information?: ExportWorkInfo,
  work?: WorkExportSource,
) {
  const filename = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 130).trim() || t('export.newWorldManuscript')
  if (format === 'pdf') {
    await printEdition(filename, chapters, preset, information)
    return
  }
  let output: Blob
  if (format === 'docx') {
    const { wordExport } = await import('./docx-export')
    output = await wordExport(title, chapters, preset, information)
  } else if (format === 'epub') {
    const { epubExport } = await import('./epub-export')
    const explicitLanguage = typeof work?.metadata?.language === 'string' ? work.metadata.language : undefined
    output = await epubExport({
      title: work?.title || title,
      author: information?.author ?? work?.metadata?.author,
      description: information?.synopsis ?? work?.metadata?.synopsis,
      language: explicitLanguage,
      fallbackLanguage: locale,
      chapters,
      cover: work?.cover instanceof Blob && work.cover.size ? work.cover : undefined,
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
    output = new Blob([await textExport(format, chapters, information)], { type })
  } else {
    const titleNode = element('title', '', title)
    const style = paperCSS + '\n' + printPageStyle(preset)
    const html = article(chapters, preset, information).outerHTML
    output = new Blob([
      `<!doctype html>\n<html lang="${locale}" class="export-document"><head><meta charset="utf-8">`,
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      titleNode.outerHTML, '<style>', style, '</style></head><body>', html, '</body></html>',
    ], { type: 'text/html;charset=utf-8' })
  }
  downloadFile(output, filename + '.' + format)
}
