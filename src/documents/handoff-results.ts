import { t } from '../i18n'
import { button, element } from '../ui'
import { exactPairs, handoffRows, pair } from './handoff'
import type { HandoffChapter, HandoffRow } from './handoff'
import type { Handoff } from './handoff-reader'
import { numbered, smallButton } from './handoff-detail'

const pageSize = 16
const filters = {
  all: () => true,
  added: (row: HandoffRow) => !row.before,
  removed: (row: HandoffRow) => !row.after,
  changed: (row: HandoffRow) => row.changed,
  renamed: (row: HandoffRow) => row.renamed,
  moved: (row: HandoffRow) => row.moved,
  duplicate: (row: HandoffRow) => row.duplicate,
  annotations: (row: HandoffRow) => row.annotationIssue,
  paired: (row: HandoffRow) => Boolean(row.before && row.after),
}

function wordDelta(words: number, earlier?: number) {
  if (earlier === undefined || words === earlier) return ''
  return ' (' + (words > earlier ? '+' : '−') + Math.abs(words - earlier) + ')'
}

function side(chapter?: HandoffChapter, earlier?: HandoffChapter) {
  const cell = element('div', 'handoff-cell')
  if (!chapter) {
    cell.textContent = '—'
    return cell
  }
  const notes = [t('handoff.words', [chapter.words]) + wordDelta(chapter.words, earlier?.words)]
  if (chapter.valid) notes.push(t('handoff.valid', [chapter.valid]))
  if (chapter.stale) notes.push(t('handoff.stale', [chapter.stale]))
  if (chapter.damaged) notes.push(t('handoff.badNotes'))
  cell.append(element('strong', '', numbered(chapter)), element('small', '', notes.join(' · ')))
  return cell
}

function field(label: string) {
  const row = element('label', 'field-label', label)
  const select = element('select', 'title-input')
  select.setAttribute('aria-label', label)
  row.append(select)
  function fill(available: HandoffChapter[]) {
    const first = element('option', '', t(available.length ? 'handoff.choose' : 'handoff.noUnpaired'))
    first.value = ''
    select.replaceChildren(first, ...available.map(item => {
      const option = element('option', '', numbered(item))
      option.value = item.id
      return option
    }))
    select.disabled = !available.length
  }
  return { row, select, fill }
}

type Inspect = (opener: HTMLButtonElement, before?: HandoffChapter, after?: HandoffChapter, confirm?: () => void) => void

export function handoffResults({ before, after }: Handoff, inspect: Inspect) {
  const left = before.chapters, right = after.chapters
  let pairs = exactPairs(left, right)
  let report: HandoffRow[] = []
  let page = 0
  const section = element('div', 'handoff-results')
  const summary = element('div', 'handoff-summary')
  summary.setAttribute('role', 'status')
  const editor = element('details', 'handoff-pair')
  const form = element('div', 'handoff-pair-options')
  const old = field(t('handoff.availableBefore')), revised = field(t('handoff.availableAfter'))
  const preview = button(t('handoff.preview'), smallButton)
  const confirm = button(t('handoff.confirm'), 'button button-small button-primary')
  const reset = button(t('handoff.reset'), smallButton)
  form.append(old.row, revised.row, preview, confirm)
  editor.append(element('summary', '', t('handoff.manual')), form)
  const pairing = element('div', 'handoff-pairing')
  pairing.append(editor, reset)

  const tools = element('div', 'handoff-tools')
  const search = element('input', 'title-input')
  search.type = 'search'
  search.placeholder = t('handoff.search')
  search.setAttribute('aria-label', search.placeholder)
  const filter = element('select', 'title-input')
  filter.setAttribute('aria-label', t('handoff.filter'))
  tools.append(search, filter)
  const columns = element('div', 'handoff-columns')
  for (const draft of [before, after]) {
    const title = t('handoff.draft', [draft.label, draft.chapters.length, draft.words])
    columns.append(element('span', '', title + wordDelta(draft.words, before.words)))
  }
  const list = element('ul', 'handoff-list')
  list.tabIndex = 0
  list.setAttribute('aria-label', t('handoff.list'))
  const previous = button(t('handoff.previousPage'), smallButton)
  const next = button(t('handoff.nextPage'), smallButton)
  const count = element('span')
  count.setAttribute('role', 'status')
  tools.append(previous, count, next)
  section.append(summary, pairing, tools, columns, list)

  function allowPair() { confirm.disabled = preview.disabled = !old.select.value || !revised.select.value }
  function choices() {
    old.fill(report.flatMap(row => row.before && !row.after ? [row.before] : []))
    revised.fill(report.flatMap(row => row.after && !row.before ? [row.after] : []))
    allowPair()
  }
  function choose(row: HandoffRow) {
    editor.open = true
    choices()
    old.select.value = row.before?.id ?? ''
    revised.select.value = row.after?.id ?? ''
    const other = row.before ? revised.select : old.select
    if (!other.disabled) other.focus()
    else editor.querySelector('summary')?.focus()
  }
  function draw(row: HandoffRow) {
    const item = element('li', 'handoff-row')
    const { before, after } = row
    const labels: string[] = []
    if (!before) labels.push(t('handoff.added'))
    else if (!after) labels.push(t('handoff.removed'))
    else {
      labels.push(t(row.manual ? 'handoff.manual' : 'handoff.exact'))
      if (row.renamed) labels.push(t('handoff.renamed'))
      if (row.changed) labels.push(t('handoff.changedBody'))
      if (row.moved) labels.push(t('handoff.moved'))
    }
    if (row.duplicate) labels.push(t('handoff.duplicate'))
    const state = element('div', 'handoff-state', labels.join(' · '))
    const actions = element('div', 'handoff-row-actions')
    const text = button(t(before && after ? 'handoff.text' : 'handoff.read'), smallButton)
    text.onclick = () => inspect(text, before, after)
    const link = button(t(before && after ? 'handoff.unlink' : 'handoff.link'), smallButton)
    link.onclick = () => {
      if (before && after) {
        pairs.delete(before.id)
        redraw(before.id)
      } else choose(row)
    }
    actions.append(text, link)
    item.append(side(before), side(after, before), state, actions)
    return item
  }
  function render() {
    const query = search.value.trim().normalize('NFKC').toLowerCase()
    const matches = filters[filter.value as keyof typeof filters]
    const rows = report.filter(row => matches(row) && (!query || [row.before, row.after].some(
      chapter => chapter?.title.normalize('NFKC').toLowerCase().includes(query))))
    const start = page * pageSize
    list.replaceChildren(...rows.slice(start, start + pageSize).map(draw))
    if (!rows.length) list.append(element('li', 'handoff-no-results', t('handoff.noRows')))
    list.scrollTop = 0
    previous.hidden = next.hidden = rows.length <= pageSize
    previous.disabled = !page
    next.disabled = start + pageSize >= rows.length
    count.textContent = rows.length ? (start + 1) + '–' + Math.min(rows.length, start + pageSize) + ' / ' + rows.length : '0 / 0'
  }
  function redraw(focus?: string) {
    report = handoffRows(left, right, pairs)
    const labels: string[] = []
    filter.replaceChildren(...Object.entries(filters).map(([key, accepts]) => {
      const n = report.filter(accepts).length
      const label = t('handoff.filter.' + key, [n])
      if (['paired', 'added', 'removed', 'moved', 'renamed', 'changed', 'duplicate', 'annotations'].includes(key)) labels.push(label)
      const option = element('option', '', label)
      option.value = key
      return option
    }))
    summary.replaceChildren(...labels.map(label => element('span', '', label)))
    search.value = ''
    const at = focus ? report.findIndex(row => row.before?.id === focus) : 0
    page = Math.floor(Math.max(0, at) / pageSize)
    editor.open = false
    old.select.replaceChildren()
    revised.select.replaceChildren()
    render()
    if (focus && at >= 0) list.children[at % pageSize]?.querySelector('button')?.focus()
  }
  editor.ontoggle = () => { if (editor.open && !old.select.options.length) choices() }
  old.select.onchange = revised.select.onchange = allowPair
  function selected(opener: HTMLButtonElement, commit: boolean) {
    const before = left.find(item => item.id === old.select.value)
    const after = right.find(item => item.id === revised.select.value)
    if (!before || !after) return
    inspect(opener, before, after, commit ? () => {
      if (pair(pairs, left, right, before.id, after.id)) redraw(before.id)
    } : undefined)
  }
  preview.onclick = () => selected(preview, false)
  confirm.onclick = () => selected(confirm, true)
  reset.onclick = () => { pairs = exactPairs(left, right); redraw() }
  filter.onchange = search.oninput = () => { page = 0; render() }
  previous.onclick = () => { page--; render() }
  next.onclick = () => { page++; render() }
  redraw()
  return section
}
