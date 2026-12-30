import { validateWorkMetadata } from '../work-metadata'
import { workLanguage } from '../work-language'
import type { WorkMetadata } from '../work-metadata'
import { element } from '../ui'
import { t } from '../i18n'
import { anonymousChapter, anonymousLanguage, reviewTitle } from './anonymous-copy'
import type { ChapterInput } from './model'

export interface WorkExportSource { title: string; metadata?: WorkMetadata; cover?: Blob }
export interface WorkExportSelection { title: boolean; author: boolean; synopsis: boolean }
export interface ExportWorkInfo { title?: string; subtitle?: string; author?: string; synopsis?: string }

export interface ExportOptions extends WorkExportSelection {
  anonymous: boolean
  epubAuthor: boolean
  epubSynopsis: boolean
}

export interface ExportCopy {
  anonymous: boolean
  title: string
  information?: ExportWorkInfo
  txtBody?: string
  embedded: { title: string; language?: string; author?: string; description?: string; cover?: Blob }
  chapters: ChapterInput[]
}

/** Both preview and output use this projection. Visible title page choices are
 * independent of EPUB fields. No source work or private fields reach the
 * anonymous writer, even if the title page was previously selected. */
export function prepareExport(title: string, chapters: ChapterInput[], options: ExportOptions, work?: WorkExportSource): ExportCopy {
  if (work?.metadata !== undefined) validateWorkMetadata(work.metadata)
  const language = workLanguage(work?.metadata)
  if (options.anonymous) {
    const omitted = t('export.imageOmitted')
    return {
      anonymous: true, title: reviewTitle, embedded: { title: reviewTitle, language: anonymousLanguage(language) },
      chapters: chapters.map(chapter => anonymousChapter(chapter, omitted)),
    }
  }
  return {
    anonymous: false, title, chapters,
    information: work ? selectedWorkInfo(work, options) : undefined,
    embedded: {
      title: work?.title || title, language,
      author: options.epubAuthor ? work?.metadata?.author?.trim() || undefined : undefined,
      description: options.epubSynopsis ? work?.metadata?.synopsis?.trim() || undefined : undefined,
      cover: work?.cover instanceof Blob && work.cover.size ? work.cover : undefined,
    },
  }
}

function selectedWorkInfo(work: WorkExportSource, selection: WorkExportSelection): ExportWorkInfo | undefined {
  const result: ExportWorkInfo = {
    ...(selection.title ? { title: work.title, ...(work.metadata?.subtitle ? { subtitle: work.metadata.subtitle } : {}) } : {}),
    ...(selection.author && work.metadata?.author ? { author: work.metadata.author } : {}),
    ...(selection.synopsis && work.metadata?.synopsis ? { synopsis: work.metadata.synopsis } : {}),
  }
  return Object.keys(result).length ? result : undefined
}
export function workInfoText(info?: ExportWorkInfo) {
  if (!info) return ''
  return [info.title, info.subtitle, info.author ? t('work.author') + ': ' + info.author : undefined,
    info.synopsis ? t('work.synopsis') + '\n\n' + info.synopsis : undefined].filter((part) => part !== undefined).join('\n\n')
}
export function workInfoSection(info?: ExportWorkInfo) {
  if (!info || !Object.values(info).some(Boolean)) return undefined
  const section = element('section', 'export-work-info')
  if (info.title) section.append(element('h1', 'export-work-title', info.title))
  if (info.subtitle) section.append(element('p', 'export-work-subtitle', info.subtitle))
  if (info.author) section.append(element('p', 'export-work-author', t('work.author') + ': ' + info.author))
  if (info.synopsis) {
    const text = element('p', 'export-work-synopsis')
    info.synopsis.split(/\r\n|\r|\n/).forEach((line, index) => { if (index) text.append(element('br')); text.append(document.createTextNode(line)) })
    section.append(element('h2', '', t('work.synopsis')), text)
  }
  return section
}
