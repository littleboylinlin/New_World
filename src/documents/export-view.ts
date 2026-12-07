import { t } from '../i18n'
import { formDialog } from '../dialogs'
import { element } from '../ui'
import { exportStyles } from './export-style'
import type { ExportStyle } from './export-style'
import { exportEdition, outputFormats, renderExportPreview, usesExportStyle } from './export'
import type { OutputFormat } from './export'
import type { ChapterInfo, ChapterInput } from './model'
import { selectedWorkInfo } from './work-export'
import type { WorkExportSource, WorkExportSelection } from './work-export'

export function showExportDialog(
  root: HTMLElement, title: string, chapters: ChapterInfo[],
  readPreview: (chapter: ChapterInfo) => Promise<ChapterInput>,
  readSelection: (ids: Set<string>) => Promise<ChapterInput[]>,
  readWork?: () => Promise<WorkExportSource>,
  initialSelectedIds?: ReadonlySet<string>,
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
  for (const [value, preset] of Object.entries(exportStyles)) {
    const option = element('option', '', preset.label)
    option.value = value
    style.append(option)
  }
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
  preview.append(element('h3', '', t('export.exportPreview')), page)
  const options = element('div')
  const information = element('fieldset', 'export-work-options')
  information.append(element('legend', '', t('work.exportInfo')))
  const infoBoxes = new Map<keyof WorkExportSelection, HTMLInputElement>()
  for (const key of ['title', 'author', 'synopsis'] as const) {
    const label = element('label', 'export-chapter')
    const input = element('input'); input.type = 'checkbox'; input.name = 'include-' + key; input.checked = false
    label.append(input, element('span', '', t('work.include.' + key)))
    information.append(label); infoBoxes.set(key, input)
  }
  information.hidden = !readWork
  const readInformation = async (work?: WorkExportSource) => {
    if (!readWork || ![...infoBoxes.values()].some((box) => box.checked)) return undefined
    const selection = Object.fromEntries([...infoBoxes].map(([key, box]) => [key, box.checked])) as unknown as WorkExportSelection
    return selectedWorkInfo(work ?? await readWork(), selection)
  }
  options.append(formats, styleLabel, styleHint, information, chapterBox)
  const layout = element('div', 'export-layout')
  layout.append(options, preview)

  let sample: { id: string; chapter: Promise<ChapterInput> } | undefined
  let request = 0
  async function refreshPreview() {
    const token = ++request
    const format = selectedFormat()
    const preset = selectedStyle()
    style.disabled = !usesExportStyle(format)
    styleHint.hidden = !style.disabled
    const first = chapters.find((_, index) => boxes[index].checked)
    if (!first) {
      page.removeAttribute('aria-busy')
      page.replaceChildren(element('p', 'export-preview-message', t('export.chooseAChapterToPreview')))
      return
    }
    if (sample?.id !== first.id) sample = { id: first.id, chapter: readPreview(first) }
    const current = sample
    page.setAttribute('aria-busy', 'true')
    try {
      const content = await renderExportPreview(format, preset, await current.chapter, await readInformation())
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

  formats.addEventListener('change', () => { void refreshPreview() })
  style.addEventListener('change', () => { void refreshPreview() })
  information.addEventListener('change', () => { void refreshPreview() })
  chapterBox.addEventListener('change', (event) => {
    if (event.target === allInput) {
      for (const box of boxes) box.checked = allInput.checked
    } else {
      allInput.checked = boxes.every((box) => box.checked)
      allInput.indeterminate = !allInput.checked && boxes.some((box) => box.checked)
    }
    void refreshPreview()
  })
  formDialog(root, { title: t('export.exportManuscript'), action: t('export.startExport'), fields: [layout] }, async (data) => {
    const ids = new Set(data.getAll('chapter').map(String))
    if (!ids.size) throw new Error(t('export.selectAtLeastOneChapter'))
    const format = selectedFormat()
    const preset = selectedStyle()
    const selection = await readSelection(ids)
    if (!selection.length) throw new Error(t('export.aSelectedChapterHasBeenRemovedChooseChapters'))
    const work = readWork ? await readWork() : undefined
    await exportEdition(format, title, selection, preset, await readInformation(work), work)
  })
  void refreshPreview()
}
