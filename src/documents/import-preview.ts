import { textEncodings } from '../formats'
import type { TextEncoding } from '../formats'
import { t } from '../i18n'
import { storageError } from '../library'
import { button, element, nextPaint } from '../ui'
import { chapterText, openingHeading } from './model'
import { prepareImportSource } from './import'
import type { Conversion, ImportSource } from './import'
import { possibleHeading } from './chapter-lines'
import { textPrefix, textSpacing } from './text-layout'
import type { TextLayout } from './text-layout'
import './import-preview.css'

interface PreviewOptions {
  format: 'txt' | 'md'
  blob: Blob
  encoding?: TextEncoding
  layout?: TextLayout
  signal: AbortSignal
  opener: HTMLButtonElement
  save: (result: Conversion) => Promise<void>
}

const pageSize = 24
const quiet = 'button button-small button-quiet'

/** Show a bounded number of rows even when reviewing a very large file.
 * Search always includes ordinary lines so a missed title can be added. */
function sourceChoices(source: ImportSource, dirty: () => void) {
  const section = element('section', 'outline-source')
  const starts = new Set(source.automatic.keys())
  const candidates = new Set<number>()
  for (const [index, line] of source.lines.entries()) {
    if (source.automatic.has(index) || (source.selectable(index) && (source.isHeading(index) || possibleHeading(line)))) candidates.add(index)
  }

  const tools = element('div', 'outline-tools')
  const filter = element('select', 'title-input')
  filter.setAttribute('aria-label', t('importOutline.show'))
  for (const key of ['candidates', 'all'] as const) {
    const option = element('option', '', t('importOutline.' + key))
    option.value = key
    filter.append(option)
  }
  if (!candidates.size) filter.value = 'all'
  const search = element('input', 'title-input')
  search.type = 'search'
  search.placeholder = t('importOutline.search')
  search.setAttribute('aria-label', search.placeholder)
  tools.append(filter, search)
  const rows = element('div', 'outline-lines')
  rows.tabIndex = 0
  rows.setAttribute('role', 'group')
  rows.setAttribute('aria-label', t('importOutline.choose'))
  const nav = element('div', 'outline-nav')
  const previous = button(t('reader.previous', [t('reader.page')]), quiet)
  const next = button(t('reader.next', [t('reader.page')]), quiet)
  const count = element('span')
  count.setAttribute('role', 'status')
  nav.append(previous, count, next)
  const choices = element('div', 'outline-edits')
  const clear = button(t('importOutline.clear'), quiet)
  const reset = button(t('importOutline.reset'), quiet)
  choices.append(clear, reset)
  section.append(element('h3', '', t('importOutline.choose')), tools, rows, nav, choices)

  let page = 0
  let indices: number[] = []
  const lineLabel = (index: number) => t(source.format === 'txt' ? 'importOutline.line' : 'importOutline.block', [index + 1])
  function render() {
    const start = page * pageSize
    const end = Math.min(indices.length, start + pageSize)
    const list: HTMLElement[] = []
    for (const index of indices.slice(start, end)) {
      const text = source.lines[index].trim()
      const label = element('label', 'outline-line')
      const copy = element('span')
      const rule = source.automatic.get(index)
      const hint = rule ? t('importOutline.rule.' + rule) : candidates.has(index) ? t('importOutline.suggestion') : ''
      copy.append(element('small', '', [lineLabel(index), hint].filter(Boolean).join(' · ')),
        element('span', '', (text.length > 120 ? textPrefix(text, 120) + '…' : text) || t('importOutline.empty')))
      if (source.selectable(index)) {
        const box = element('input')
        box.type = 'checkbox'
        box.checked = starts.has(index)
        box.addEventListener('change', () => {
          if (box.checked) starts.add(index)
          else starts.delete(index)
          dirty()
        })
        label.append(box)
      } else label.classList.add('outline-readonly')
      label.append(copy)
      list.push(label)
    }
    rows.replaceChildren(...list)
    if (!list.length) rows.append(element('p', 'dialog-help', t('importOutline.noMatch')))
    rows.scrollTop = 0
    count.textContent = indices.length ? `${start + 1}–${end} / ${indices.length}` : '0 / 0'
    nav.hidden = indices.length <= pageSize
    previous.disabled = !page
    next.disabled = end >= indices.length
  }
  function refilter() {
    const query = search.value.trim().toLowerCase()
    indices = []
    for (const [index, line] of source.lines.entries()) {
      if (query ? line.toLowerCase().includes(query) : filter.value === 'all' || candidates.has(index) || starts.has(index)) indices.push(index)
    }
    page = 0
    render()
  }
  clear.onclick = () => { starts.clear(); refilter(); dirty() }
  reset.onclick = () => {
    starts.clear()
    for (const index of source.automatic.keys()) starts.add(index)
    refilter()
    dirty()
  }
  previous.onclick = () => { page--; render() }
  next.onclick = () => { page++; render() }
  search.oninput = refilter
  filter.onchange = () => { search.value = ''; refilter() }
  refilter()
  return { section, starts }
}

function chapterList(result: Conversion) {
  const list = element('ol', 'outline-toc')
  list.setAttribute('aria-label', t('importOutline.contents'))
  list.tabIndex = 0
  for (const chapter of result.chapters) {
    const item = element('li')
    const heading = openingHeading(chapter)
    const start = heading?.matchesTitle ? heading.index + 1 : 0
    const text = chapterText({ type: 'doc', content: chapter.content.content?.slice(start, start + 4) })
    const excerpt = textPrefix(text, 130).trimEnd()
    item.append(element('strong', '', chapter.title), element('p', '', excerpt ? excerpt + (text.length > 130 ? '…' : '') : t('importOutline.noText')))
    list.append(item)
  }
  return list
}

export function showImportPreview(options: PreviewOptions) {
  if (options.signal.aborted) return
  const dialog = element('dialog', 'manage-dialog import-outline')
  const form = element('div', 'manage-form')
  const header = element('h2', '', t('importOutline.title'))
  header.id = 'import-' + crypto.randomUUID()
  dialog.setAttribute('aria-labelledby', header.id)
  const intro = element('p', 'dialog-help', t('importOutline.preserved'))
  const details = element('p', 'outline-info')
  const inputs = element('fieldset', 'outline-panels')
  const results = element('section', 'outline-results')
  const state = element('p', 'outline-status', t('reader.loadingPreview'))
  state.setAttribute('role', 'status')
  const error = element('p', 'field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const controls = element('div', 'dialog-controls')
  const cancel = button(t('common.cancel'), 'button button-quiet')
  const preview = button(t('importOutline.refresh'), 'button button-quiet')
  const save = button(t('importOutline.save'), 'button button-primary')
  preview.disabled = save.disabled = true
  controls.append(cancel, preview, save)
  form.append(header, intro, details, inputs, state, error, controls)
  dialog.append(form)
  document.body.append(dialog)

  const controller = new AbortController()
  const { signal } = controller
  let prepared: Conversion | undefined
  let saving = false
  const close = () => dialog.close()
  cancel.onclick = close
  dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault() })
  options.signal.addEventListener('abort', close, { once: true, signal })
  dialog.onclose = () => {
    controller.abort()
    dialog.remove()
    if (!options.signal.aborted && options.opener.isConnected) options.opener.focus({ preventScroll: true })
  }
  dialog.showModal()
  const fail = (cause: unknown) => {
    state.textContent = ''
    error.textContent = storageError(cause)
    error.hidden = false
  }
  function dirty() {
    prepared = undefined
    save.disabled = true
    error.hidden = true
    results.replaceChildren(element('p', 'dialog-help', t('importOutline.dirty')))
    state.textContent = ''
  }
  async function initialize() {
    const source = await prepareImportSource(options.format, options.blob, signal, options.encoding)
    if (signal.aborted || !dialog.open) return
    const { section, starts } = sourceChoices(source, dirty)
    const spacing = source.format === 'txt' ? textSpacing(source.lines) : undefined
    const kind = source.format === 'txt' ? 'TXT' : 'Markdown'
    const mode = spacing ? t('reader.textLayout.' + (options.layout ?? 'lines')) : t('importOutline.blocks')
    const blanks = spacing ? t('reader.textLayout.blank', [spacing.blank - (options.layout === 'paragraphs' ? spacing.separators.size : 0)]) : ''
    const long = source.longLines ? t('importOutline.long', [source.longLines]) : ''
    details.textContent = [kind, textEncodings[source.encoding], mode, blanks, long].filter(Boolean).join(' · ')
    inputs.append(section, results)
    async function refresh() {
      prepared = undefined
      error.hidden = true
      save.disabled = preview.disabled = inputs.disabled = true
      state.textContent = t('reader.loadingPreview')
      results.replaceChildren()
      try {
        await nextPaint()
        if (signal.aborted || !dialog.open) return
        const result = source.convert(starts, options.layout)
        results.append(element('h3', '', t('importOutline.count', [result.chapters.length])), chapterList(result))
        state.textContent = result.notes.join(' ')
        prepared = result
        save.disabled = false
      } catch (error) {
        if (!signal.aborted) fail(error)
      } finally {
        inputs.disabled = preview.disabled = false
      }
    }
    preview.onclick = () => void refresh()
    await refresh()
  }
  save.onclick = async () => {
    if (!prepared || saving) return
    saving = save.disabled = cancel.disabled = preview.disabled = inputs.disabled = true
    error.hidden = true
    state.textContent = t('reader.savingManuscript', [prepared.chapters.length])
    try {
      await options.save(prepared)
      if (dialog.open) close()
    } catch (error) {
      if (!signal.aborted) {
        fail(error)
        saving = save.disabled = cancel.disabled = preview.disabled = inputs.disabled = false
      }
    }
  }
  void initialize().catch((cause) => { if (!signal.aborted) fail(cause) })
}
