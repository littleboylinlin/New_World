import { rememberWork } from './ideas'
import { workTaskControls } from './tasks/dialog'
import { showProjectExport } from './projects/view'
import { workInformationPanel } from './work-information-view'
import { foreshadowingPath } from './foreshadowing/route'
import { t } from './i18n'
import { bookImport } from './book-import-view'
import { formDialog, nameField } from './dialogs'
import { emptyChapter } from './documents/model'
import { openNewDraft } from './documents/new-draft-focus'
import { firstChapterTitle } from './work-language'
import { createEdition, listEditionGroups } from './documents/store'
import { libraryChanges, listBooks, removeWorkOriginal, storageError } from './library'
import type { Book } from './library'
import { bookPath, breadcrumbs, button, element, fileDetails, link, notice, originalPath } from './ui'
import { stagger } from './motion'
import { offerUndo } from './undo'

export function renderContinuation(root: HTMLElement, id: string, signal: AbortSignal) {
  const panel = element('section', 'reader-page mode-reference')
  const body = element('div')
  body.append(notice(t('continuation.loadingContinuationProject')))
  panel.append(breadcrumbs('reference', true), body)
  root.append(panel)

  let work: Book | undefined
  const heading = element('div', 'page-heading')
  const title = element('h1')
  const headingCopy = element('div')
  headingCopy.append(element('p', 'eyebrow', t('continuation.continuationProject')), title)
  const exportProject = button(t('project.export'), 'button button-quiet button-small', 'download')
  exportProject.addEventListener('click', () => { if (work) showProjectExport({ library: 'reference', id }, work.title) })
  const actions = element('div', 'shelf-actions')
  actions.append(link(foreshadowingPath({ library: 'reference', bookId: id }), t('foreshadowing.titleOfBox'), 'button button-quiet button-small'), exportProject)
  heading.append(headingCopy, actions)
  const lists = element('div', 'continuation-lists')

  const drafts = element('section', 'reader-panel continuation-list')
  const draftHeader = element('div', 'continuation-heading')
  const start = button(t('continuation.newContinuation'), 'button button-primary button-small', 'plus')
  draftHeader.append(element('h2', '', t('continuation.continuations')), start)
  const draftList = element('div')
  drafts.append(draftHeader, draftList)
  start.addEventListener('click', () => {
    if (!work) return
    const current = work
    formDialog(root, { title: t('continuation.newContinuation'), action: t('continuation.startWriting'), fields: [nameField(t('continuation.continuationTitle'))] }, async (data) => {
      const edition = await createEdition(current, [emptyChapter(firstChapterTitle(current.metadata))], { source: 'blank' }, String(data.get('name')))
      if (!signal.aborted) openNewDraft(edition)
    })
  })

  const originals = element('section', 'reader-panel continuation-list')
  const originalHeader = element('div', 'continuation-heading')
  const upload = bookImport('reference', t('continuation.addSource'), () => { void refresh() }, id)
  originalHeader.append(element('h2', '', t('continuation.sourceFiles')), upload.choose, upload.input)
  const originalList = element('div')
  originals.append(originalHeader, upload.progress, originalList)
  lists.append(drafts, originals)

  let request = 0
  let arriving = true
  async function refresh() {
    const current = ++request
    try {
      const books = await listBooks('reference')
      if (signal.aborted || current !== request) return
      const attached = books.filter(book => book.workId === id)
      const [editions, ...legacy] = await listEditionGroups('reference', [id, ...attached.map(source => source.id)])
      if (signal.aborted || current !== request) return
      work = books.find((book) => book.id === id && !book.workId)
      if (!work) {
        body.replaceChildren(notice(t('continuation.thisWorkWasNotFoundInThisLibrary'), true))
        return
      }
      if (arriving) rememberWork({ library: 'reference', bookId: id })
      title.textContent = work.title
      const chapterList = element('ul', 'book-list')
      chapterList.setAttribute('aria-label', t('continuation.continuations'))
      for (const edition of editions) {
        const row = element('li', 'book-row')
        const entry = link(bookPath('reference', id, edition.id), edition.name, 'book-link book-title')
        row.append(entry, element('span', 'file-size', t('continuation.chapterS', [edition.chapters.length])))
        chapterList.append(row)
      }
      draftList.replaceChildren(editions.length ? (arriving ? stagger(chapterList) : chapterList) : element('p', 'continuation-empty', t('continuation.noContinuationsYet')))

      // Some early clients created editions on a secondary source's own ID.
      // Keep the exact reader route and present these apart from continuations.
      const legacyList = element('ul', 'book-list')
      const firstDraft = new Map<string, string>()
      legacyList.setAttribute('aria-label', t('continuation.legacyDrafts'))
      for (const [i, group] of legacy.entries()) {
        const source = attached[i]
        for (const edition of group) {
          const row = element('li', 'book-row')
          const path = bookPath('reference', source.id, edition.id)
          if (!firstDraft.has(source.id)) firstDraft.set(source.id, path)
          row.append(link(path, edition.name + ' · ' + source.title, 'book-link book-title'),
            element('span', 'file-size', t('continuation.chapterS', [edition.chapters.length])))
          legacyList.append(row)
        }
      }
      if (legacyList.childElementCount) {
        const section = element('section', 'legacy-source-drafts')
        section.append(element('h3', '', t('continuation.legacyDrafts')), element('p', 'dialog-help', t('continuation.legacyHint')),
          link('#/settings/backup', t('continuation.backupLink'), 'button button-quiet button-small'), legacyList)
        draftList.append(section)
      }

      const sourceList = element('ul', 'book-list')
      sourceList.setAttribute('aria-label', t('continuation.sourceFiles'))
      for (const book of books) {
        if (book.format === 'draft' || (book.workId ?? book.id) !== id) continue
        const row = element('li', 'book-row')
        const entry = link(originalPath(book.id), '', 'book-link')
        entry.setAttribute('aria-label', t('continuation.readSource', [book.title]))
        const copy = element('div', 'book-copy')
        copy.append(element('strong', 'book-title', book.title), fileDetails(book))
        entry.append(copy)
        const oldDraft = firstDraft.get(book.id)
        if (oldDraft) {
          row.append(entry, link(oldDraft, t('continuation.openLegacy'), 'button button-quiet button-small'))
          sourceList.append(row)
          continue
        }
        const remove = button(t('continuation.removeSource'), 'button button-quiet button-small remove-button')
        remove.addEventListener('click', () => formDialog(root, {
          title: t('continuation.removeThisSourceFile'), action: t('continuation.confirmRemoval'), danger: true,
          description: t('continuation.willBeMovedToTheTrashContinuationDrafts', [book.originalName]),
        }, async () => {
          offerUndo(await removeWorkOriginal(id, book.id))
        }))
        row.append(entry, remove)
        sourceList.append(row)
      }
      originalList.replaceChildren(sourceList.childElementCount ? (arriving ? stagger(sourceList) : sourceList) : element('p', 'continuation-empty', t('continuation.noSourceFilesYet')))
      const information = workInformationPanel(work, signal, undefined, false)
      body.replaceChildren(heading, workTaskControls(work), information, lists)
    } catch (error) {
      if (!signal.aborted && current === request) body.replaceChildren(notice(storageError(error), true))
    }
    if (!signal.aborted && current === request) arriving = false
  }

  libraryChanges.addEventListener('update', () => { void refresh() }, { signal })
  window.addEventListener('focus', () => { void refresh() }, { signal })
  return refresh()
}
