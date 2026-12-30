import type { Editor } from '@tiptap/core'
import { t } from '../i18n'
import { button, element, icon, notice } from '../ui'
import { libraryChanges, storageError } from '../library'
import { taskChanges } from '../tasks/store'
import { watchStoryChanges } from '../story-settings/changes'
import { openStorySettings } from '../story-settings/route'
import { showNotice } from '../undo'
import { hashDocumentContent } from '../confirm-state'
import { checkBriefSource, readBrief, type BriefEvidence, type BriefLinks } from './brief-store'
import type { ChapterRecord, DocumentContent, Edition } from './model'
import type { ChapterTask, OrderedChapter } from './chapter-brief'
import { openChapterMap } from './chapter-map-view'
import './brief.css'

type Options = {
  signal: AbortSignal
  edition: () => Edition
  savedChapter: () => ChapterRecord
  editor: () => Editor
  select: (id: string, wanted: () => boolean, verify: (next: ChapterRecord) => Promise<void>) => Promise<boolean>
  closeDrawer: () => void
}

type Passage = NonNullable<ChapterTask['position']>
type Jump = BriefEvidence & { from: OrderedChapter; position?: Passage; resume?: boolean }

/** A task link is evidence only if both the original content and exact range still agree. */
function matchesPassage(editor: Editor, { from, to, contentHash, quote }: Passage) {
  const doc = editor.state.doc
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && to >= from && to <= doc.content.size
    && doc.resolve(from).parent.inlineContent && doc.resolve(to).parent.inlineContent
    && doc.textBetween(from, to, '\n').slice(0, 2000) === quote
    && hashDocumentContent(editor.getJSON() as DocumentContent) === contentHash
}

/** Never leave an unrelated saved selection looking like a verified quote. */
export function selectPassage(editor: Editor, position: Passage) {
  if (matchesPassage(editor, position)) {
    editor.commands.setTextSelection({ from: position.from, to: position.to })
    return true
  }
  if (!editor.state.selection.empty) editor.commands.setTextSelection(editor.state.selection.head)
  showNotice(t('tasks.stalePosition'))
  return false
}

function livePassage(editor: Editor) {
  const { doc, selection } = editor.state
  const pivot = selection.head
  const start = Math.max(0, pivot - 75)
  const end = Math.min(doc.content.size, pivot + 65)
  const excerpt = doc.textBetween(start, end, '\n').replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '').trim()
  if (!excerpt) return t('brief.blank')
  return (start ? '…' : '') + excerpt + (end < doc.content.size ? '…' : '')
}

export function briefPanel(options: Options) {
  const { signal } = options
  const host = element('div', 'brief-host')
  const back = button('', 'brief-link brief-return')
  back.hidden = true
  const details = element('details', 'chapter-brief')
  const toggle = element('summary')
  toggle.append(icon('bookmark'), element('span', '', t('brief.title')), icon('chevron'))
  const body = element('div', 'brief-body')
  details.append(toggle, body)
  host.append(details, back)
  let map: { dialog: HTMLDialogElement; links: BriefLinks } | undefined
  let turn = 0
  let busy = false
  let refreshPending = false
  let passage: HTMLElement | undefined

  function reset() {
    refreshPending = false
    map?.dialog.close()
    turn++
    details.open = false
    back.hidden = true
    back.textContent = ''
    back.onclick = null
    passage = undefined
    body.replaceChildren()
  }

  function clearPassage() {
    passage = undefined
    if (body.contains(document.activeElement)) toggle.focus({ preventScroll: true })
  }

  function failed(error: unknown) {
    clearPassage()
    const retry = button(t('brief.retry'), 'brief-link', 'reload')
    retry.onclick = () => { toggle.focus(); void refresh() }
    body.replaceChildren(notice(storageError(error), true), retry)
  }

  async function go(edition: Edition, target: OrderedChapter, via?: Jump) {
    if (signal.aborted || busy) return
    const { from, position } = via ?? {}
    busy = true
    const request = turn
    try {
      const wanted = () => request === turn && edition === options.edition() && !signal.aborted
      const verify = (next: ChapterRecord) => checkBriefSource(edition, options.savedChapter, next, via)
      if (!wanted() || !await options.select(target.id, wanted, verify) || signal.aborted || options.savedChapter().id !== target.id) return
      reset()
      const editor = options.editor()
      if (from && from.id !== target.id) {
        back.textContent = t('brief.returnTo', [from.title])
        back.hidden = false
        back.onclick = () => void go(edition, from)
      }
      options.closeDrawer()
      const reveal = position ? selectPassage(editor, position) : via?.resume
      editor.view.focus()
      // The reading scroll may differ from the writing cursor. ProseMirror
      // ignores scroll requests while focus is still on the sidebar button.
      if (reveal) editor.commands.scrollIntoView()
    } catch (error) {
      if (signal.aborted || request !== turn) return
      if (details.open) failed(error)
      else { back.hidden = true; showNotice(storageError(error)) }
    } finally { busy = false; refreshIfPending() }
  }

  // Keep free-form labels out of the DOM, including accessible names and tooltips,
  // until the writer deliberately reveals them.
  function authorTitle(title: string) {
    const area = element('div', 'brief-title')
    const action = button(t('brief.showTitle'), 'brief-link')
    action.setAttribute('aria-expanded', 'false')
    const label = element('p')
    action.onclick = () => {
      const open = action.getAttribute('aria-expanded') !== 'true'
      label.textContent = open ? title : ''
      action.textContent = t(open ? 'brief.hideTitle' : 'brief.showTitle')
      action.setAttribute('aria-expanded', String(open))
    }
    area.append(label, action)
    return area
  }

  function render(edition: Edition, data: Awaited<ReturnType<typeof readBrief>>) {
    const { brief, tail } = data
    const { current, previous, task, states, clues } = brief
    const source = (chapter: OrderedChapter, label = t('brief.jump', [chapter.title]), evidence?: Omit<Jump, 'from'>) => {
      const link = button(label, 'brief-link brief-source', 'book')
      link.onclick = () => void go(edition, chapter, { from: current, ...evidence })
      return link
    }
    const heading = (key: string) => element('h3', '', t(key))
    const intro = element('div', 'brief-section brief-current')
    passage = element('p', 'brief-excerpt', livePassage(options.editor()))
    intro.append(element('p', 'brief-limit', t('brief.asOf', [edition.name, current.index + 1])),
      element('strong', '', current.title), heading('brief.current'), passage, source(current, t('brief.resume'), { resume: true }))
    const table = button(t('map.title'), 'brief-link brief-map', 'list')
    table.onclick = async () => {
      if (table.disabled || map?.dialog.open) return
      const request = turn
      table.disabled = true
      try {
        const latest = await readBrief(edition, options.savedChapter)
        if (signal.aborted || request !== turn || options.edition() !== edition) return
        // A disabled trigger cannot be the modal's native focus-return target.
        table.disabled = false
        table.focus({ preventScroll: true })
        const opened = openChapterMap(edition, latest, target => void go(edition, target, { from: current, links: latest }), signal)
        if (!opened) return
        map = { dialog: opened, links: latest }
        opened.addEventListener('close', () => {
          if (map?.dialog === opened) map = undefined
          refreshIfPending()
        }, { once: true })
      } catch (error) {
        if (!signal.aborted && request === turn) failed(error)
      } finally { table.disabled = false }
    }
    intro.append(table)
    body.replaceChildren(intro)
    if (previous && tail !== undefined) {
      const ending = element('div', 'brief-section')
      ending.append(heading('brief.previous'), element('p', 'brief-excerpt', tail || t('brief.previousBlank')), source(previous, undefined, { previous: data.previous }))
      body.append(ending)
    }
    if (states.length) {
      const area = element('div', 'brief-section')
      area.append(heading('brief.states'))
      for (const state of states) {
        const card = element('div', 'brief-record')
        const more = button(t('brief.openCard'), 'brief-link', 'cards')
        more.onclick = () => {
          const request = turn
          void checkBriefSource(edition, options.savedChapter, state.chapter.id, { links: data }).then(async () => {
            if (!signal.aborted && request === turn) {
              await openStorySettings(edition, { editionId: edition.id, chapterId: state.chapter.id }, state.id)
            }
          }).catch(error => { if (!signal.aborted && request === turn) failed(error) })
        }
        card.append(element('strong', '', state.name), element('p', '', state.text), source(state.chapter, undefined, { links: data }), more)
        area.append(card)
      }
      body.append(area)
    }
    if (task) {
      const todo = element('div', 'brief-section')
      todo.append(heading('brief.task'), authorTitle(task.title), source(task.chapter, undefined, { task }))
      if (task.position) todo.append(source(task.chapter, t('brief.taskJump'), { task, position: task.position }))
      body.append(todo)
    }
    if (clues.length) {
      const area = element('div', 'brief-section')
      const titles = new Map(data.clues.map(item => [item.id, item.title]))
      const rows = element('div')
      const more = button('', 'brief-link')
      let shown = 0
      function page() {
        const first = shown
        for (const clue of clues.slice(shown, shown + 3)) {
          const row = element('div', 'brief-record')
          row.append(element('p', '', t(clue.open ? 'brief.open' : 'brief.paid')))
          if (clue.setup) row.append(source(clue.setup, t('brief.setup', [clue.setup.title]), { links: data }))
          if (clue.payoff) row.append(source(clue.payoff, t('brief.payoff', [clue.payoff.title]), { links: data }))
          row.append(authorTitle(titles.get(clue.id)!))
          rows.append(row)
          shown++
        }
        more.hidden = shown === clues.length
        more.textContent = t('brief.more', [clues.length - shown])
        if (first) rows.children[first]?.querySelector('button')?.focus()
      }
      more.onclick = page
      page()
      area.append(heading('brief.clues'), rows, more)
      body.append(area)
    }
    if (brief.missing) body.append(notice(t('brief.missing')))
    if (!task && !states.length && !clues.length) body.append(element('p', 'brief-limit', t('brief.unknown')))
    else body.append(element('p', 'brief-limit', t('brief.sourceNote')))
    const refreshButton = button(t('brief.recheck'), 'brief-link', 'reload')
    refreshButton.onclick = () => { toggle.focus(); void refresh() }
    const collapse = button(t('brief.collapse'), 'brief-link', 'up')
    collapse.onclick = () => { details.open = false; toggle.focus() }
    body.append(refreshButton, collapse)
  }

  function refreshIfPending() {
    if (refreshPending && !busy && !map?.dialog.open) void refresh()
  }

  async function refresh() {
    if (!details.open || signal.aborted) return
    if (busy || map?.dialog.open) { refreshPending = true; return }
    refreshPending = false
    const request = ++turn
    const edition = options.edition()
    const chapter = options.savedChapter().id
    clearPassage()
    body.replaceChildren(notice(t('brief.loading')))
    try {
      const data = await readBrief(edition, options.savedChapter)
      if (signal.aborted || request !== turn || !details.open || chapter !== options.savedChapter().id || edition !== options.edition()) return
      render(edition, data)
    } catch (error) {
      if (!signal.aborted && request === turn) failed(error)
    }
  }

  details.addEventListener('toggle', event => {
    if (event.target !== details) return
    if (details.open) void refresh()
    else { turn++; body.replaceChildren(); passage = undefined }
  })
  details.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.stopPropagation()
    details.open = false
    toggle.focus()
  })
  function invalidateMap() {
    if (!map?.dialog.open) return
    map.dialog.close()
    if (details.open) toggle.focus({ preventScroll: true })
  }

  const update = () => void refresh()
  taskChanges.addEventListener('update', update, { signal })
  watchStoryChanges(options.edition(), () => {
    // A deletion, reorder or card edit invalidates even an in-flight jump.
    turn++
    invalidateMap()
    update()
  }, signal)
  function recheckMap() {
    update()
    const open = map
    if (!open?.dialog.open) return
    // With no broadcast (e.g. a restored database), revalidate on return.
    // Keep the user's filters in an unchanged map and refresh the brief on close.
    void checkBriefSource(options.edition(), options.savedChapter, options.savedChapter().id, { links: open.links })
      .catch(() => { if (open === map) invalidateMap() })
  }
  libraryChanges.addEventListener('update', recheckMap, { signal })
  window.addEventListener('focus', recheckMap, { signal })
  signal.addEventListener('abort', reset, { once: true })

  function selectionChanged() {
    if (passage && details.open && !options.editor().isDestroyed) passage.textContent = livePassage(options.editor())
  }
  return { host, reset, selectionChanged }
}
