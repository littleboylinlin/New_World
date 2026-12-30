import { t } from '../i18n'
import { button, element, icon, notice } from '../ui'
import { chapterMap, visibleRows } from './chapter-brief'
import type { EvidenceCell, EvidenceRow, MapFilter, OrderedChapter } from './chapter-brief'
import type { Edition } from './model'
import type { readBrief } from './brief-store'
import './chapter-map.css'

function arrow(key: string, reverse: boolean) {
  const control = button('', 'map-arrow')
  const svg = icon('chevron')
  svg.style.transform = reverse ? 'rotate(90deg)' : 'rotate(-90deg)'
  control.append(svg)
  control.title = t(key)
  control.setAttribute('aria-label', control.title)
  return control
}

function mark(cell: EvidenceCell) {
  const labels = []
  if (cell.link) labels.push(t('map.link'))
  if (cell.state !== undefined) labels.push(t('map.state'))
  if (cell.setup) labels.push(t('map.start'))
  if (cell.payoff) labels.push(t('map.payoff'))
  return labels.join(' + ')
}

/** Keep both dimensions bounded. Native table semantics, direct chapter choice,
 * and explicit page controls also work without a pointer or horizontal swipes. */
export function openChapterMap(edition: Edition, data: Awaited<ReturnType<typeof readBrief>>,
  onJump: (target: OrderedChapter) => void, signal: AbortSignal) {
  const map = chapterMap(edition, data.brief.current.id, data)
  if (!map || signal.aborted) return
  const { rows, chapters } = map
  const dialog = element('dialog', 'manage-dialog chapter-map')
  const header = element('div', 'map-header')
  const label = element('div')
  const heading = element('h2', '', t('map.title'))
  heading.id = 'map-' + crypto.randomUUID()
  dialog.setAttribute('aria-labelledby', heading.id)
  const description = t('map.snapshot', [edition.name, data.brief.current.title])
  label.append(heading, element('p', '', description))
  const close = button(t('common.close'), 'button button-quiet button-small', 'close')
  close.onclick = () => dialog.close()
  header.append(label, close)
  const content = element('div', 'map-content')
  const filters = element('div', 'map-filters')
  const filter = element('select', 'title-input')
  filter.setAttribute('aria-label', t('map.filter'))
  for (const key of ['all', 'cards', 'clues', 'open'] as const) {
    const option = element('option', '', t('map.' + key))
    option.value = key
    filter.append(option)
  }
  const search = element('input', 'title-input')
  search.type = 'search'
  search.autocomplete = 'off'
  search.placeholder = t('map.search')
  search.setAttribute('aria-label', search.placeholder)
  const names = element('label', 'map-names')
  const reveal = element('input')
  reveal.type = 'checkbox'
  names.append(reveal, element('span', '', t('map.showNames')))
  names.hidden = !rows.some(row => row.kind === 'clue')
  filters.append(filter, search, names)

  const chapterBar = element('div', 'map-nav')
  const previous = arrow('map.previous', true)
  const next = arrow('map.next', false)
  const range = element('span', 'map-range')
  const select = element('select', 'title-input')
  select.setAttribute('aria-label', t('map.locate'))
  for (const chapter of chapters) {
    const option = element('option', '', t('map.chName', [chapter.index + 1, chapter.title]))
    option.value = String(chapter.index)
    select.append(option)
  }
  chapterBar.append(previous, range, next, select)
  const tableWrap = element('div', 'map-table-wrap')
  const table = element('table', 'map-table')
  table.setAttribute('aria-label', description)
  tableWrap.append(table)
  const rowBar = element('div', 'map-nav map-row-nav')
  const earlier = arrow('map.up', true)
  const later = arrow('map.down', false)
  const rowRange = element('span', 'map-range')
  rowRange.setAttribute('role', 'status')
  rowBar.append(earlier, rowRange, later)
  const noRows = element('div', 'map-none')
  const clear = button(t('map.clear'), 'button button-quiet button-small')
  noRows.append(element('p', '', t(rows.length ? 'map.noResults' : 'map.empty')))
  if (rows.length) noRows.append(clear)
  filters.hidden = !rows.length
  content.append(filters, chapterBar, tableWrap, rowBar, noRows)
  if (map.missing) content.append(notice(t('brief.missing')))
  content.append(element('p', 'dialog-help', t('map.help')))
  dialog.append(header, content)

  const pageSize = 10
  let page = 0
  let columns = 0
  let start = 0
  let selected = chapters.length - 1
  let titles: Map<string, string> | undefined
  let results = rows
  function nameOf(row: EvidenceRow) {
    return row.kind === 'card' ? row.name : titles?.get(row.id) ?? t('map.clue', [row.ordinal])
  }

  function entry(row: EvidenceRow, cell: EvidenceCell) {
    const words = mark(cell)
    const action = button('', 'map-mark')
    action.dataset.kind = row.kind
    action.append(element('strong', '', words))
    const source = cell.chapter
    const detail = cell.state ? words + ' ' + cell.state : words
    action.title = t('map.jump', [nameOf(row), detail, source.index + 1, source.title])
    action.setAttribute('aria-label', action.title)
    if (cell.state) action.append(' ', element('span', '', cell.state))
    action.onclick = () => { dialog.close(); onJump(source) }
    return action
  }

  function render() {
    tableWrap.hidden = rowBar.hidden = chapterBar.hidden = !results.length
    noRows.hidden = !!results.length
    if (!results.length) { table.replaceChildren(); return }
    const first = page * pageSize
    const subset = results.slice(first, first + pageSize)
    const shown = chapters.slice(start, start + columns)
    range.textContent = shown.length === 1 ? t('map.oneColumn', [start + 1, chapters.length])
      : t('map.columnRange', [start + 1, start + shown.length, chapters.length])
    rowRange.textContent = subset.length === 1 ? t('map.oneRow', [first + 1, results.length])
      : t('map.rowRange', [first + 1, first + subset.length, results.length])
    previous.disabled = start === 0
    next.disabled = start + shown.length >= chapters.length
    earlier.disabled = !page
    later.disabled = first + subset.length >= results.length
    select.value = String(selected)
    const head = element('thead')
    const headerRow = head.insertRow()
    const rowHeader = element('th', '', t('map.row'))
    rowHeader.scope = 'col'
    headerRow.append(rowHeader)
    for (const ch of shown) {
      const title = element('th')
      title.scope = 'col'
      title.title = ch.title
      title.append(element('span', '', String(ch.index + 1)), element('strong', '', ch.title))
      if (ch.index === selected) title.setAttribute('aria-current', 'true')
      headerRow.append(title)
    }
    const body = element('tbody')
    for (const row of subset) {
      const tr = body.insertRow()
      const name = element('th')
      name.scope = 'row'
      const id = nameOf(row)
      const last = button(t('map.latest', [row.last + 1]), 'map-last')
      last.setAttribute('aria-label', last.textContent + ' · ' + t('map.lastJump', [id]))
      last.onclick = () => {
        locate(row.last)
        const cell = table.tBodies[0].rows[subset.indexOf(row)]?.cells[1 + row.last - start]
        cell?.querySelector('button')?.focus()
      }
      name.append(element('strong', '', id), last)
      tr.append(name)
      for (const chapter of shown) {
        const td = tr.insertCell()
        const cell = row.cells.get(chapter.index)
        if (cell) td.append(entry(row, cell))
        else td.textContent = '—'
      }
    }
    table.replaceChildren(head, body)
    tableWrap.scrollTop = 0
  }

  function locate(index: number) {
    selected = Math.max(0, Math.min(index, chapters.length - 1))
    start = Math.max(0, Math.min(selected, chapters.length - columns))
    render()
  }
  function resize() {
    const count = Math.min(7, Math.max(1, Math.floor((content.clientWidth - 178) / 119)))
    if (count !== columns) { columns = count; locate(selected) }
  }
  function filterRows() {
    page = 0
    results = visibleRows(rows, filter.value as MapFilter, search.value, titles)
    render()
  }
  search.oninput = filterRows
  filter.onchange = filterRows
  clear.onclick = () => { filter.value = 'all'; search.value = ''; filterRows(); search.focus() }
  reveal.onchange = () => {
    titles = reveal.checked ? new Map(data.clues.map(clue => [clue.id, clue.title])) : undefined
    filterRows()
  }
  previous.onclick = () => { locate(start - columns); if (previous.disabled) next.focus() }
  next.onclick = () => { locate(start + columns); if (next.disabled) previous.focus() }
  earlier.onclick = () => { page--; render(); if (earlier.disabled) later.focus() }
  later.onclick = () => { page++; render(); if (later.disabled) earlier.focus() }
  select.onchange = () => locate(Number(select.value))

  const observer = new ResizeObserver(resize)
  const stop = () => dialog.close()
  signal.addEventListener('abort', stop, { once: true })
  dialog.addEventListener('close', () => {
    signal.removeEventListener('abort', stop)
    observer.disconnect()
    dialog.remove()
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  resize()
  observer.observe(content)
  return dialog
}
