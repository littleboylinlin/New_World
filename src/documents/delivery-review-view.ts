import { t } from '../i18n'
import { storageError } from '../library'
import { button, element, nextPaint } from '../ui'
import { readSpellingExceptions } from '../work-metadata'
import type { WorkMetadata } from '../work-metadata'
import type { JSONContent } from '@tiptap/core'
import { chapterText, openingHeading } from './model'
import { reviewManuscript, variants } from './delivery-review'
import type { ExportCopy } from './work-export'
import { exportFilename, exportLanguage, usesExportStyle } from './export'
import type { OutputFormat } from './export'
import type { ExportPreset } from './export-style'
import './delivery-review.css'

type Findings = ReturnType<typeof reviewManuscript>

function outputFields(copy: ExportCopy, format: OutputFormat) {
  const section = element('section', 'delivery-fields')
  section.append(element('h3', '', t('delivery.fields')))
  const list = element('dl')
  const row = (label: string, visible?: string, hidden?: string) => {
    const destination = [visible && t('delivery.visible'), hidden && t('delivery.embedded')].filter(Boolean).join(' · ')
    const term = element('dt', '', label)
    if (destination) term.append(element('small', '', destination))
    const value = element('dd', '', visible || hidden || t('export.notIncluded'))
    if (visible || hidden) value.tabIndex = 0
    list.append(term, value)
  }
  const info = copy.information
  const epub = format === 'epub' ? copy.embedded : undefined
  row(t('work.author'), info?.author, format === 'docx' ? info?.author : epub?.author)
  row(t('work.synopsis'), info?.synopsis, epub?.description)
  // The editor uses the picked filename as an illustration's default alt
  // text. Review the projected chapters, never the unredacted originals.
  const descriptions = new Set<string>()
  function inspect(node: JSONContent) {
    if (node.type === 'image') descriptions.add(node.attrs?.alt || t('docxExport.illustration'))
    else node.content?.forEach(inspect)
  }
  for (const chapter of copy.chapters) inspect(chapter.content)
  const plain = format === 'txt' || format === 'md'
  if (descriptions.size) {
    const text = [...descriptions].join('\n')
    row(t('delivery.images'), plain ? text : undefined, plain ? undefined : text)
  }
  if (epub?.cover) row(t('export.epubCover'), undefined, t('export.included'))
  section.append(list)
  if (!plain && (descriptions.size || epub?.cover)) section.append(element('p', 'delivery-caution', t('delivery.imagePrivacy')))
  return section
}

function chapterSummary(report: Findings) {
  const section = element('section')
  section.append(element('h3', '', t('delivery.contents')))
  const list = element('ol', 'delivery-chapters')
  list.tabIndex = 0
  list.setAttribute('aria-label', t('delivery.contents'))
  for (const item of report.chapters) {
    const row = element('li')
    row.append(element('strong', '', item.title))
    const hint = (message: string) => row.append(element('p', '', message))
    if (item.duplicate) hint(t('delivery.duplicate', [item.duplicate]))
    if (item.heading) hint(t('delivery.heading', [item.heading]))
    if (item.empty) hint(t('delivery.empty'))
    if (item.blanks) hint(t('delivery.blanks', [item.blanks.line, item.blanks.length, item.blanks.groups]))
    if (item.unmatched) hint(t('delivery.unmatched', [item.unmatched]))
    if (item.name !== undefined) hint(item.name === 0 ? t('delivery.nameInTitle') : t('delivery.nameInBody', [item.name]))
    list.append(row)
  }
  section.append(list)
  if (report.mixedQuotes) section.append(element('p', 'delivery-mixed', t('delivery.mixedQuotes')))
  return section
}

function spellings(report: Findings, exceptions?: string[]) {
  const section = element('section')
  section.append(element('h3', '', t('delivery.spellings')))
  const list = element('ul', 'delivery-variants')
  for (const pair of report.variants) {
    const row = element('li')
    for (const { word, chapter, line } of pair) {
      const location = element('span')
      location.append(element('strong', '', word), element('small', '', t('delivery.location', [chapter, line])))
      row.append(location)
    }
    list.append(row)
  }
  if (list.childElementCount) { list.tabIndex = 0; section.append(list) }
  else section.append(element('p', '', t('delivery.noPairs')))
  if (exceptions?.length) {
    const words = element('p', 'delivery-exceptions', t('delivery.exceptions', [exceptions.join(' · ')]))
    words.tabIndex = 0
    section.append(words)
  } else if (!exceptions) section.append(element('p', '', t('work.spellingPreserved')))
  const details = element('details')
  details.append(element('summary', '', t('delivery.coverage')), element('p', '', t('delivery.limit')),
    element('p', '', variants.map(pair => pair.join(' / ')).join(' · ')))
  section.append(details)
  return section
}

interface CheckOptions {
  format: OutputFormat
  preset: ExportPreset
  opener: HTMLButtonElement
  read: () => Promise<{ copy: ExportCopy; metadata?: WorkMetadata; displayed: () => void }>
}

export function showDeliveryReview({ format, preset, opener, read }: CheckOptions) {
  const dialog = element('dialog', 'manage-dialog delivery-review')
  const form = element('div', 'manage-form')
  const heading = element('h2', '', t('delivery.title'))
  heading.id = 'review-' + crypto.randomUUID()
  dialog.setAttribute('aria-labelledby', heading.id)
  const content = element('div')
  const state = element('p', 'dialog-help', t('delivery.loading'))
  state.setAttribute('role', 'status')
  const error = element('p', 'field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const back = button(t('delivery.back'), 'button button-primary')
  const controls = element('div', 'dialog-controls')
  controls.append(back)
  form.append(heading, state, content, error, controls)
  dialog.append(form)
  document.body.append(dialog)
  const close = () => dialog.close()
  back.onclick = close
  window.addEventListener('hashchange', close, { once: true })
  dialog.onclose = () => {
    window.removeEventListener('hashchange', close)
    dialog.remove()
    if (opener.isConnected) opener.focus({ preventScroll: true })
  }
  dialog.showModal()
  async function load() {
    const { copy, metadata, displayed } = await read()
    if (!dialog.open) return
    const language = await exportLanguage(copy, format)
    await nextPaint()
    if (!dialog.open) return
    const exceptions = readSpellingExceptions(metadata)
    const chapters = copy.chapters.map(chapter => ({
      title: chapter.title, text: chapterText(chapter.content), heading: openingHeading(chapter)?.text,
    }))
    const report = reviewManuscript(chapters, exceptions, metadata?.author)
    state.textContent = [exportFilename(copy.title) + '.' + format, t('delivery.count', [chapters.length]),
      language, usesExportStyle(format) && preset.label].filter(Boolean).join(' · ')
    const panels = element('div', 'delivery-panels')
    const side = element('div')
    side.append(outputFields(copy, format), spellings(report, exceptions))
    panels.append(chapterSummary(report), side)
    content.append(element('p', 'delivery-scope', t('delivery.scope')))
    if (copy.txtBody !== undefined) content.append(element('p', 'delivery-caution', t('export.txtBody')))
    if (copy.anonymous) content.append(element('p', 'delivery-caution', t('delivery.anonymous')))
    if (format === 'pdf') content.append(element('p', 'delivery-caution', t('export.anonymousPdf')))
    content.append(panels)
    displayed()
  }
  void load().catch(cause => {
    if (!dialog.open) return
    state.textContent = ''
    error.hidden = false
    error.textContent = storageError(cause)
  })
}
