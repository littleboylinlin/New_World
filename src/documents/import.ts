import { t } from '../i18n'
import type { JSONContent } from '@tiptap/core'
import { decodeText } from '../formats'
import type { Format, TextEncoding } from '../formats'
import { maxTextPreviewSize } from '../text-preview'
import { cleanMarkup, imageBudget, inertMarkup, rasterData } from './markup'
import { maxChapters, maxEditionImageBytes, maxImageBytes } from './model'
import type { ChapterInput, DocumentContent } from './model'
import { checkDocument, fromMarkup } from './schema'
import { chapterCharacters, maxTextLines, sceneBreak, sourceLines, splitLongLine, textPrefix, textSpacing } from './text-layout'
import type { TextLayout } from './text-layout'
import { headingRule } from './chapter-lines'
import type { HeadingRule } from './chapter-lines'

type ConvertedChapter = ChapterInput & { previewSection?: number }

export interface Conversion {
  chapters: ConvertedChapter[]
  notes: string[]
}

const chapterBlocks = 1200

function paragraph(text: string): JSONContent {
  return { type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }
}

function nodeText(node: JSONContent): string {
  if (node.type === 'hardBreak') return '\n'
  return node.text ?? node.content?.map(nodeText).join('') ?? ''
}

function meaningful(node: JSONContent): boolean {
  return node.type === 'image' || Boolean(node.text?.trim()) || Boolean(node.content?.some(meaningful))
}

function titleOf(text: string, fallback: string) {
  return textPrefix(text.replace(/\s+/g, ' ').trim(), 120).trimEnd() || fallback
}

function chunked(blocks: JSONContent[], name: string): ChapterInput[] {
  const chapters: ChapterInput[] = []
  let current: JSONContent[] = []
  let characters = 0
  function flush() {
    if (!current.length) return
    const title = chapters.length ? t('import.continued', [name, chapters.length]) : name
    chapters.push({ title, content: { type: 'doc', content: current } })
    current = []
    characters = 0
  }
  for (const block of blocks) {
    const length = nodeText(block).length
    const justHeading = current.length === 1 && current[0].type === 'heading'
    if (current.length >= chapterBlocks || (current.length && !justHeading && characters + length > chapterCharacters)) flush()
    current.push(block)
    characters += length
  }
  flush()
  return chapters
}

function checkedLines(text: string) {
  const lines = sourceLines(text)
  if (lines.length > maxTextLines) throw new Error(t('import.theTextHasTooManyLinesToConvert'))
  return lines
}

function textChapters(lines: string[], name: string, starts?: ReadonlySet<number>, layout: TextLayout = 'lines'): ChapterInput[] {
  const result: ChapterInput[] = []
  let title = name
  let blocks: JSONContent[] = []
  const separators = layout === 'paragraphs' ? textSpacing(lines).separators : undefined
  let wrapped: { content: JSONContent[]; length: number } | undefined
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    if (starts?.has(index)) {
      if (blocks.some(meaningful)) {
        result.push(...chunked(blocks, title))
        blocks = []
      }
      title = titleOf(trimmed, name)
      blocks.push({ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: line }] })
      wrapped = undefined
      continue
    }
    if (separators && trimmed && !sceneBreak(trimmed) && line.length <= chapterCharacters) {
      if (wrapped && wrapped.length + line.length < chapterCharacters && wrapped.content.length < chapterBlocks) {
        wrapped.content.push({ type: 'hardBreak' }, { type: 'text', text: line })
        wrapped.length += line.length + 1
      } else {
        wrapped = { content: [{ type: 'text', text: line }], length: line.length }
        blocks.push({ type: 'paragraph', content: wrapped.content })
      }
      continue
    }
    wrapped = undefined
    if (separators?.has(index)) continue
    if (line.length <= chapterCharacters) blocks.push(paragraph(line))
    else for (const part of splitLongLine(line)) blocks.push(paragraph(part))
  }
  result.push(...chunked(blocks, title))
  return result
}

function mainHeadingLevel(blocks: JSONContent[], lines?: string[]) {
  // In Markdown an empty '#' is a heading block, but cannot provide a title
  // or be selected in the outline. Do not let it hide real level-two titles.
  return blocks.some((block, index) => block.type === 'heading' && block.attrs?.level === 1 && (!lines || lines[index].trim())) ? 1 : 2
}

function structuredChapters(content: DocumentContent, name = t('import.text'), starts?: ReadonlySet<number>) {
  const blocks = content.content ?? []
  const result: ChapterInput[] = []
  const level = mainHeadingLevel(blocks)
  let chapter: JSONContent[] = []
  let title = name
  for (const [index, block] of blocks.entries()) {
    const start = starts ? starts.has(index) : block.type === 'heading' && block.attrs?.level === level
    if (start) {
      // Keep a leading scene break or whitespace with the first chapter.
      if (chapter.some(meaningful)) {
        result.push(...chunked(chapter, title))
        chapter = []
      }
      title = titleOf(nodeText(block), name)
    }
    chapter.push(start && block.type === 'paragraph' ? { ...block, type: 'heading', attrs: { level: 1 } } : block)
  }
  result.push(...chunked(chapter, title))
  return result
}

function htmlDocument(markup: string, notes: string[]) {
  const budget = imageBudget()
  const doc = fromMarkup(cleanMarkup(inertMarkup(markup), budget))
  if (budget.omitted) notes.push(t('import.remoteExternalOrOversizedImageSWereNot', [budget.omitted]))
  return doc
}

async function decodedSource(blob: Blob, signal: AbortSignal, encoding?: TextEncoding) {
  signal.throwIfAborted()
  if (blob.size > maxTextPreviewSize) throw new Error(t('import.theTextExceedsThe16MibConversionLimit'))
  const bytes = new Uint8Array(await blob.arrayBuffer())
  signal.throwIfAborted()
  return decodeText(bytes, encoding)
}

export type ImportSource = Awaited<ReturnType<typeof prepareImportSource>>

/** Preview and one-click import share the same decoded source, splitting rules,
 * sanitization and validation. Markdown positions refer to top-level blocks. */
export async function prepareImportSource(format: 'txt' | 'md', blob: Blob, signal: AbortSignal, encoding?: TextEncoding) {
  const decoded = await decodedSource(blob, signal, encoding)
  const notes: string[] = []
  let doc: DocumentContent | undefined
  if (format === 'md') {
    const { default: MarkdownIt } = await import('markdown-it')
    signal.throwIfAborted()
    doc = htmlDocument(new MarkdownIt({ html: true }).render(decoded.text), notes)
  }
  const blocks = doc?.content
  const lines = doc ? (blocks ?? []).map(nodeText) : checkedLines(decoded.text)
  const level = mainHeadingLevel(blocks ?? [], lines)
  const automatic = new Map<number, HeadingRule | 'markdown'>()
  let longLines = 0
  for (const [index, line] of lines.entries()) {
    if (line.length > chapterCharacters) longLines++
    const block = blocks?.[index]
    if (block) {
      if (block.type === 'heading' && block.attrs?.level === level && line.trim()) automatic.set(index, 'markdown')
    } else {
      const rule = headingRule(line.trim())
      if (rule) automatic.set(index, rule)
    }
  }

  function selectable(index: number) {
    const block = blocks?.[index]
    if (block && block.type !== 'paragraph' && block.type !== 'heading') return false
    const title = lines[index]?.trim()
    return Boolean(title && (title.length <= 120 || block?.type === 'heading'))
  }

  function convert(starts: ReadonlySet<number> = new Set(automatic.keys()), layout?: TextLayout): Conversion {
    signal.throwIfAborted()
    if (starts.size > maxChapters) throw new Error(t('import.theConvertedDocumentExceedsChapters', [maxChapters]))
    const chapters = doc ? structuredChapters(doc, undefined, starts) : textChapters(lines, t('import.text'), starts, layout)
    return checkedConversion({ chapters, notes }, signal)
  }
  return { format, encoding: decoded.encoding, lines, automatic, longLines, selectable, convert,
    isHeading: (index: number) => blocks?.[index]?.type === 'heading' }
}

async function convertEpub(blob: Blob, signal: AbortSignal): Promise<Conversion> {
  const { openEpub } = await import('../archive-preview')
  const book = await openEpub(blob, signal)
  if (book.length > maxChapters) throw new Error(t('import.thisEpubExceedsTheConversionLimitOfSections', [maxChapters]))
  const chapters: ConvertedChapter[] = []
  const notes: string[] = []
  const budget = imageBudget()
  const cached = new Map<string, string | undefined>()
  let loaded = 0
  let characters = 0
  for (let index = 0; index < book.length; index++) {
    const { path, source } = await book.readSource(index)
    characters += source.length
    if (characters > 24 * 1024 * 1024) throw new Error(t('import.theEpubTextExceedsTheTotalConversionSize'))
    const template = inertMarkup(source)
    const firstHeading = (template.content.querySelector('h1,h2,h3,h4,h5,h6') ?? template.content.querySelector('title'))?.textContent ?? ''
    for (const img of template.content.querySelectorAll('img[src]')) {
      const href = img.getAttribute('src') ?? ''
      if (!href || href.startsWith('data:')) continue
      const key = `${path}\0${href}`
      if (!cached.has(key) && loaded < maxEditionImageBytes * 4 / 3) {
        const asset = await book.readAsset(path, href, maxImageBytes).catch(() => null)
        signal.throwIfAborted()
        const data = asset ? await rasterData(asset) : undefined
        loaded += data?.length ?? 0
        cached.set(key, data)
      }
      img.setAttribute('src', cached.get(key) ?? '')
    }
    const doc = fromMarkup(cleanMarkup(template, budget))
    const chapterTitle = titleOf(firstHeading, t('import.section', [index + 1]))
    chapters.push(...structuredChapters(doc, chapterTitle, new Set()).map((chapter) => ({ ...chapter, previewSection: index })))
  }
  if (budget.omitted) notes.push(t('import.externalProtectedOrOversizedImageSWereNot', [budget.omitted]))
  return { chapters, notes }
}

async function convertPdf(blob: Blob, signal: AbortSignal): Promise<Conversion> {
  const { openPdf } = await import('../pdf-preview')
  const controller = new AbortController()
  try {
    const pdf = await openPdf(blob, AbortSignal.any([controller.signal, signal]))
    if (pdf.length > maxChapters) throw new Error(t('import.thisPdfExceedsTheConversionLimitOfPages', [maxChapters]))
    const chapters: ConvertedChapter[] = []
    let skipped = 0
    let length = 0
    for (let index = 0; index < pdf.length; index++) {
      const text = await pdf.readText(index)
      length += text.length
      if (length > maxTextPreviewSize) throw new Error(t('import.theExtractedPdfTextExceedsTheConversionLimit'))
      if (text.trim()) chapters.push(...textChapters(checkedLines(text), t('import.page', [index + 1]))
        .map((chapter) => ({ ...chapter, previewSection: index })))
      else skipped++
    }
    if (!chapters.length) throw new Error(t('import.thisPdfHasNoExtractableTextScannedDocuments'))
    const notes: string[] = []
    if (skipped) notes.push(t('import.pageSHaveNoExtractableTextAndCan', [skipped]))
    return { chapters, notes }
  } finally {
    controller.abort()
  }
}

export async function convertFile(format: Format, blob: Blob, signal: AbortSignal, encoding?: TextEncoding, layout?: TextLayout) {
  let converted: Conversion
  switch (format) {
    case 'txt': case 'md':
      return (await prepareImportSource(format, blob, signal, encoding)).convert(undefined, layout)
    case 'html': {
      const notes: string[] = []
      const { text } = await decodedSource(blob, signal, encoding)
      converted = { chapters: structuredChapters(htmlDocument(text, notes)), notes }
      break
    }
    case 'rtf': {
      const { readRtf } = await import('./rtf')
      converted = { chapters: structuredChapters(await readRtf(blob)), notes: [t('import.convertsTextAndBasicInlineStylesReferTo')] }
      break
    }
    case 'docx': case 'odt': {
      const { docxMarkup, odtMarkup } = await import('./office-import')
      const { markup, notes } = await (format === 'docx' ? docxMarkup : odtMarkup)(blob, signal)
      converted = { chapters: structuredChapters(htmlDocument(markup, notes)), notes }
      break
    }
    case 'epub': converted = await convertEpub(blob, signal); break
    case 'pdf': converted = await convertPdf(blob, signal); break
    default: throw new Error(t('import.thisFormatCanOnlyBeStoredAsAn'))
  }
  return checkedConversion(converted, signal)
}

function checkedConversion(converted: Conversion, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!converted.chapters.some((chapter) => meaningful(chapter.content))) throw new Error(t('import.noConvertibleTextOrImagesWereFound'))
  if (converted.chapters.length > maxChapters) throw new Error(t('import.theConvertedDocumentExceedsChapters', [maxChapters]))
  for (const chapter of converted.chapters) checkDocument(chapter.content)
  return converted
}
