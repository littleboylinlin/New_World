import { t } from '../i18n'
import { storageError } from '../library'
import { button, element, nextPaint } from '../ui'
import type { Edition } from './model'
import { countChanges } from './count-cache'
import { chapterSaves, listEditions } from './store'
import { readHandoff, readHandoffText, verifyHandoff, type Handoff } from './handoff-reader'
import { handoffDialog, showHandoffText, smallButton } from './handoff-detail'
import { handoffResults } from './handoff-results'
import './handoff.css'

function version(label: string, labels: ReadonlyMap<string, string>) {
  const field = element('label', 'field-label', label)
  const select = element('select', 'title-input')
  select.setAttribute('aria-label', label)
  field.append(select)
  function fill(versions: Edition[], initial?: Edition) {
    select.replaceChildren(...versions.map(edition => {
      const option = element('option', '', labels.get(edition.id) ?? edition.name)
      option.value = edition.id
      return option
    }))
    select.value = initial?.id ?? ''
  }
  return { field, select, fill }
}

/** Watch from the start of the scan until this comparison (and any detail)
 * closes. A change during a read must be checked before its result is shown. */
function watchHandoff(left: Edition, right: Edition, signal: AbortSignal, fail: (error: unknown) => void) {
  let summary: Handoff | undefined
  let requested = false
  let pending: Promise<void> | undefined
  async function check(value: Handoff) {
    try {
      while (requested && !signal.aborted) {
        requested = false
        await verifyHandoff(value, signal)
      }
    } catch (error) {
      if (!signal.aborted) fail(error)
    } finally { pending = undefined }
  }
  function recheck() {
    if (signal.aborted) return
    requested = true
    if (summary && !pending) pending = check(summary)
  }
  function saved(library: string, bookId: string, editionId: string) {
    if (library === left.library && bookId === left.bookId && (editionId === left.id || editionId === right.id)) {
      fail(new Error(t('handoff.changed')))
    }
  }
  chapterSaves.addEventListener('save', event => {
    const detail = (event as CustomEvent<{ bookId: string; library: string; editionId: string }>).detail
    if (detail) saved(detail.library, detail.bookId, detail.editionId)
  }, { signal })
  // The existing chapter-count channel also covers peer saves, annotations,
  // reorders, deletions and restores. Bulk or missed writes have no reliable key.
  countChanges.addEventListener('change', event => {
    const key = (event as CustomEvent<string[]>).detail
    if (key) saved(key[0], key[1], key[2])
    else recheck()
  }, { signal })
  window.addEventListener('focus', recheck, { signal })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) recheck() }, { signal })
  return async (value: Handoff) => {
    signal.throwIfAborted()
    summary = value
    if (requested) recheck()
    while (pending) await pending
    signal.throwIfAborted()
  }
}

export function showHandoff(current: Edition, owner: AbortSignal, opener?: HTMLButtonElement, work?: string) {
  const { form, controls, open, signal } = handoffDialog(t('handoff.title'), owner, opener)
  const info = element('p', 'dialog-help', t('handoff.scope'))
  if (work) info.prepend(element('strong', '', work + ' · '))
  const help = element('details', 'handoff-how')
  help.append(element('summary', '', t('handoff.how')), element('p', '', t('handoff.method')))
  const inputs = element('fieldset', 'handoff-versions')
  const labels = new Map<string, string>()
  const before = version(t('handoff.before'), labels), after = version(t('handoff.after'), labels)
  const swap = button(t('handoff.swap'), smallButton)
  const compare = button(t('handoff.compare'), 'button button-small button-primary')
  const refresh = button(t('handoff.refresh'), smallButton)
  controls.prepend(refresh)
  inputs.append(before.field, after.field, swap, compare)
  const state = element('p', 'dialog-help')
  state.setAttribute('role', 'status')
  const error = element('p', 'field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const report = element('div')
  form.append(info, help, inputs, state, error, report)

  let versions: Edition[] = []
  let epoch = 0
  // A comparison owns its detail dialog. Invalidation clears both, including
  // when a delayed save notification arrives while the detail is in front.
  let comparison = new AbortController()
  signal.addEventListener('abort', () => comparison.abort(), { once: true })
  function clear() {
    comparison.abort()
    comparison = new AbortController()
    report.replaceChildren()
  }
  function busy(loading: boolean) {
    inputs.disabled = refresh.disabled = report.inert = loading
    state.textContent = loading ? t('handoff.loading') : ''
  }
  function reset() {
    clear()
    error.hidden = true
    error.textContent = ''
    state.textContent = ''
    swap.disabled = compare.disabled = !before.select.value || !after.select.value || before.select.value === after.select.value
    if (versions.length < 2) state.textContent = t('handoff.notEnough')
    else if (compare.disabled) state.textContent = t('handoff.different')
  }
  function fail(reason: unknown) {
    epoch++
    busy(false)
    clear()
    error.hidden = false
    error.textContent = storageError(reason)
  }
  async function run(task: () => Promise<() => void>) {
    const token = ++epoch
    error.hidden = true
    error.textContent = ''
    busy(true)
    try {
      const done = await task()
      if (signal.aborted || token !== epoch) return
      busy(false)
      done()
    } catch (error) {
      if (!signal.aborted && token === epoch) fail(error)
    }
  }
  function load() {
    const [a, b] = [before.select.value, after.select.value]
    versions = []
    before.fill([])
    after.fill([])
    reset()
    void run(async () => {
      const editions = await listEditions(current.library, current.bookId)
      if (!editions.some(edition => edition.id === current.id)) throw new Error(t('store.thisEditableVersionHasBeenRemoved'))
      return () => {
        versions = editions
        labels.clear()
        const names = new Set(editions.map(({ name }) => name.normalize('NFKC').trim().toLowerCase()))
        if (names.size !== editions.length) {
          for (const [index, edition] of editions.entries()) {
            const key = edition.id === current.id ? 'handoff.currentVersion' : 'handoff.numberedVersion'
            labels.set(edition.id, t(key, [index + 1, edition.name]))
          }
        }
        const find = (id?: string) => editions.find(edition => edition.id === id)
        const active = find(current.id)!
        const parent = find(active.copiedFrom)
        const earlier = editions[editions.indexOf(active) - 1]
        const left = find(a) ?? parent ?? earlier ?? active
        const right = find(b) ?? (active !== left ? active : editions.find(item => item !== left))
        before.fill(editions, left)
        after.fill(editions, right)
        reset()
      }
    })
  }

  before.select.onchange = after.select.onchange = reset
  refresh.onclick = load
  swap.onclick = () => {
    const first = before.select.value
    before.select.value = after.select.value
    after.select.value = first
    reset()
  }
  compare.onclick = () => {
    reset()
    const left = versions.find(edition => edition.id === before.select.value)
    const right = versions.find(edition => edition.id === after.select.value)
    if (!left || !right || left === right) return
    const scope = comparison.signal
    const verified = watchHandoff(left, right, scope, fail)
    void run(async () => {
      await nextPaint()
      const summary = await readHandoff(left, right, scope, labels)
      await verified(summary)
      return () => {
        const body = handoffResults(summary, (opener, before, after, confirm) => {
          void run(async () => {
            const texts = await readHandoffText(summary, before, after)
            await verified(summary)
            return confirm ?? (() => showHandoffText(summary, texts, scope, opener, before, after))
          })
        })
        report.append(body)
      }
    })
  }
  open()
  load()
}
