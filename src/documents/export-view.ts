import { sourceHash } from '../annotations/model'
import { t } from '../i18n'
import { formDialog } from '../dialogs'
import { button, element } from '../ui'
import { showDeliveryReview } from './delivery-review-view'
import { exportStyles } from './export-style'
import type { ExportStyle } from './export-style'
import { exportEdition, outputFormats, renderExportPreview, txtBody, usesExportStyle } from './export'
import type { OutputFormat } from './export'
import type { ChapterInfo, ChapterInput } from './model'
import { prepareExport } from './work-export'
import { reviewTitle } from './anonymous-copy'
import type { ExportCopy, ExportOptions, WorkExportSource, WorkExportSelection } from './work-export'

function checkbox(parent: HTMLElement, label: string, checked = false) {
  const row = element('label', 'export-chapter')
  const box = element('input')
  box.type = 'checkbox'
  box.checked = checked
  row.append(box, element('span', '', label))
  parent.append(row)
  return box
}

function showEpubMetadata(section: HTMLElement, { embedded: fields, anonymous }: ExportCopy) {
  const list = element('dl')
  const row = (label: string, value: string) => list.append(element('dt', '', label), element('dd', '', value))
  row(t('shelf.workTitle'), fields.title)
  row(t('work.author'), fields.author || t('export.notIncluded'))
  row(t('work.synopsis'), fields.description || t('export.notIncluded'))
  row(t('settings.language'), fields.language || t('export.detectLanguage'))
  row(t('export.epubCover'), fields.cover ? t('export.included') : t('export.notIncluded'))
  list.tabIndex = 0
  section.replaceChildren(element('strong', '', t('export.epubMetadata')))
  if (!anonymous) section.append(element('p', '', t('export.epubDisclosure')))
  section.append(list)
}

export function showExportDialog(
  root: HTMLElement, title: string, chapters: ChapterInfo[],
  readSelection: (ids: Set<string>) => Promise<ChapterInput[]>,
  work: WorkExportSource,
  initialSelectedIds?: ReadonlySet<string>,
  originalTxt?: () => Promise<Blob | undefined>,
) {
  const formats = element('div', 'export-formats')
  formats.setAttribute('role', 'radiogroup')
  formats.setAttribute('aria-label', t('export.exportFormat'))
  for (const [value, label] of Object.entries(outputFormats)) {
    if (value === 'pdf' && window.newWorldDesktop && !window.newWorldDesktop.savePdf) continue
    const item = element('label', 'export-format')
    const radio = element('input')
    radio.type = 'radio'
    radio.name = 'format'
    radio.value = value
    radio.checked = value === 'txt'
    item.append(radio, element('span', '', label))
    formats.append(item)
  }
  const selectedFormat = () => formats.querySelector<HTMLInputElement>('input:checked')!.value as OutputFormat

  const styleLabel = element('label', 'field-label export-style', t('export.exportStyle'))
  const style = element('select', 'title-input')
  style.setAttribute('aria-label', t('export.exportStyle'))
  for (const [value, preset] of Object.entries(exportStyles)) {
    const option = element('option', '', preset.label)
    option.value = value
    style.append(option)
  }
  const docxStyle = style.querySelector<HTMLOptionElement>('option[value="doubleSpaced"]')!
  styleLabel.append(style)
  const styleHint = element('p', 'export-style-hint', t('export.fontsAndColorsAreControlledByTheReader'))
  const selectedStyle = () => exportStyles[style.value as ExportStyle]

  const chapterBox = element('div', 'export-chapters')
  chapterBox.setAttribute('role', 'group')
  chapterBox.setAttribute('aria-label', t('export.chooseChapters'))
  const allRow = element('label', 'export-chapter export-chapter-all')
  const allInput = element('input')
  allInput.type = 'checkbox'
  allInput.checked = true
  allRow.append(allInput, element('span', '', t('common.selectAll')))
  chapterBox.append(allRow)
  const boxes = chapters.map((info) => {
    const row = element('label', 'export-chapter')
    const box = element('input')
    box.type = 'checkbox'
    box.name = 'chapter'
    box.value = info.id
    box.checked = initialSelectedIds ? initialSelectedIds.has(info.id) : true
    row.append(box, element('span', '', info.title))
    chapterBox.append(row)
    return box
  })
  allInput.checked = boxes.every((box) => box.checked)
  allInput.indeterminate = !allInput.checked && boxes.some((box) => box.checked)

  const preview = element('section', 'export-preview')
  preview.setAttribute('aria-label', t('export.exportPreview'))
  const page = element('div', 'export-preview-page')
  page.tabIndex = 0
  const metadata = element('section', 'export-metadata')
  metadata.setAttribute('aria-label', t('export.epubMetadata'))
  metadata.hidden = true
  const disclosure = element('div')
  disclosure.setAttribute('aria-live', 'polite')
  const embedOptions = element('div', 'export-embedded-options')
  const epubAuthor = checkbox(embedOptions, t('export.embedAuthor'), true)
  const epubSynopsis = checkbox(embedOptions, t('export.embedSynopsis'), true)
  metadata.append(disclosure, embedOptions)
  const header = element('div', 'export-preview-head')
  const check = button(t('delivery.title'), 'button button-small button-quiet')
  header.append(element('h3', '', t('export.exportPreview')), check)
  preview.append(header, metadata, page)
  const options = element('div')
  const txtOptions = element('div', 'export-privacy')
  const bodyOnly = checkbox(txtOptions, t('export.txtBody'))
  const txtHint = element('p', '', t('export.txtBodyHint'))
  txtHint.id = 'txt-' + crypto.randomUUID()
  bodyOnly.setAttribute('aria-describedby', txtHint.id)
  txtOptions.append(txtHint)
  const privacy = element('div', 'export-privacy')
  const anonymous = checkbox(privacy, t('export.anonymous'))
  const pdf = formats.querySelector<HTMLInputElement>('input[value="pdf"]')
  const scope = element('p')
  scope.setAttribute('role', 'status')
  scope.id = 'copy-' + crypto.randomUUID()
  anonymous.setAttribute('aria-describedby', scope.id)
  privacy.append(scope)
  const information = element('fieldset', 'export-work-options')
  information.append(element('legend', '', t('work.exportInfo')))
  const infoBoxes = new Map<keyof WorkExportSelection, HTMLInputElement>()
  for (const key of ['title', 'author', 'synopsis'] as const) {
    const input = checkbox(information, t('work.include.' + key))
    input.name = 'include-' + key
    infoBoxes.set(key, input)
  }
  // The title, metadata, and cover are the same snapshot for preview,
  // review, and download. A peer edit must never add an undisclosed field.
  function readOptions(): ExportOptions {
    return {
      title: infoBoxes.get('title')!.checked, author: infoBoxes.get('author')!.checked,
      synopsis: infoBoxes.get('synopsis')!.checked,
      anonymous: anonymous.checked, epubAuthor: epubAuthor.checked, epubSynopsis: epubSynopsis.checked,
    }
  }
  options.append(formats, styleLabel, styleHint, txtOptions, privacy, information, chapterBox)
  const layout = element('div', 'export-layout')
  layout.append(options, preview)

  let sample: { id: string; chapter: Promise<ChapterInput> } | undefined
  let request = 0
  async function refreshPreview() {
    const token = ++request
    const format = selectedFormat()
    docxStyle.hidden = docxStyle.disabled = format !== 'docx'
    if (docxStyle.disabled && style.value === docxStyle.value) style.value = 'standard'
    const preset = selectedStyle()
    style.disabled = !usesExportStyle(format)
    styleHint.hidden = !style.disabled
    const settings = readOptions()
    txtOptions.hidden = format !== 'txt'
    txtHint.hidden = !bodyOnly.checked
    anonymous.disabled = format === 'pdf'
    if (pdf) {
      pdf.disabled = settings.anonymous
      pdf.title = pdf.disabled ? t('export.anonymousPdf') : ''
    }
    privacy.classList.toggle('enabled', settings.anonymous)
    scope.textContent = settings.anonymous ? t('export.anonymousScope', [reviewTitle + '.' + format])
      : anonymous.disabled ? t('export.anonymousPdf') : ''
    information.hidden = settings.anonymous
    embedOptions.hidden = information.hidden
    metadata.hidden = format !== 'epub'
    disclosure.replaceChildren()
    if (settings.anonymous) page.replaceChildren()
    const first = chapters.find((_, index) => boxes[index].checked)
    check.disabled = !first
    if (!first) {
      page.removeAttribute('aria-busy')
      page.replaceChildren(element('p', 'export-preview-message', t('export.chooseAChapterToPreview')))
      return
    }
    if (sample?.id !== first.id) sample = { id: first.id, chapter: readSelection(new Set([first.id])).then(([chapter]) => chapter) }
    const current = sample
    page.setAttribute('aria-busy', 'true')
    try {
      const chapter = await current.chapter
      if (token !== request || !page.isConnected) return
      const copy = prepareExport(title, [chapter], settings, work)
      if (format === 'epub') showEpubMetadata(disclosure, copy)
      const content = await renderExportPreview(format, preset, copy.chapters[0], copy.information, format === 'txt' && bodyOnly.checked)
      if (token !== request || !page.isConnected) return
      page.replaceChildren(content)
      page.scrollTop = 0
    } catch {
      if (sample === current) sample = undefined
      if (token === request && page.isConnected) {
        page.replaceChildren(element('p', 'export-preview-message', t('export.theChapterPreviewCouldNotBeLoaded')))
      }
    } finally {
      if (token === request) page.removeAttribute('aria-busy')
    }
  }

  for (const field of [formats, style, bodyOnly, information, embedOptions, anonymous]) {
    field.addEventListener('change', () => { void refreshPreview() })
  }
  chapterBox.addEventListener('change', (event) => {
    if (event.target === allInput) {
      for (const box of boxes) box.checked = allInput.checked
    } else {
      allInput.checked = boxes.every((box) => box.checked)
      allInput.indeterminate = !allInput.checked && boxes.some((box) => box.checked)
    }
    void refreshPreview()
  })
  // Bind a completed check to the exact source, including invisible
  // formatting. Retain only per-chapter digests, never a second manuscript.
  let reviewed: Map<string, string> | undefined
  async function selectedCopy(forReview = false) {
    const ids = new Set(boxes.filter(box => box.checked).map(box => box.value))
    if (!ids.size) throw new Error(t('export.selectAtLeastOneChapter'))
    const settings = readOptions()
    const useBodyOnly = selectedFormat() === 'txt' && bodyOnly.checked
    const selection = await readSelection(ids)
    if (selection.length !== ids.size) throw new Error(t('export.aSelectedChapterHasBeenRemovedChooseChapters'))
    const first = ids.values().next().value!
    const hashes = new Map<string, string>()
    if (forReview || reviewed) {
      let index = 0
      for (const id of ids) {
        const hash = await sourceHash(JSON.stringify(selection[index++]))
        if (!forReview && reviewed?.get(id) !== hash) throw new Error(t('export.reviewChanged'))
        hashes.set(id, hash)
      }
    }
    const updatePreview = () => {
      sample = { id: first, chapter: Promise.resolve(selection[0]) }
      void refreshPreview()
    }
    if (!forReview && (sample?.id !== first || JSON.stringify(await sample.chapter.catch(() => undefined)) !== JSON.stringify(selection[0]))) {
      updatePreview()
      throw new Error(t('export.previewChanged'))
    }
    const copy = prepareExport(title, selection, settings, work)
    if (useBodyOnly) copy.txtBody = await txtBody(copy.chapters, ids.size === chapters.length ? originalTxt : undefined)
    return {
      copy, metadata: work.metadata,
      displayed() {
        reviewed = hashes
        updatePreview()
      },
    }
  }
  check.onclick = () => showDeliveryReview({ opener: check, format: selectedFormat(), preset: selectedStyle(), read: () => selectedCopy(true) })
  formDialog(root, { title: t('export.exportManuscript'), action: t('export.startExport'), fields: [layout] }, async () => {
    const format = selectedFormat()
    const preset = selectedStyle()
    layout.inert = true
    try {
      const { copy } = await selectedCopy()
      await exportEdition(format, copy, preset)
    } finally {
      layout.inert = false
    }
  })
  void refreshPreview()
}
