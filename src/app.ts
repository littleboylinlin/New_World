import { introReady } from './intro'
import { writingFilter } from './navigation-preferences'
import { enqueueProject, mountProjectImports } from './projects/view'
import { mountTaskReminders } from './tasks/reminders'
import { t } from './i18n'
import { listEditions } from './documents/store'
import { writingResolver } from './documents/editor-prefs'
import { writingPath } from './documents/resume'
import { renderContinuation } from './continuation-view'
import { renderReader } from './reader-view'
import { warmWebEditor } from './web-load'
import { renderHome, renderShelf } from './shelf-view'
import { renderTrash } from './trash-view'
import { renderArchive } from './archive-view'
import { backUpToFolder, restoredNotice, startAutomaticBackups } from './backup-view'
import { mountNotes, notesPath } from './notes-view'
import { mountSidebar } from './sidebar'
import { openCaptureDialog } from './idea-capture'
import { addIdea, lastWork, recentBooks } from './ideas'
import { showNotice } from './undo'
import { mountSettingsView, parseSettingsCategory } from './settings-view'
import { mountAiDesktopHost } from './ai/desktop-host'
import { changeView } from './motion'
import { libraries } from './ui'
import { mountWindowControls } from './window-controls'
import { libraryChanges, storageError } from './library'
import { cleanupTrialLibraries } from './trial-library'
import type { LibraryId } from './library'
import { mountWebVersionCheck } from './web-version'
import { mountWebStorage } from './web-storage'
import { mountFolderAccess } from './web-folder'
import { takeTaskPosition } from './tasks/links'
import { takeStoryJump } from './ai/story-jump'
import { handleStoryWebRequests } from './ai/story-web-provider'
import { parseForeshadowingPath } from './foreshadowing/route'
import { renderForeshadowing } from './foreshadowing/view'

handleStoryWebRequests()

for (const node of document.querySelectorAll<HTMLElement>('[data-i18n]')) node.textContent = t(node.dataset.i18n!)
for (const node of document.querySelectorAll<HTMLElement>('[data-i18n-label]')) node.setAttribute('aria-label', t(node.dataset.i18nLabel!))
document.querySelector('meta[name="description"]')?.setAttribute('content', t('app.description'))

const main = document.querySelector<HTMLElement>('#main')!
const page = document.querySelector<HTMLElement>('#page')!
const sidebar = mountSidebar()
const { settingsEntry } = sidebar
let showNotes: ReturnType<typeof mountNotes> | undefined
const trashRoute = /^#\/trash\/?$/
// The desktop window has no system title bar. The app header takes its place and the page scrolls below it.
if (window.newWorldDesktop) {
  document.documentElement.classList.add('desktop')
  if (window.newWorldDesktop.platform === 'darwin') document.documentElement.classList.add('macos')
}
mountWindowControls()
let view: AbortController | undefined
let leaveGuard: (() => Promise<boolean>) | undefined
let activeHash = location.hash
let navigation = 0

const saveBeforeLeaving = async () => !leaveGuard || await leaveGuard()
if (window.newWorldDesktop) {
  window.newWorldDesktop.onCloseRequested(saveBeforeLeaving)
}
const settings = mountSettingsView(saveBeforeLeaving, (hash) => {
  if (location.hash !== hash) location.hash = hash
})

mountProjectImports(async () => !settings.isLocked() && await saveBeforeLeaving())

settingsEntry.addEventListener('click', (event) => {
  if (settings.isLocked()) { event.preventDefault(); return }
  const currentCategory = parseSettingsCategory(activeHash)
  if (currentCategory && currentCategory !== 'general') return
  if (currentCategory) event.preventDefault()
})

function render(moveFocus = false, taskPosition?: ReturnType<typeof takeTaskPosition>) {
  const { hash: readingHash, jump: storyJump } = takeStoryJump(activeHash)
  if (readingHash !== activeHash) {
    activeHash = readingHash
    history.replaceState(null, '', readingHash)
  }
  view?.abort()
  showNotes = undefined
  const scope = new AbortController()
  view = scope
  leaveGuard = undefined
  main.replaceChildren()
  main.classList.remove('mode-original', 'mode-reference', 'settings-main', 'home-main')
  const settingsCategory = parseSettingsCategory(activeHash)
  document.documentElement.classList.toggle('settings-open', Boolean(settingsCategory))
  const oldShelf = activeHash.match(/^#\/(original|reference)\/?$/)
  if (oldShelf) {
    writingFilter.set(oldShelf[1] as LibraryId)
    activeHash = '#/writing'
    history.replaceState(null, '', activeHash)
  }
  const match = activeHash.match(/^#\/(original|reference)(?:\/([0-9a-f-]{36})(?:\/([0-9a-f-]{36}|original)(?:\/chapter\/([0-9a-f-]{36}))?)?)?\/?$/)
  const chapterId = match?.[3] !== 'original' ? match?.[4] : undefined
  if (chapterId) {
    activeHash = activeHash.slice(0, activeHash.lastIndexOf('/chapter/'))
    history.replaceState(null, '', activeHash)
  }
  const foreshadowing = parseForeshadowingPath(activeHash)
  const notes = notesPath(activeHash)
  if (notes && notes !== activeHash) {
    activeHash = notes
    history.replaceState(null, '', notes)
  }
  let handledFocus = false
  let reading: Promise<void> | undefined
  if (settingsCategory) {
    sidebar.active('settings')
    const canonical = `#/settings/${settingsCategory}`
    if (activeHash !== canonical) {
      activeHash = canonical
      history.replaceState(null, '', canonical)
    }
    main.classList.add('settings-main')
    main.append(settings.element)
    handledFocus = settings.showCategory(settingsCategory, false)
  } else if (foreshadowing) {
    sidebar.active('writing', true)
    main.classList.add(`mode-${foreshadowing.work.library}`)
    renderForeshadowing(main, foreshadowing.work, foreshadowing.target, scope.signal, (guard) => {
      if (view === scope) leaveGuard = guard
    })
  } else if (match) {
    sidebar.active('writing', true)
    const library = match[1] as LibraryId
    main.classList.add(`mode-${library}`)
    document.title = `${libraries[library].name} · New World`
    if (library === 'reference' && match[2] && !match[3]) reading = renderContinuation(main, match[2], scope.signal)
    else if (match[2]) reading = renderReader(main, library, match[2], match[3] === 'original' ? undefined : match[3], scope.signal, (guard) => {
      if (view === scope) leaveGuard = guard
    }, storyJump, chapterId, taskPosition)
  } else if (/^#\/writing\/?$/.test(activeHash)) {
    sidebar.active('writing')
    document.title = t('navigation.writing') + ' · New World'
    renderShelf(main, scope.signal)
  } else if (notes) {
    sidebar.active('notes')
    document.title = t('navigation.notes') + ' · New World'
    showNotes = mountNotes(main, scope.signal)
    showNotes(notes)
  } else if (/^#\/archive\/?$/.test(activeHash)) {
    sidebar.active('archive')
    document.title = t('archive.pageTitle')
    renderArchive(main, view.signal)
  } else if (trashRoute.test(activeHash)) {
    sidebar.active('trash')
    document.title = t('main.trashNewWorld')
    renderTrash(main, view.signal)
  } else {
    sidebar.active('home')
    main.classList.add('home-main')
    document.title = t('main.newWorldNovelLibrary')
    renderHome(main, view.signal)
  }
  warmWebEditor(scope.signal, reading)
  if (moveFocus) {
    window.scrollTo(0, 0)
    page.scrollTo(0, 0)
    if (!handledFocus) main.focus({ preventScroll: true })
  }
}

document.querySelector('.skip-link')?.addEventListener('click', (event) => {
  event.preventDefault()
  const text = main.querySelector<HTMLElement>('.main-pane .novel-body[contenteditable="true"]')
  if (text?.getClientRects().length) text.focus()
  else main.focus()
})
window.addEventListener('hashchange', async () => {
  const target = location.hash
  const taskPosition = takeTaskPosition(target)
  const request = ++navigation
  if (target === activeHash) return
  const fromSettings = parseSettingsCategory(activeHash)
  const toSettings = parseSettingsCategory(target)
  if (fromSettings && settings.isLocked()) {
    history.replaceState(null, '', activeHash || '#/')
    return
  }
  if (fromSettings && toSettings) {
    const canonical = `#/settings/${toSettings}`
    if (target !== canonical) history.replaceState(null, '', canonical)
    activeHash = canonical
    settings.showCategory(toSettings, true)
    page.scrollTo(0, 0)
    return
  }
  const allowed = !leaveGuard || await leaveGuard()
  if (request !== navigation || location.hash !== target) return
  if (!allowed) {
    history.replaceState(null, '', activeHash || '#/')
    return
  }
  const notes = notesPath(target)
  if (showNotes && notes) {
    activeHash = notes
    if (target !== notes) history.replaceState(null, '', notes)
    showNotes(notes)
    page.scrollTo(0, 0)
    window.scrollTo(0, 0)
    return
  }
  const previous = activeHash
  if (!fromSettings && toSettings) settings.recordOrigin(previous)
  activeHash = target
  changeView(main, previous, target, () => render(true, taskPosition))
})
render()
void cleanupTrialLibraries()
const restored = restoredNotice()
if (restored && !parseSettingsCategory(activeHash)) main.prepend(restored)
mountAiDesktopHost()
mountWebVersionCheck(saveBeforeLeaving)
mountWebStorage()
void mountFolderAccess()
window.newWorldDesktop?.reportReady?.()
introReady()
startAutomaticBackups(saveBeforeLeaving)

// The tray menu lists the works opened last.
let lastRecentJson = ''
let recentRequest = 0
async function reportRecentWorks() {
  const desktop = window.newWorldDesktop
  if (!desktop?.setRecentWorks) return
  const turn = ++recentRequest
  try {
    const recent = (await recentBooks()).map(({ book }) => ({ title: book.title, hash: `#/${book.library}/${book.id}` }))
    if (turn !== recentRequest) return
    const serialized = JSON.stringify(recent)
    if (serialized === lastRecentJson) return
    lastRecentJson = serialized
    await desktop.setRecentWorks(recent)
  } catch { if (turn === recentRequest) lastRecentJson = '' }
}
libraryChanges.addEventListener('update', () => { void reportRecentWorks() })
window.addEventListener('new-world:work-opened', reportRecentWorks)
window.requestAnimationFrame(() => {
  mountTaskReminders()
  void reportRecentWorks()
})

// Both desktop menus store only a work address. Resolve it at click time
// so changing chapters doesn't require rebuilding the native tray.
let desktopCommand = 0
async function openFromDesktop(hash: string, command: number) {
  const recent = hash.match(/^#\/original\/([a-f0-9-]{36})$/i)
  if (!recent) { location.hash = hash; return }
  const current = navigation
  const from = location.hash
  const active = () => command === desktopCommand && current === navigation && from === location.hash
  try {
    const editions = await listEditions('original', recent[1])
    if (!active()) return
    const target = writingResolver()(editions)
    location.hash = target ? writingPath(target) : hash
  } catch (error) {
    if (active()) showNotice(storageError(error))
  }
}

// Commands from the tray and the desktop right-click menu.
window.newWorldDesktop?.onCommand?.((command) => {
  const turn = ++desktopCommand
  if (command.type === 'project') {
    void enqueueProject(async () => {
      const file = await window.newWorldDesktop!.readProject!(command.token)
      return new Blob([Uint8Array.from(file.bytes)])
    })
  } else if (command.type === 'open') void openFromDesktop(command.hash, turn)
  else if (command.type === 'ideas') location.hash = '#/notes/ideas'
  else if (command.type === 'new-novel') {
    try { sessionStorage.setItem('new-world:new-novel', '1') } catch { /* The library still opens. */ }
    if (location.hash === '#/writing') render()
    else location.hash = '#/writing'
  } else if (command.type === 'backup') {
    void backUpToFolder(saveBeforeLeaving).then((text) => showNotice(text), (error) => showNotice(storageError(error)))
  } else if (command.type === 'idea') {
    void addIdea(command.text, lastWork()).then(() => showNotice(t('ideas.savedSelection')), (error) => showNotice(storageError(error)))
  }
})

// The web version has no global shortcut, so the same keys work while the page has focus.
if (!window.newWorldDesktop) {
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey && event.code === 'KeyN' && !document.querySelector('dialog[open]')) {
      event.preventDefault()
      openCaptureDialog()
    }
  })
} else if (window.newWorldDesktop.platform !== 'darwin' && window.newWorldDesktop.toggleFullScreen) {
  document.addEventListener('keydown', (event) => {
    if (!event.isComposing && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && event.key === 'F11') {
      event.preventDefault()
      window.newWorldDesktop?.toggleFullScreen?.()
    }
  })
}
