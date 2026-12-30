import './first-work.css'
import { showProjectExport } from './projects/view'
import { showWorkInformation, workMetadataFields } from './work-information-view'
import { locale, t } from './i18n'
import { bookImport } from './book-import-view'
import { formDialog, nameField } from './dialogs'
import { openNewDraft } from './documents/new-draft-focus'
import { createNovel } from './documents/store'
import { coverOf, deleteBook, homeShelfState, libraryChanges, listShelf, maxTitleLength, renameBook, setArchived, setCover, storageError } from './library'
import type { Book, LibraryId } from './library'
import { bookPath, button, element, fileDetails, icon, libraries, link, notice } from './ui'
import { stagger } from './motion'
import { offerArchiveUndo, offerUndo } from './undo'
import { renderWritingStats } from './writing-stats'
import { renderHomeTasks } from './home-tasks'
import { openMenu } from './menu'
import { lastOpened, recentBooks, recentWorks } from './ideas'
import { recentStyle, writingFilter, writingSort } from './navigation-preferences'
import { chooseWorkType, workType } from './work-type'
import type { MenuItem } from './menu'
import { canOpenWindow, defaultSource, lastEdition, openWindow, readCatalog, requestOpen } from './documents/compare'
import type { OpenPlacement } from './documents/compare'
import { lastChapter } from './documents/editor-prefs'
import { writingLink, writingPath, writingTargets } from './documents/resume'
import type { WritingTarget } from './documents/resume'
import './documents/resume.css'
import { showNotice } from './undo'

const changes = libraryChanges
const libraryIds: LibraryId[] = ['original', 'reference']

function typeBadge(library: LibraryId) {
  return element('span', 'work-type mode-' + library, workType(library))
}

function createWork(root: HTMLElement, id: LibraryId) {
  const metadata = workMetadataFields(undefined, true)
  formDialog(root, {
    title: t(id === 'original' ? 'shelf.newNovel' : 'work.newContinuation'),
    action: t('shelf.createNovel'), description: t('work.nameOnly'), keepActionsVisible: true,
    fields: [nameField(t('shelf.workTitle')), ...metadata.fields],
  }, async (data) => {
    void navigator.storage?.persist?.().catch(() => {})
    const { book, edition } = await createNovel(id, String(data.get('name')), metadata.read())
    changes.dispatchEvent(new Event('update'))
    if (id === 'original') openNewDraft(edition)
    else location.hash = bookPath(id, book.id)
  })
}

function createButton(root: HTMLElement, signal: AbortSignal) {
  const create = button(t('writing.create'), 'button button-primary', 'plus')
  create.onclick = async () => {
    const library = await chooseWorkType(t('writing.chooseType'), signal)
    if (library) createWork(root, library)
  }
  return create
}

function entryPath(book: Book, target?: WritingTarget) {
  return target && book.library === 'original' ? writingPath(target) : bookPath(book.library, book.id)
}

function addWritingLinks(row: HTMLElement, book: Book, target?: WritingTarget) {
  if (!target) return
  const actions = element('div', 'writing-links')
  const resume = writingLink(target)
  resume.setAttribute('aria-description', book.title)
  actions.append(resume)
  if (book.library === 'original' && book.format !== 'draft') {
    const source = link(bookPath(book.library, book.id), t('reader.viewOriginalFile'), 'view-original')
    source.setAttribute('aria-description', book.title)
    source.title = book.originalName
    actions.append(source)
  }
  row.append(actions)
}

export function renderHome(root: HTMLElement, signal: AbortSignal) {
  const home = element('section', 'home')
  renderWritingStats(home, signal)
  home.append(renderHomeTasks(signal))
  const recent = element('section', 'recent-projects')
  const head = element('div', 'recent-head')
  const heading = element('h2', '', t('writing.recent'))
  const styles = element('div', 'segment-switch recent-style')
  styles.setAttribute('role', 'group')
  styles.setAttribute('aria-label', t('writing.recentStyle'))
  const styleButtons = (['list', 'cover'] as const).map((style) => {
    const choice = button(t(style === 'list' ? 'writing.recentList' : 'writing.recentCovers'), 'segment')
    choice.dataset.style = style
    choice.addEventListener('click', () => {
      if (recentStyle.get() === style) return
      recentStyle.set(style)
      showStyle()
      void refresh(true)
    })
    return choice
  })
  styles.append(...styleButtons)
  head.append(heading, styles)
  const content = element('div', 'recent-content')
  // Keep this input mounted across the native chooser's blur/focus cycle.
  const first = element('div', 'first-work')
  const actions = element('div', 'first-actions')
  const { choose, input, progress } = bookImport(() => chooseWorkType(t('writing.importType'), signal),
    t('writing.import'), () => {
      if (!signal.aborted) writingFilter.set('all')
      changes.dispatchEvent(new Event('update'))
    })
  choose.className = 'button button-quiet'
  choose.querySelector('svg')?.replaceWith(icon('file'))
  actions.append(createButton(root, signal), choose, input, link('#/settings/backup', t('writing.firstBackup'), 'first-recover'))
  const spines = element('div', 'first-books')
  spines.setAttribute('aria-hidden', 'true')
  spines.append(element('span'), element('span'), element('span'))
  first.append(element('p', 'intro-copy', t('writing.empty')), actions, spines)
  recent.append(head, content, progress)
  home.append(recent)
  root.append(home)
  const covers: string[] = []
  const releaseCovers = () => { for (const url of covers.splice(0)) URL.revokeObjectURL(url) }
  signal.addEventListener('abort', releaseCovers, { once: true })
  function showStyle() {
    for (const choice of styleButtons) choice.setAttribute('aria-pressed', String(choice.dataset.style === recentStyle.get()))
  }
  showStyle()

  let request = 0
  let previous: string | undefined
  async function refresh(switched = false) {
    const turn = ++request
    try {
      const refs = await recentBooks()
      if (signal.aborted || turn !== request) return
      const state = refs.length ? 'active' : await homeShelfState()
      const targets = await writingTargets(refs.map(({ book }) => book))
      if (signal.aborted || turn !== request) return
      const covered = recentStyle.get() === 'cover'
      // Leave focused links and their scroll position in place. Re-read
      // user images: a new cover can have the same byte length as the old.
      const signature = covered && refs.some(({ book }) => coverOf(book)) ? undefined
        : JSON.stringify([state, covered, new Intl.DateTimeFormat().resolvedOptions().timeZone, refs.map(({ book, ref }) => {
          const target = targets.get(book)
          return [ref.library, ref.bookId, ref.openedAt, book.title, book.format, book.format !== 'draft' && book.originalName,
            target?.edition.id, target?.edition.name, target?.chapter]
        })])
      if (signature && previous === signature) return
      const active = document.activeElement
      const focused = active instanceof HTMLAnchorElement && content.contains(active) ? active : undefined
      const used: string[] = []
      const list = element('ul', covered ? 'recent-list recent-covers' : 'recent-list')
      for (const { book, ref } of refs) {
        const target = targets.get(book)
        const entry = link(entryPath(book, target), '', 'recent-link')
        if (covered) {
          entry.setAttribute('aria-label', book.title)
          entry.title = book.title
          entry.append(bookCover(book, used))
          const caption = element('span', 'recent-caption')
          caption.append(typeBadge(book.library), element('strong', '', book.title))
          entry.append(caption)
        } else entry.append(typeBadge(book.library), element('strong', '', book.title))
        if (ref.openedAt && Number.isFinite(new Date(ref.openedAt).getTime())) {
          const date = new Date(ref.openedAt)
          const time = element('time', '', t('writing.openedAt', [date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })]))
          time.dateTime = date.toISOString()
          entry.append(time)
        }
        const row = element('li')
        row.append(entry)
        addWritingLinks(row, book, target)
        list.append(row)
      }
      releaseCovers()
      covers.push(...used)
      styles.hidden = !list.childElementCount
      const empty = state === 'empty'
      if (empty && home.firstElementChild !== recent) home.prepend(recent)
      if (!empty && home.lastElementChild !== recent) home.append(recent)
      home.toggleAttribute('data-empty', empty)
      heading.textContent = t(empty ? 'writing.first' : 'writing.recent')
      if (list.childElementCount) content.replaceChildren(switched ? stagger(list) : list)
      else if (!empty) {
        const archived = state === 'archived'
        const shelf = link(archived ? '#/archive' : '#/writing', t(archived ? 'archive.title' : 'navigation.writing'), 'button button-quiet')
        if (!archived) shelf.onclick = () => writingFilter.set('all')
        content.replaceChildren(element('p', 'intro-copy', t(archived ? 'writing.onlyArchives' : 'writing.noRecent')), shelf)
      } else if (content.firstElementChild !== first) content.replaceChildren(first)
      previous = signature
      if (focused && !focused.isConnected) {
        const same = [...content.querySelectorAll('a')].find(link => link.href === focused.href && link.className === focused.className)
        same?.focus({ preventScroll: true })
      }
    } catch (error) {
      if (signal.aborted || turn !== request) return
      previous = undefined
      content.replaceChildren(notice(storageError(error), true))
    }
  }
  changes.addEventListener('update', () => { void refresh() }, { signal })
  window.addEventListener('focus', () => { void refresh() }, { signal })
  window.addEventListener('storage', ({ key }) => {
    if (key === null || key === 'new-world:recent-works' || key === 'new-world:recent-style') { showStyle(); void refresh() }
  }, { signal })
  void refresh()
}

function manageBook(root: HTMLElement, book: Book, mode: 'rename' | 'delete') {
  const isRename = mode === 'rename'
  const dialog = element('dialog', 'manage-dialog')
  const form = element('form', 'manage-form')
  const title = element('h2', '', isRename ? t('shelf.renameWork') : t('shelf.deleteThisWork'))
  title.id = 'manage-title'
  dialog.setAttribute('aria-labelledby', title.id)
  form.append(title)
  const input = element('input', 'title-input')
  if (isRename) {
    const label = element('label', 'field-label', t('shelf.workTitle'))
    input.type = 'text'
    input.name = 'title'
    input.maxLength = maxTitleLength
    input.value = book.title
    label.append(input)
    form.append(label)
    if (book.format !== 'draft') form.append(element('p', 'dialog-help', t('shelf.originalFilename', [book.originalName])))
  } else {
    const message = element('p', 'dialog-help')
    message.append(t('shelf.move'), element('strong', '', book.title), book.library === 'reference' ? t('shelf.andAllContinuationsAndSourceFilesInThis') : t('shelf.andAllItsEditableVersionsAndLocalOriginal'))
    form.append(message)
  }

  const error = element('p', 'field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const controls = element('div', 'dialog-controls')
  const cancel = button(t('common.cancel'), 'button button-quiet')
  const submit = button(isRename ? t('shelf.saveName') : t('shelf.confirmDeletion'), isRename ? 'button button-primary' : 'button button-danger')
  submit.type = 'submit'
  controls.append(cancel, submit)
  form.append(error, controls)
  dialog.append(form)
  root.append(dialog)
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
  dialog.addEventListener('cancel', (event) => {
    if (submit.disabled) event.preventDefault()
  })
  cancel.addEventListener('click', () => dialog.close())
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (submit.disabled) return
    submit.disabled = true
    cancel.disabled = true
    error.hidden = true
    try {
      if (isRename) {
        await renameBook(book.library, book.id, input.value)
        changes.dispatchEvent(new Event('update'))
      } else {
        offerUndo(await deleteBook(book.library, book.id))
      }
      dialog.close()
    } catch (reason) {
      error.textContent = storageError(reason)
      error.hidden = false
      submit.disabled = false
      cancel.disabled = false
    }
  })
  dialog.showModal()
  if (isRename) {
    input.focus()
    input.select()
  } else {
    cancel.focus()
  }
}

// Covers stay the same for a book across visits because the variant comes from its id.
function coverVariant(id: string) {
  let sum = 0
  for (const char of id) sum = (sum * 31 + char.charCodeAt(0)) >>> 0
  return sum % 4
}

/** Lets the writer pick a cover image; the file is kept exactly as chosen. */
function chooseCover(root: HTMLElement, book: Book, report: (message: string) => void) {
  const input = element('input')
  input.type = 'file'
  input.accept = 'image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp'
  input.hidden = true
  input.addEventListener('change', async () => {
    const image = input.files?.[0]
    input.remove()
    if (!image) return
    try {
      await setCover(book.library, book.id, image)
    } catch (error) {
      report(storageError(error))
    }
  })
  input.addEventListener('cancel', () => input.remove())
  root.append(input)
  input.click()
}

/** The same cover the library draws: the chosen picture, or the coloured default with the title. */
function bookCover(book: Book, covers: string[]) {
  const image = coverOf(book)
  const cover = element('span', image ? 'book-cover book-cover-image' : `book-cover cover-${coverVariant(book.id)}`)
  if (image) {
    const url = URL.createObjectURL(image)
    covers.push(url)
    const picture = element('img')
    picture.src = url
    picture.alt = ''
    picture.decoding = 'async'
    cover.append(picture)
  } else {
    const length = Array.from(book.title).length
    cover.append(element('strong', length > 14 ? 'book-title book-title-long' : length > 6 ? 'book-title book-title-medium' : 'book-title', book.title))
  }
  return cover
}

function bookCard(root: HTMLElement, book: Book, covers: string[], report: (message: string) => void, target?: WritingTarget) {
  const row = element('li', 'book-card mode-' + book.library)
  const open = element('a', 'book-link')
  open.href = entryPath(book, target)
  open.setAttribute('aria-label', t('shelf.view', [book.title]))
  open.title = book.title
  const image = coverOf(book)
  open.append(bookCover(book, covers))

  // Opens this work read-only beside the version written last, or in a reading window of its own.
  const beside = async (placement: OpenPlacement | 'window') => {
    try {
      const catalog = await readCatalog()
      const work = catalog.find((item) => item.book.library === book.library && item.book.id === book.id)
      const source = work && defaultSource(work, (edition) => lastChapter(edition))
      if (!source) { showNotice(t('compare.nothingToOpen')); return }
      if (placement === 'window') { openWindow(source); return }
      const target = lastEdition()
      const written = target && catalog.some((item) => item.editions.some((edition) => edition.library === target.library && edition.bookId === target.bookId && edition.id === target.id))
      if (!target || !written) { showNotice(t('compare.noEdition')); return }
      requestOpen(source, placement)
      location.hash = bookPath(target.library, target.bookId, target.id)
    } catch (error) { report(storageError(error)) }
  }
  const actions = (): MenuItem[] => [
    { label: t('shelf.openWork'), icon: 'book', action: () => { location.hash = open.hash } },
    ...(lastEdition() ? [
      { label: t('compare.openRight'), icon: 'splitRight' as const, action: () => { void beside('right') } },
      { label: t('compare.openBelow'), icon: 'splitDown' as const, action: () => { void beside('bottom') } },
    ] : []),
    ...(canOpenWindow() ? [{ label: t('compare.openWindow'), icon: 'window' as const, action: () => { void beside('window') } }] : []),
    { label: t('project.export'), icon: 'download', action: () => showProjectExport({ library: book.library, id: book.id }, book.title) },
    { label: t('shelf.rename'), icon: 'edit', action: () => manageBook(root, book, 'rename') },
    { label: t('work.edit'), icon: 'edit', action: () => showWorkInformation(book) },
    { label: t('shelf.changeCover'), icon: 'image', action: () => chooseCover(root, book, report) },
    ...(image ? [{ label: t('shelf.defaultCover'), icon: 'undo' as const, action: () => {
      setCover(book.library, book.id, null).catch((error) => report(storageError(error)))
    } }] : []),
    { label: t('archive.archive'), icon: 'archive', action: async () => {
      try {
        await setArchived(book.library, book.id, true)
        offerArchiveUndo(book.title, () => setArchived(book.library, book.id, false))
      } catch (error) {
        report(storageError(error))
      }
    } },
    { label: t('shelf.delete'), icon: 'trash', danger: true, action: () => manageBook(root, book, 'delete') },
  ]
  const menuLabel = t('shelf.actionsFor', [book.title])

  const meta = element('div', 'book-meta')
  const name = element('a', 'book-name', book.title)
  name.href = open.href
  name.tabIndex = -1
  name.title = book.title
  const more = button('', 'book-menu-toggle', 'chevron')
  more.setAttribute('aria-label', menuLabel)
  more.setAttribute('aria-haspopup', 'menu')
  more.setAttribute('aria-expanded', 'false')
  more.addEventListener('click', () => openMenu(actions(), more, menuLabel, more))
  meta.append(name, more)
  const details = book.library === 'reference'
    ? element('span', 'file-details', t('continuation.continuationProject')) : fileDetails(book)

  // A right click, or the context menu key on the cover, opens the same actions.
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    const point = event.button === -1 || (!event.clientX && !event.clientY)
      ? (() => { const box = more.getBoundingClientRect(); return { x: box.left, y: box.bottom } })()
      : { x: event.clientX, y: event.clientY }
    // A context menu opened on the cover returns there. The separate menu
    // button still owns aria-expanded and follows the cover in tab order.
    const source = event.target instanceof Element ? event.target.closest<HTMLElement>('a, button') : null
    openMenu(actions(), point, menuLabel, more, source && source.tabIndex >= 0 ? source : open)
  })
  row.append(open, meta, typeBadge(book.library), details)
  addWritingLinks(row, book, target)
  return row
}

export function renderShelf(root: HTMLElement, signal: AbortSignal) {
  const panel = element('section', 'shelf-page')
  const header = element('div', 'page-heading')
  const actions = element('div', 'shelf-actions')
  const { choose, input, progress } = bookImport(() => chooseWorkType(t('writing.importType'), signal),
    t('writing.import'), () => changes.dispatchEvent(new Event('update')))
  choose.className = 'button button-quiet'
  const create = createButton(root, signal)
  actions.append(create, choose, input)
  header.append(element('h1', '', t('navigation.writing')), actions)
  const toolbar = element('div', 'writing-toolbar')
  const filters = element('div', 'segment-switch')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', t('writing.filter'))
  for (const id of ['all', ...libraryIds] as const) {
    const toggle = button(id === 'all' ? t('writing.filterAll') : workType(id), 'segment')
    toggle.dataset.filter = id
    toggle.onclick = () => { writingFilter.set(id); paint() }
    filters.append(toggle)
  }
  const search = element('input', 'title-input')
  search.type = 'search'
  search.placeholder = t('writing.search')
  search.setAttribute('aria-label', search.placeholder)
  search.oninput = () => paint()
  const sort = element('select', 'editor-select')
  sort.setAttribute('aria-label', t('writing.sort'))
  for (const value of ['added', 'opened', 'title'] as const) {
    const option = element('option', '', t('writing.sort.' + value))
    option.value = value
    sort.append(option)
  }
  sort.value = writingSort.get()
  sort.onchange = () => { writingSort.set(sort.value as ReturnType<typeof writingSort.get>); paint() }
  toolbar.append(filters, search, sort)
  const listHeader = element('div', 'list-heading')
  const count = element('span', 'list-count')
  listHeader.append(element('h2', '', t('shelf.allWorks')), count)
  const content = element('div', 'shelf-content')
  content.append(notice(t('shelf.loadingLocalLibrary')))
  panel.append(header, toolbar, progress, listHeader, content)
  root.append(panel)

  let requestNumber = 0
  // Only the first render animates in. Later refreshes swap the list quietly.
  let arriving = true
  // Cover images are shown through object URLs, released when the list is redrawn or the page left.
  const covers: string[] = []
  const releaseCovers = () => { for (const url of covers.splice(0)) URL.revokeObjectURL(url) }
  signal.addEventListener('abort', releaseCovers)
  const report = (message: string) => { content.prepend(notice(message, true)) }
  let works: Book[] = []
  let targets = new Map<Book, WritingTarget>()
  function paint() {
    const filter = writingFilter.get()
    for (const toggle of filters.querySelectorAll<HTMLElement>('[data-filter]')) {
      toggle.setAttribute('aria-pressed', String(toggle.dataset.filter === filter))
    }
    const query = search.value.trim().toLocaleLowerCase(locale)
    const books = works.filter((book) => (filter === 'all' || book.library === filter) && book.title.toLocaleLowerCase(locale).includes(query))
    const order = writingSort.get()
    const recent = recentWorks()
    const ranked = new Map(recent.map((work, index) => [work.library + work.bookId, index]))
    const opened = new Map(order === 'opened' ? books.map((book) => [book, lastOpened(book.library, book.id)]) : [])
    books.sort((a, b) => {
      if (order === 'title') return a.title.localeCompare(b.title, locale)
      if (order === 'opened') {
        const aRank = ranked.get(a.library + a.id) ?? recent.length
        const bRank = ranked.get(b.library + b.id) ?? recent.length
        const difference = aRank - bRank || opened.get(b)! - opened.get(a)!
        if (difference) return difference
      }
      return b.importedAt - a.importedAt || a.title.localeCompare(b.title, locale)
    })
    count.textContent = t('shelf.workS308', [books.length])
    releaseCovers()
    if (books.length) {
      const list = element('ul', 'book-list book-grid')
      list.setAttribute('aria-label', t('shelf.allWorks'))
      list.append(...books.map((book) => bookCard(root, book, covers, report, targets.get(book))))
      content.replaceChildren(arriving ? stagger(list) : list)
    } else {
      const empty = element('div', 'empty-shelf')
      empty.append(icon('book'), element('h3', '', query ? t('writing.noMatch') : filter === 'all' ? t('writing.empty') : libraries[filter].empty))
      content.replaceChildren(empty)
    }
    arriving = false
  }
  async function refresh() {
    const current = ++requestNumber
    try {
      const books = (await Promise.all(libraryIds.map(listShelf))).flat()
      if (signal.aborted || current !== requestNumber) return
      const next = await writingTargets(books)
      if (signal.aborted || current !== requestNumber) return
      works = books
      targets = next
      paint()
    } catch (error) {
      if (!signal.aborted && current === requestNumber) {
        count.textContent = ''
        content.replaceChildren(notice(storageError(error), true))
      }
    }
  }
  try {
    if (sessionStorage.getItem('new-world:new-novel') === '1') {
      sessionStorage.removeItem('new-world:new-novel')
      create.click()
    }
  } catch { /* The writing page remains accessible. */ }
  changes.addEventListener('update', () => void refresh(), { signal })
  window.addEventListener('focus', () => void refresh(), { signal })
  void refresh()
}
