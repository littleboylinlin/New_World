import { briefPanel, selectPassage } from './brief-panel'
import { locale, t } from '../i18n'
import { workLanguage } from '../work-language'
import { onWorkInformationSaved } from '../work-information-view'
import { openStoryAnalysis } from '../ai/story-analysis-view'
import { openStoryJump, storyJumpFor } from '../ai/story-jump'
import type { StoryJump } from '../ai/story-jump'
import { findStoryQuote } from '../ai/story-manuscript'
import { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment, Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { formDialog, nameField } from '../dialogs'
import { libraryChanges, readBook, storageError } from '../library'
import type { Book } from '../library'
import { bookPath, button, element, icon, nextPaint, progressNotice } from '../ui'
import type { IconName } from '../ui'
import { offerUndo, showNotice } from '../undo'
import { appearanceMenu } from '../appearance-view'
import { appearance, onAppearanceChange } from '../appearance'
import { listIdeas, setIdeaUsed } from '../ideas'
import type { Idea } from '../ideas'
import { openCaptureDialog } from '../idea-capture'
import { fixedPage } from '../shell/fixed-page'
import { closeAllPopovers, menuButton } from '../shell/popover'
import type { ShellMenuItem } from '../shell/popover'
import { priorityToolbar } from '../shell/toolbar'
import { announceEditorChapter, watchStoryChanges } from '../story-settings/changes'
import { openStorySettings } from '../story-settings/route'
import { listStoryCards } from '../story-settings/store'
import { storyCardApplies } from '../story-settings/model'
import type { StoryCard } from '../story-settings/model'
import { chapterForeshadowing } from '../foreshadowing/chapter-panel'
import { createTabs, createWorkbench } from '../shell/workbench'
import { showExportDialog } from './export-view'
import { cleanMarkup, inertMarkup, rasterData } from './markup'
import { chapterText, countText, wordCount } from './model'
import type { ChapterInput, ChapterRecord, DocumentContent, Edition } from './model'
import { checkDocument, documentExtensions } from './schema'
import { countChapterRevisions, saveAssistSnapshot } from './revisions'
import { aiAssist } from './ai-assist'
import { mountAiChat } from './ai-chat'
import { summarizeWeb } from './web-summary'
import { AiSuggestions } from './ai-suggest'
import { showRevisionsDialog } from './revisions-view'
import { highlightMatch, SearchHighlight } from './search'
import { mountFindPanel } from './find-panel'
import { canStartTyping } from './new-draft-focus'
import { chapterAutosave } from './chapter-autosave'
import { chapterDirectory } from './chapter-directory'
import { sideTabMenu } from './side-tab-menu'
import { selectionToolbar } from './selection-toolbar'
import { defaultSideWidth, lastChapter, readChapterPlace, readEditorPreferences, rememberWriting, saveChapterPlace, updateEditorPreferences } from './editor-prefs'
import { changeChapters, chapterSaves, chapterWordCounts, createEdition, deleteEdition, listEditions, readBundle, readChapter, readExportChapters, sameContent, saveChapter } from './store'
import { AnnotationDecorations, documentSurface } from '../annotations/document-surface'
import { readingAnnotations } from '../annotations/view'
import type { ReadingAnnotations } from '../annotations/view'
import './editor.css'
import { createLinkedTask } from '../tasks/dialog'
import type { TaskWorkLink } from '../tasks/model'
import { bindTaskEditor } from '../tasks/links'
import { hashDocumentContent } from '../confirm-state'
import { writingMotion } from './writing-motion'
import { DesktopSpelling } from './spelling'
import { applyPlace, measurePlace } from './place'
import { isWebPane, mountSplitEditor } from './split-editor'
import { canBrowse } from './web-pane'
import { keepFromWeb, linkedText } from './web-keep'
import { webTab } from './web-tab'
import { renderTasks } from '../tasks/view'
import type { SplitEditor } from './split-editor'
import type { SelectionTarget } from './selection-toolbar'
import { rememberEdition, takeOpenRequest } from './compare'
import type { ReferenceSource } from './compare'
import { startOpenDrag } from '../shell/drag-open'

export type RegisterLeave = (callback: () => Promise<boolean>) => void

/** The work around the version being edited: its name, and what its menu offers. */
export interface WorkContext {
  title: string
  menu: () => ShellMenuItem[]
  initialFocus?: () => boolean
  taskPosition?: TaskWorkLink['position']
}

interface ActiveEditionSession {
  library: string
  bookId: string
  editionId: string
  getChapterId: () => string
  isDirty: () => boolean
  reload: () => Promise<void>
}

const activeSessions = new Set<ActiveEditionSession>()

export function hasDirtyOpenChapter(library: string, bookId: string, editionId?: string, chapterId?: string): boolean {
  for (const session of activeSessions) {
    if (session.library !== library || session.bookId !== bookId) continue
    if (editionId && session.editionId !== editionId) continue
    if (chapterId && session.getChapterId() !== chapterId) continue
    if (session.isDirty()) return true
  }
  return false
}

export async function syncOpenEditionFromExternal(library: string, bookId: string, editionId?: string): Promise<void> {
  for (const session of Array.from(activeSessions)) {
    if (session.library !== library || session.bookId !== bookId) continue
    if (editionId && session.editionId !== editionId) continue
    if (!session.isDirty()) {
      await session.reload()
    }
  }
}

const textTools = ['heading', 'bold', 'italic', 'underline', 'lists', 'quote', 'more-format'] as const
const insertTools = ['image', 'rule'] as const
const noteTools = ['note-add', 'note-list', 'note-display'] as const

/** Chapters this long take the browser noticeable time to lay out (about 60 000 characters). */
const isLongChapter = (record: ChapterRecord) => JSON.stringify(record.content).length > 120_000

export async function renderEdition(
  host: HTMLElement, root: HTMLElement, book: Book, initial: Edition, signal: AbortSignal, registerLeave: RegisterLeave,
  work: WorkContext = { title: book.title, menu: () => [] }, storyJump?: StoryJump, targetChapterId?: string,
) {
  let edition = initial
  const targetExists = targetChapterId && edition.chapters.some(({ id }) => id === targetChapterId)
  const remembered = (targetExists ? targetChapterId : storyJump?.chapterId) ?? lastChapter(edition)
  let chapter = await readChapter(edition, edition.chapters.some(({ id }) => id === remembered) ? remembered : edition.chapters[0].id)
  signal.throwIfAborted()
  let editor!: Editor
  let language = workLanguage(book.metadata) ?? locale
  onWorkInformationSaved(book, signal, (current) => {
    language = workLanguage(current.metadata) ?? locale
    if (editor && !editor.isDestroyed) editor.view.dom.lang = language
  })
  let caret: ReturnType<typeof writingMotion> | undefined
  let annotations: ReadingAnnotations | undefined
  let editing = true
  let change = 0
  let saved = 0
  let pending: Promise<boolean> | undefined
  let selectionRequest = 0
  let contentsTimer: number | undefined
  let formatFrame = 0
  let placeTimer = 0
  let currentWords = 0
  let countedChange = 0
  let historyTotal = 0
  // Word counts of the other chapters are read once. The open chapter is counted as it changes.
  let words: Map<string, number> | undefined
  let wordLabels = new Map<string, HTMLElement>()
  const number = (value: number) => value.toLocaleString('zh-CN')
  const preferences = readEditorPreferences()
  const coarse = matchMedia('(hover: none) and (pointer: coarse)')

  fixedPage(root, signal)

  // ——— Toolbar ———
  const workspace = element('section', 'edition-workspace editor-shell')
  const top = element('header', 'editor-toolbar')
  const row = element('div', 'toolbar-row')
  row.setAttribute('role', 'toolbar')
  row.setAttribute('aria-label', t('editor.toolbar'))
  const findHost = element('section', 'toolbar-find')
  const strip = element('div')
  top.append(row, findHost, strip)
  const bar = priorityToolbar(row)

  function tool(label: string, symbol: IconName | { glyph: string; className: string }, invoke: () => void, shortcut?: string, className = '') {
    const node = button('', `format-button ${className}`.trim())
    if (typeof symbol === 'string') node.append(icon(symbol))
    else node.append(element('span', `format-glyph ${symbol.className}`, symbol.glyph))
    node.setAttribute('aria-label', label)
    node.title = shortcut ? `${label}（${shortcut}）` : label
    node.addEventListener('mousedown', (event) => event.preventDefault())
    node.addEventListener('click', invoke)
    return node
  }
  function dropdown(label: string, symbol: IconName, className: string) {
    const node = button('', `format-button format-dropdown ${className}`)
    node.append(icon(symbol), element('span', 'dropdown-caret', '▾'))
    node.setAttribute('aria-label', label)
    node.title = label
    return node
  }
  const divider = (group: string) => bar.divider(group, element('span', 'format-divider'))

  const navToggle = tool(t('editor.chapterList'), 'sidebar', () => wb.start!.toggle(), undefined, 'nav-toggle')
  navToggle.setAttribute('aria-controls', `chapter-panel-${edition.id}`)

  const title = element('div', 'toolbar-title')
  const names = element('div', 'toolbar-names')
  const workName = button('', 'toolbar-name work-name')
  workName.append(element('span', 'toolbar-name-text', work.title))
  workName.title = t('editor.workMenu', [work.title])
  workName.setAttribute('aria-label', t('editor.workMenu', [work.title]))
  const nameSeparator = element('span', 'toolbar-name-separator', '/')
  nameSeparator.setAttribute('aria-hidden', 'true')
  const chapterName = button('', 'toolbar-name chapter-name')
  const chapterTitle = element('span', 'toolbar-name-text')
  const chapterCaret = element('span', 'dropdown-caret', '▾')
  chapterName.append(chapterTitle, chapterCaret)
  // The row may keep its dimensions when text grows. This glyph scales without changing as we type.
  bar.observeSize(chapterCaret)
  names.append(workName, nameSeparator, chapterName)
  const statusLine = element('div', 'toolbar-status')
  const status = element('span', 'save-status')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-atomic', 'true')
  status.setAttribute('aria-label', t('editor.saveStateLabel'))
  const saveLabels = {
    saved: t('editor.saved'), unsaved: t('editor.unsaved'), saving: t('editor.saving'),
    failed: t('editor.unsavedFailed'), waiting: t('editor.saveAfterTypingFinishes'), loading: t('editor.openingLongChapter'),
  }
  function setSaveState(state: keyof typeof saveLabels) {
    if (status.dataset.state === state) return
    status.dataset.state = state
    status.textContent = saveLabels[state]
  }
  setSaveState('saved')
  status.title = 'Ctrl / ⌘ + S'
  const count = element('span', 'word-count')
  count.title = t('editor.countRule')
  statusLine.append(status, count)
  title.append(names, statusLine)
  const readOnlyNote = element('span', 'reference-status', t('compare.readOnly'))
  readOnlyNote.hidden = true
  statusLine.append(readOnlyNote)
  const workItems = (): ShellMenuItem[] => [...splitEditor.compareMenu(), { separator: true, label: '' }, ...work.menu()]
  // With a reference pane focused, the names and their menus follow that pane.
  menuButton(workName, work.title, () => {
    const reference = splitEditor.focusedReference()
    if (reference) return [...splitEditor.paneMenu(reference), { separator: true, label: '' }, ...splitEditor.compareMenu()]
    return workItems()
  })
  menuButton(chapterName, t('editor.chapterList'), () => {
    const reference = splitEditor.focusedReference()
    if (reference) {
      const source = reference.source()
      return reference.chapters().map(({ id, title: name }, index) => ({
        label: `${String(index + 1).padStart(2, '0')}  ${name}`, checked: source.kind === 'chapter' && id === source.chapterId, radio: true,
        action: () => { void reference.switchChapter(id) },
      }))
    }
    return edition.chapters.map(({ id, title: name }, index) => ({
      label: `${String(index + 1).padStart(2, '0')}  ${name}`, checked: id === chapter.id, radio: true,
      action: () => { void switchChapter(id) },
    }))
  }, 'chapter-menu')

  const history = element('div', 'toolbar-group')
  const undo = tool(t('editor.undo'), 'undo', () => editor.chain().focus().undo().run(), 'Ctrl / ⌘ + Z')
  const redo = tool(t('editor.redo'), 'redo', () => editor.chain().focus().redo().run(), 'Ctrl / ⌘ + Shift + Z')
  history.append(bar.add({ id: 'undo', node: undo, priority: 95, group: 'history', menu: () => [{ label: t('editor.undo'), icon: 'undo', disabled: undo.disabled, action: () => undo.click() }] }),
    bar.add({ id: 'redo', node: redo, priority: 94, group: 'history', menu: () => [{ label: t('editor.redo'), icon: 'redo', disabled: redo.disabled, action: () => redo.click() }] }))

  const heading = element('select', 'editor-select')
  heading.setAttribute('aria-label', t('editor.paragraphStyle'))
  const headingLabels = [t('editor.paragraph'), t('editor.heading1'), t('editor.heading2'), t('editor.heading3'), t('editor.heading4'), t('editor.heading5'), t('editor.heading6')]
  for (const [value, label] of headingLabels.entries()) {
    const option = element('option', '', label)
    option.value = String(value)
    heading.append(option)
  }
  const setHeading = (level: number) => {
    if (splitEditor.focusedReference()) return
    const command = editor.chain().focus()
    if (!level) command.setParagraph().run()
    else command.setHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 }).run()
  }
  heading.addEventListener('change', () => setHeading(Number(heading.value)))

  const markControls: { node: HTMLButtonElement; active: string | (() => boolean) }[] = []
  const pressed = (node: HTMLButtonElement, active: string | (() => boolean)) => { markControls.push({ node, active }); return node }
  const bold = pressed(tool(t('editor.bold'), { glyph: 'B', className: 'format-bold' }, () => editor.chain().focus().toggleBold().run(), 'Ctrl / ⌘ + B'), 'bold')
  const italic = pressed(tool(t('editor.italic'), { glyph: 'I', className: 'format-italic' }, () => editor.chain().focus().toggleItalic().run(), 'Ctrl / ⌘ + I'), 'italic')
  const underline = pressed(tool(t('editor.underline'), { glyph: 'U', className: 'format-underline' }, () => editor.chain().focus().toggleUnderline().run(), 'Ctrl / ⌘ + U'), 'underline')
  const listItems = (): ShellMenuItem[] => [
    { label: t('editor.bulletedList'), icon: 'list', hint: 'Ctrl/⌘ ⇧ 8', checked: editor.isActive('bulletList'), action: () => editor.chain().focus().toggleBulletList().run() },
    { label: t('editor.numberedList'), icon: 'ordered', hint: 'Ctrl/⌘ ⇧ 7', checked: editor.isActive('orderedList'), action: () => editor.chain().focus().toggleOrderedList().run() },
  ]
  const lists = pressed(dropdown(t('editor.lists'), 'list', 'list-menu'), () => editor.isActive('bulletList') || editor.isActive('orderedList'))
  menuButton(lists, t('editor.lists'), listItems)
  const quote = pressed(tool(t('editor.blockQuote'), 'quote', () => editor.chain().focus().toggleBlockquote().run(), 'Ctrl / ⌘ + Shift + B'), 'blockquote')
  const moreFormatItems = (): ShellMenuItem[] => [
    { label: t('editor.strikethrough'), icon: 'strike', hint: 'Ctrl/⌘ ⇧ S', checked: editor.isActive('strike'), action: () => editor.chain().focus().toggleStrike().run() },
    { label: t('editor.inlineCode'), icon: 'code', hint: 'Ctrl/⌘ E', checked: editor.isActive('code'), action: () => editor.chain().focus().toggleCode().run() },
    { label: t('editor.codeBlock'), icon: 'codeBlock', hint: 'Ctrl/⌘ ⌥ C', checked: editor.isActive('codeBlock'), action: () => editor.chain().focus().toggleCodeBlock().run() },
  ]
  const moreFormat = pressed(dropdown(t('editor.moreFormatting'), 'format', 'more-format'), () => editor.isActive('strike') || editor.isActive('code') || editor.isActive('codeBlock'))
  menuButton(moreFormat, t('editor.moreFormatting'), moreFormatItems)

  const textGroup = element('div', 'toolbar-group toolbar-text')
  textGroup.setAttribute('role', 'group')
  textGroup.setAttribute('aria-label', t('editor.textFormatting'))
  const check = (label: string, iconName: IconName | undefined, active: () => boolean, invoke: () => void): ShellMenuItem => ({ label, icon: iconName, checked: active(), action: invoke })
  textGroup.append(
    divider('text'),
    bar.add({ id: 'heading', node: heading, priority: 70, group: 'text', menu: () => [{ label: t('editor.paragraphStyle'), icon: 'format', children: () => headingLabels.map((label, level) => ({ label, radio: true, checked: heading.value === String(level), action: () => setHeading(level) })) }] }),
    bar.add({ id: 'bold', node: bold, priority: 80, group: 'text', menu: () => [check(t('editor.bold'), undefined, () => editor.isActive('bold'), () => bold.click())] }),
    bar.add({ id: 'italic', node: italic, priority: 79, group: 'text', menu: () => [check(t('editor.italic'), undefined, () => editor.isActive('italic'), () => italic.click())] }),
    bar.add({ id: 'underline', node: underline, priority: 60, group: 'text', menu: () => [check(t('editor.underline'), undefined, () => editor.isActive('underline'), () => underline.click())] }),
    bar.add({ id: 'lists', node: lists, priority: 62, group: 'text', menu: () => [{ label: t('editor.lists'), icon: 'list', children: listItems }] }),
    bar.add({ id: 'quote', node: quote, priority: 55, group: 'text', menu: () => [check(t('editor.blockQuote'), 'quote', () => editor.isActive('blockquote'), () => quote.click())] }),
    bar.add({ id: 'more-format', node: moreFormat, priority: 52, group: 'text', menu: () => [{ label: t('editor.moreFormatting'), icon: 'format', children: moreFormatItems }] }),
  )

  const imageInput = element('input')
  imageInput.type = 'file'
  imageInput.accept = 'image/png,image/jpeg,image/gif,image/webp'
  imageInput.hidden = true
  imageInput.setAttribute('aria-label', t('editor.chooseAnImage'))
  let imageTarget: Editor | undefined
  const image = tool(t('docxExport.illustration'), 'image', () => { imageTarget = editor; imageInput.click() })
  const rule = tool(t('editor.horizontalRule'), 'rule', () => editor.chain().focus().setHorizontalRule().run())
  const insertGroup = element('div', 'toolbar-group toolbar-insert')
  insertGroup.setAttribute('role', 'group')
  insertGroup.setAttribute('aria-label', t('editor.insert'))
  insertGroup.append(
    divider('insert'),
    bar.add({ id: 'image', node: image, priority: 50, group: 'insert', menu: () => [{ label: t('docxExport.illustration'), icon: 'image', action: () => image.click() }] }),
    bar.add({ id: 'rule', node: rule, priority: 45, group: 'insert', menu: () => [{ label: t('editor.horizontalRule'), icon: 'rule', action: () => rule.click() }] }),
    imageInput,
  )
  imageInput.addEventListener('change', async () => {
    const target = imageTarget
    imageTarget = undefined
    const file = imageInput.files?.[0]
    imageInput.value = ''
    if (!file) return
    try {
      const src = await rasterData(file)
      if (!src) throw new Error(t('editor.chooseAPngJpegGifOrWebpImage'))
      if (target === editor && editing && !signal.aborted) editor.chain().focus().setImage({ src, alt: file.name.slice(0, 255) }).run()
    } catch (cause) { report(cause) }
  })

  // In reading mode the text and insert tools give way to the reading notes.
  const addNote = () => { if (!annotations?.addFromSelection()) showNotice(t('editor.selectTextToNote')) }
  const noteAdd = tool(t('editor.newNote'), 'note', addNote)
  noteAdd.classList.add('format-labelled')
  noteAdd.append(element('span', 'format-label', t('editor.newNote')))
  const noteList = tool(t('editor.noteList'), 'panel', () => openSide('notes'))
  const noteDisplayItems = (): ShellMenuItem[] => [
    { label: t('annotations.allinline'), action: () => annotations?.setAllDisplay('inline') },
    { label: t('annotations.allmark'), action: () => annotations?.setAllDisplay('mark') },
  ]
  const noteDisplay = dropdown(t('editor.noteDisplay'), 'note', 'note-display')
  menuButton(noteDisplay, t('editor.noteDisplay'), noteDisplayItems)
  const noteGroup = element('div', 'toolbar-group toolbar-notes')
  noteGroup.setAttribute('role', 'group')
  noteGroup.setAttribute('aria-label', t('annotations.title'))
  noteGroup.append(
    divider('notes'),
    bar.add({ id: 'note-add', node: noteAdd, priority: 78, group: 'notes', menu: () => [{ label: t('editor.newNote'), icon: 'note', action: addNote }] }),
    bar.add({ id: 'note-list', node: noteList, priority: 60, group: 'notes', menu: () => [{ label: t('editor.noteList'), icon: 'panel', action: () => openSide('notes') }] }),
    bar.add({ id: 'note-display', node: noteDisplay, priority: 50, group: 'notes', menu: () => [{ label: t('editor.noteDisplay'), icon: 'note', children: noteDisplayItems }] }),
  )

  const findButton = tool(t('editor.findReplace'), 'search', () => {}, 'Ctrl / ⌘ + F', 'find-toggle')
  const aa = appearanceMenu()
  const aaToggle = aa.querySelector<HTMLButtonElement>('.appearance-toggle')!
  const focusButton = tool(t('editor.focusMode'), 'focus', () => setFocus(!focused), 'Esc', 'focus-toggle')
  focusButton.setAttribute('aria-pressed', 'false')
  const sideButton = tool(t('editor.sidePanel'), 'panel', () => wb.end!.toggle(), undefined, 'side-toggle')
  sideButton.setAttribute('aria-controls', `side-panel-${edition.id}`)
  const ideasCount = element('span', 'trash-count side-count ideas-count')
  sideButton.append(ideasCount)
  const moreButton = tool(t('editor.moreActions'), 'more', () => {}, undefined, 'more-toggle')
  const storyWork = { library: edition.library, bookId: edition.bookId }
  const openSettings = () => { void openStorySettings(storyWork, { editionId: edition.id, chapterId: chapter.id }).catch(report) }
  const storyButton = tool(t('story.entry'), 'cards', openSettings, undefined, 'story-toggle')
  const storyCount = element('span', 'trash-count')
  storyCount.setAttribute('aria-hidden', 'true')
  storyButton.append(element('span', '', t('story.entry')), ' ', storyCount)
  let storyCards: StoryCard[] = []
  let storyRequest = 0
  const right = element('div', 'toolbar-group toolbar-end')
  right.append(
    bar.add({ id: 'story', node: storyButton, priority: 64,
      menu: () => [{ label: t('story.entry'), icon: 'cards', hint: storyCount.textContent || undefined, action: openSettings }] }),
    bar.add({ id: 'find', node: findButton, priority: 88, menu: () => [{ label: t('editor.findReplace'), icon: 'search', hint: 'Ctrl/⌘ F', action: () => find.open() }] }),
    bar.add({ id: 'appearance', node: aa, priority: 66, menu: () => [{ label: t('appearance.title'), icon: 'appearance', action: () => aa.openPanel(moreButton) }] }),
    bar.add({ id: 'focus', node: focusButton, priority: 40, menu: () => [{ label: t('editor.focusMode'), icon: 'focus', checked: focused, action: () => setFocus(!focused) }] }),
    bar.add({ id: 'side', node: sideButton, priority: 72, menu: () => [{ label: t('editor.sidePanel'), icon: 'panel', checked: wb.end!.isOpen(), action: () => wb.end!.toggle() }] }),
    moreButton,
  )
  row.append(navToggle, title, history, textGroup, insertGroup, noteGroup, right)

  // ——— Messages under the toolbar ———
  const notices = element('div', 'editor-notices')
  const error = element('p', 'notice notice-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const saveActions = element('div', 'save-failure-actions')
  saveActions.hidden = true
  const retrySave = button(t('editor.retrySave'), 'button button-primary button-small', 'reload')
  const exportChapter = button(t('editor.exportThisChapter'), 'button button-small', 'download')
  const recover = button(t('editor.discardUnsavedChangesInThisChapter'), 'button button-quiet button-small save-failure-discard')
  saveActions.append(retrySave, exportChapter, recover)
  const information = element('details', 'conversion-info')
  information.append(element('summary', '', t('editor.viewConversionNotes')))
  const details = element('ul')
  for (const note of edition.notes) details.append(element('li', '', note))
  information.append(details)
  information.hidden = true
  notices.append(error, saveActions, information)

  // ——— Body: chapter list, text, side panel ———
  // On very wide windows both panels start a little wider; a width the writer dragged to is kept.
  const roomy = innerWidth >= 2200
  const wb = createWorkbench({
    signal,
    start: {
      label: t('editor.chapterList'), width: roomy ? 300 : 264, minWidth: 220, maxWidth: 320, inlineFrom: 720,
      openWhenInline: () => readEditorPreferences().navOpen !== false,
      onToggle: (open, byUser) => {
        if (open && wb?.start?.mode() === 'overlay') splitEditor?.closeDrawer()
        navToggle.setAttribute('aria-expanded', String(open))
        navToggle.setAttribute('aria-pressed', String(open))
        if (byUser) updateEditorPreferences({ navOpen: open })
      },
    },
    end: {
      label: t('editor.sidePanel'), width: roomy && preferences.sideWidth === defaultSideWidth ? 380 : preferences.sideWidth, minWidth: 260, maxWidth: 560, inlineFrom: 1000, resizable: true,
      openWhenInline: () => readEditorPreferences().sideOpen !== false,
      onToggle: (open, byUser) => {
        if (open && wb?.end?.mode() === 'overlay') splitEditor?.closeDrawer()
        sideButton.setAttribute('aria-expanded', String(open))
        sideButton.setAttribute('aria-pressed', String(open))
        if (byUser) updateEditorPreferences({ sideOpen: open })
        if (open) tabs.refresh()
      },
      onResize: (width) => updateEditorPreferences({ sideWidth: width }),
    },
  })
  wb.start!.element.id = `chapter-panel-${edition.id}`
  wb.end!.element.id = `side-panel-${edition.id}`

  const navigation = element('div', 'chapter-navigation')
  const navHead = element('div', 'chapter-nav-head')
  const navLabel = element('h2', 'chapter-nav-title', t('editor.chapterList'))
  const total = element('span', 'word-total')
  total.hidden = true
  navHead.append(navLabel, total)
  const chapterList = element('ol', 'chapter-list')
  chapterList.setAttribute('aria-label', t('content.chapters'))
  const live = element('p', 'visually-hidden')
  live.setAttribute('aria-live', 'polite')
  const add = button(t('editor.newChapter'), 'chapter-add', 'plus')
  const outline = element('nav', 'chapter-outline')
  outline.setAttribute('aria-label', t('editor.sectionsInThisChapter'))
  const brief = briefPanel({
    signal, editor: () => editor, edition: () => edition, savedChapter: () => chapter,
    select: switchChapter, closeDrawer: () => { if (wb.start!.mode() === 'overlay') wb.start!.setOpen(false) },
  })
  navigation.append(navHead, brief.host, chapterList, add, outline, live)
  wb.start!.body.append(navigation)

  const scroller = element('div', 'editor-scroll')
  const paper = element('div', 'editor-paper')
  const desktopSpelling = Boolean(window.newWorldDesktop?.checkSpellingWords)
  // The text inherits spell checking from here; the rest of the page never checks spelling.
  paper.spellcheck = !desktopSpelling && appearance().spellcheck
  scroller.append(paper)
  const mainPaneNode = element('section', 'main-pane')
  mainPaneNode.setAttribute('aria-label', t('editor.chapterText'))
  mainPaneNode.append(scroller)
  let toolbarReady = false
  const splitEditor: SplitEditor = mountSplitEditor({
    host: wb.main, main: mainPaneNode, signal,
    edition: () => edition, chapterId: () => chapter.id,
    switchMain: (id) => switchChapter(id),
    onFocusChange: () => paintTarget(),
    beforeOpen: () => {
      for (const panel of [wb.start!, wb.end!]) if (panel.mode() === 'overlay' && panel.isOpen()) panel.setOpen(false)
    },
    onReferenceChange: (pane) => {
      if (!toolbarReady || pane !== splitEditor.focusedReference()) return
      find.chapterMounted()
      paintTarget()
    },
    onKeep: (kind, entry) => keepFromWeb(kind, entry, { library: edition.library, bookId: edition.bookId, title: book.title }),
    onSummarize: (entry) => { void summarizeWeb(entry, { library: edition.library, bookId: edition.bookId, title: book.title }) },
  })
  right.insertBefore(bar.add({ id: 'compare', node: splitEditor.toggle, priority: 73, menu: () => [{ label: t('compare.drawer'), icon: 'compare', action: () => splitEditor.toggle.click() }] }), sideButton)

  const chat = mountAiChat({
    work: storyWork, source: bookContextSource, editing: () => editing, insert: insertChatAtCaret,
    close: () => {
      wb.end!.setOpen(false, true)
      const trigger = sideButton.offsetParent ? sideButton : moreButton
      trigger.focus({ preventScroll: true })
    }, signal,
  })
  const linkedForeshadowing = chapterForeshadowing(storyWork,
    () => ({ editionId: edition.id, chapterId: chapter.id, title: chapterInfo().title }), signal)
  const tabs = createTabs(t('editor.sidePanel'), (id) => {
    updateEditorPreferences({ sideTab: id })
    if (id === 'chat') void chat.open()
    if (id === 'foreshadowing') void linkedForeshadowing.refresh()
  })
  tabs.element.classList.add('editor-side-tabs')
  const ideasPanel = element('section', 'ideas-panel')
  ideasPanel.setAttribute('aria-label', t('ideas.forWork'))
  const notesPanel = element('section', 'notes-panel')
  const notesHint = element('p', 'dialog-help notes-hint', t('editor.notesInReadingMode'))
  const annotationTools = element('div', 'notes-host')
  notesPanel.append(notesHint, annotationTools)
  // ——— 灵感与待办: the work's ideas and its tasks, one at a time ———
  const ideasTasks = element('section', 'ideas-tasks-panel')
  ideasTasks.setAttribute('aria-label', t('editor.ideasAndTasks'))
  const parts = createTabs(t('editor.ideasAndTasks'), (id) => updateEditorPreferences({ ideasPart: id === 'tasks' ? 'tasks' : 'ideas' }))
  parts.element.classList.add('shell-tabs-segmented')
  const tasksPanel = element('section', 'side-tasks-panel')
  tasksPanel.setAttribute('aria-label', t('editor.tasksForWork'))
  parts.add({ id: 'ideas', label: t('ideas.title'), panel: ideasPanel })
  parts.add({ id: 'tasks', label: t('editor.tasksPart'), panel: tasksPanel })
  parts.select(preferences.ideasPart)
  ideasTasks.append(parts.element)

  // This work's tasks (the chapter's first), or every task: the tasks page's own list, rows and dialogs.
  const scope = element('div', 'task-scope')
  scope.setAttribute('role', 'group')
  scope.setAttribute('aria-label', t('editor.taskScope'))
  const scopeButtons = (['work', 'all'] as const).map((value) => {
    const choice = button(value === 'work' ? t('editor.taskScopeWork') : t('editor.taskScopeAll'), 'task-scope-button')
    choice.dataset.scope = value
    choice.addEventListener('click', () => setTaskScope(value))
    return choice
  })
  scope.append(...scopeButtons)
  const tasksHost = element('div', 'side-tasks-host')
  tasksPanel.append(scope, tasksHost)
  let taskScope = preferences.taskScope
  let openTasks = 0
  let ideas: Idea[] = []
  const workTasks = `work/${edition.library}/${edition.bookId}`
  const sideTasks = renderTasks(tasksHost, signal, taskScope === 'all' ? 'all' : workTasks, {
    link: () => ({ library: edition.library, bookId: edition.bookId, title: book.title }),
    chapter: () => ({ editionId: edition.id, chapterId: chapter.id }),
    onCount: (open) => { openTasks = open; paintCounts() },
  })
  function setTaskScope(value: 'work' | 'all') {
    taskScope = value
    updateEditorPreferences({ taskScope: value })
    for (const choice of scopeButtons) choice.setAttribute('aria-pressed', String(choice.dataset.scope === value))
    sideTasks.setRoute(value === 'all' ? 'all' : workTasks)
  }
  setTaskScope(taskScope)
  /** Shows the tasks half of the tab, for a task just made from the chapter or a selection. */
  function showTasks() {
    parts.select('tasks')
    openSide('ideas')
  }

  const ideasTab = tabs.add({ id: 'ideas', label: t('editor.ideasAndTasks'), panel: ideasTasks })
  tabs.add({ id: 'chat', label: t('aiChat.title'), shortLabel: t('editor.aiTabShort'), panel: chat.panel })
  tabs.add({ id: 'notes', label: t('editor.notesTab'), panel: notesPanel })
  tabs.add({ id: 'compare', label: t('compare.tab'), panel: splitEditor.panel })
  // Private web pages are a desktop feature; the web version shows no 网页 tab at all.
  if (canBrowse()) tabs.add({ id: 'web', label: t('web.tab'), panel: webTab((url, where) => splitEditor.openWeb(url, where), splitEditor.openItems, signal) })
  const foreshadowingTab = tabs.add({ id: 'foreshadowing', label: t('foreshadowing.tab'), panel: linkedForeshadowing.element })
  sideTabMenu(tabs, signal)
  wb.end!.body.append(tabs.element)

  // The page keeps one top-level heading for assistive technology; the toolbar shows the name.
  const pageHeading = element('h1', 'visually-hidden', work.title)
  workspace.append(pageHeading, top, notices, wb.element)
  host.replaceChildren(workspace)
  wb.relayout()
  splitEditor.relayout()
  wb.start!.setOpen((preferences.navOpen ?? true) && wb.start!.mode() === 'inline', false, true)
  wb.end!.setOpen((preferences.sideOpen ?? true) && wb.end!.mode() === 'inline', false, true)
  navToggle.setAttribute('aria-expanded', String(wb.start!.isOpen()))
  sideButton.setAttribute('aria-expanded', String(wb.end!.isOpen()))
  tabs.select(preferences.sideTab)

  function openSide(tab: string) {
    tabs.select(tab)
    wb.end!.setOpen(true, true)
  }

  const find = mountFindPanel({
    host: findHost, trigger: findButton, signal,
    getEditor: () => splitEditor.focusedReference()?.editor() ?? editor,
    getScroller: () => splitEditor.focusedReference()?.scroller ?? scroller,
    getEdition: () => splitEditor.focusedReference()?.edition() ?? edition,
    getChapterId: () => {
      const source = splitEditor.focusedReference()?.source()
      return source?.kind === 'chapter' ? source.chapterId : chapter.id
    },
    switchChapter: (id, wanted) => {
      const reference = splitEditor.focusedReference()
      return reference ? reference.switchChapter(id, wanted) : switchChapter(id, wanted)
    },
  })

  const directory = chapterDirectory({
    list: chapterList, live, signal,
    chapters: () => edition.chapters, current: () => chapter.id, canEdit: () => editing,
    open: (id) => { void switchChapter(id) },
    reorder: async (order) => { await alter({ type: 'reorder', order }).catch((cause) => { report(cause); throw cause }) },
    rename: (id) => renameChapter(id),
    remove: (id) => removeChapter(id),
    openItems: (id) => splitEditor.openItems(() => chapterSource(id)),
    panel: () => wb.start!.element,
    dragOut: (id, event) => {
      const source = chapterSource(id)
      startOpenDrag({ label: chapterInfo(id).title, payload: { source }, x: event.clientX, y: event.clientY, pointerId: event.pointerId })
    },
  })
  function chapterSource(id: string): ReferenceSource {
    return { kind: 'chapter', library: edition.library, bookId: edition.bookId, editionId: edition.id, chapterId: id }
  }

  // ——— Asking AI about the selected text ———
  const assist = aiAssist({
    editor: () => editor,
    editing: () => editing,
    area: () => scroller,
    work: () => ({ library: edition.library, bookId: edition.bookId }),
    titles: () => ({ book: book.title, chapter: chapterInfo().title }),
    chapters: () => currentChapters(),
    context: bookContextSource,
    signal,
    beforeChange: ({ action, profileName }) => beforeAiChange(`assist.${action}`, profileName, editor),
  })

  function bookContextSource() {
    if (editor.view.composing) throw new Error(t('editor.finishTheCurrentInputFirst'))
    return {
      edition, bookTitle: book.title, chapterId: chapter.id, chapterTitle: chapterInfo().title,
      currentText: chapterText(editor.getJSON() as DocumentContent),
    }
  }

  async function beforeAiChange(action: string, profileName: string, target: Editor) {
    const version = edition
    const chapterId = chapter.id
    if (!await flush() || editor !== target || signal.aborted) throw new Error(t('aiAssist.saveFirst'))
    const savedChange = change
    await saveAssistSnapshot({ edition: version, chapterId, profileName, action })
    if (editor !== target || change !== savedChange || signal.aborted) throw new Error(t('aiAssist.textChanged'))
    void refreshHistoryCount()
  }

  async function goToStoryQuote(jump: StoryJump) {
    if (!edition.chapters.some(({ id }) => id === jump.chapterId)) throw new Error(t('storyAi.quoteMoved'))
    if (jump.fix && !editing) await toggleMode()
    if (!await switchChapter(jump.chapterId)) throw new Error(t('storyAi.quoteMoved'))
    const range = findStoryQuote(editor.state.doc, jump.anchor)
    if (!range) throw new Error(t('storyAi.quoteMoved'))
    find.close(false)
    highlightMatch(editor, range)
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, range.from)).scrollIntoView())
    if (jump.fix && !assist.reviewStoryFix({ ...range, ...jump.fix, original: jump.anchor.quote })) throw new Error(t('storyAi.quoteMoved'))
  }

  function checkStory(scope: 'selection' | 'chapter' | 'book') {
    if (editor.view.composing) { showNotice(t('editor.finishTheCurrentInputFirst')); return }
    const { from, to } = editor.state.selection
    const current = { editionId: edition.id, chapterId: chapter.id }
    openStoryAnalysis({
      mode: 'check', work: storyWork, current, scope, signal,
      live: { ...current, content: editor.getJSON() as DocumentContent, selection: from < to ? { from, to } : undefined },
      async jump(source, conflict, profileName, fix) {
        const target = storyJumpFor(storyWork, conflict, profileName, fix)
        if (!signal.aborted && source.kind === 'edition' && source.edition.id === edition.id) await goToStoryQuote(target)
        else await openStoryJump(source, target)
      },
      card: (source, conflict) => openStorySettings(storyWork, source.kind === 'edition'
        ? { editionId: source.edition.id, chapterId: conflict.chapter.id } : undefined, conflict.cardId),
    })
  }

  async function insertChatAtCaret(text: string, profileName: string) {
    const target = editor
    if (!editing) return
    await beforeAiChange('assist.chat', profileName, target)
    if (!editing || target.view.composing) throw new Error(t('aiAssist.saveFirst'))
    const { state } = target
    const at = TextSelection.near(state.doc.resolve(state.selection.to), -1).head
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    const transaction = state.tr
    if (lines.length === 1) transaction.insertText(lines[0], at)
    else {
      const paragraphs = lines.map((line) => state.schema.nodes.paragraph.create(null, line ? state.schema.text(line) : undefined))
      transaction.replaceRange(at, at, new Slice(Fragment.fromArray(paragraphs), 1, 1))
    }
    transaction.setSelection(TextSelection.near(transaction.doc.resolve(transaction.mapping.map(at))))
    target.view.dispatch(closeHistory(transaction.scrollIntoView()))
    target.view.dispatch(closeHistory(target.state.tr))
    if (wb.end!.mode() === 'overlay') wb.end!.setOpen(false, true)
    target.view.focus()
  }
  /** The menu's entries first put the selection tools away. */
  const assistMenu = (): ShellMenuItem[] => [
    ...assist.menuItems(),
    { label: t('storyAi.check'), action: () => checkStory('selection') },
  ].map(function wrap(item: ShellMenuItem): ShellMenuItem {
    return {
      ...item,
      ...(item.action ? { action: () => { selection.hide(); item.action!() } } : {}),
      ...(item.children ? { children: () => item.children!().map(wrap) } : {}),
    }
  })

  const selection = selectionToolbar({
    strip, signal,
    targets: () => [
      { root: editor.view.dom, scroller, editor, editing, kinds: editing ? ['bold', 'italic', 'ai', 'idea', 'task'] : ['ai', 'idea', 'task', 'annotate'] },
      ...splitEditor.references().flatMap((pane): SelectionTarget[] => {
        const root = pane.textRoot()
        return root ? [{ root, scroller: pane.scroller, editor: pane.editor(), editing: false, kinds: ['idea'] }] : []
      }),
    ],
    actions: {
      bold: () => editor.chain().focus().toggleBold().run(),
      italic: () => editor.chain().focus().toggleItalic().run(),
      idea: (text) => openCaptureDialog({ library: edition.library, bookId: edition.bookId }, text),
      task: () => chapterTask(),
      annotate: () => addNote(),
      ai: assistMenu,
    },
  })

  function chapterTask() {
    const { from, to } = editor.state.selection
    const content = editor.getJSON() as DocumentContent
    void createLinkedTask({
      library: edition.library, bookId: edition.bookId, title: book.title, editionId: edition.id, chapterId: chapter.id,
      position: { from, to, quote: editor.state.doc.textBetween(from, to, '\n').slice(0, 2000), contentHash: hashDocumentContent(content) },
    }, showTasks).catch((cause) => showNotice(storageError(cause)))
  }

  function report(cause: unknown, saving = false) {
    if (signal.aborted) return
    // A failed reorder can report a second error after flush. Keep the save
    // failure and its recovery actions available until the draft is safe.
    if (!saving && !saveActions.hidden) {
      showNotice(storageError(cause))
      return
    }
    error.textContent = t('common.concatenate', [saving ? t('editor.saveFailed') : '', storageError(cause)])
    error.hidden = false
    saveActions.hidden = !saving || change === saved
    if (saving) setSaveState('failed')
  }

  const autosave = chapterAutosave(() => { void flush(false) },
    () => signal.aborted || Boolean(pending) || editor.view.composing)

  function scheduleContents() {
    window.clearTimeout(contentsTimer)
    if (!editor.view.composing) contentsTimer = window.setTimeout(refreshContents, 400)
  }

  function scheduleFormat() {
    if (signal.aborted || editor.isDestroyed) return
    if (!formatFrame) formatFrame = requestAnimationFrame(() => {
      formatFrame = 0
      if (signal.aborted || editor.isDestroyed) return
      refreshFormat()
    })
  }

  function unsaved(event: BeforeUnloadEvent) {
    event.preventDefault()
    event.returnValue = ''
  }

  async function flush(immediate = true) {
    if (!editor) return true
    while (change !== saved || pending || editor.view.composing) {
      if (!pending) {
        if (editor.view.composing) {
          if (change !== saved) {
            autosave.expedite()
            setSaveState('waiting')
          }
          return false
        }
        const snapshot = editor.getJSON() as DocumentContent
        const checkpoint = change
        autosave.reset()
        setSaveState('saving')
        pending = saveChapter(edition, chapter, snapshot).then((stored) => {
          chapter = stored
          saved = checkpoint
          if (editing && document.hasFocus()) rememberWriting(edition, chapter.id)
          setSaveState(change === saved ? 'saved' : 'unsaved')
          error.hidden = saveActions.hidden = true
          if (change === saved) window.removeEventListener('beforeunload', unsaved)
          return true
        }, (cause) => { report(cause, true); return false }).finally(() => {
          pending = undefined
          // Only edits made after the snapshot have a timer. A failed save never spins.
          autosave.resume()
        })
      }
      if (!await pending) return false
      // Background writes leave later edits to their own timer. Leaving drains them in order.
      if (!immediate) return change === saved
    }
    // A checkpoint may already have saved the latest text before the count ran.
    if (immediate && countedChange !== change) {
      window.clearTimeout(contentsTimer)
      refreshContents()
    }
    return true
  }

  function chapterInfo(id = chapter.id) {
    return edition.chapters.find((entry) => entry.id === id) ?? { id, title: chapterTitle.textContent || t('editor.chapterRemoved') }
  }

  const liveCount = () => countText(editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', '\n'))

  function refreshWords(everyChapter = true) {
    if (!words) return
    let sum = 0
    for (const { id } of edition.chapters) sum += words.get(id) ?? 0
    total.textContent = t(sum === 1 ? 'editor.bookWord' : 'editor.bookCharacters', [number(sum)])
    total.hidden = false
    for (const [id, label] of everyChapter ? wordLabels : [[chapter.id, wordLabels.get(chapter.id)] as const]) {
      if (label) label.textContent = number(words.get(id) ?? 0)
    }
  }

  function refreshContents() {
    if (editor.view.composing) return
    const current = liveCount()
    currentWords = current
    countedChange = change
    count.textContent = t(current === 1 ? 'editor.chapterWord' : 'editor.chapterCharacters', [number(current)])
    words?.set(chapter.id, current)
    refreshWords(false)
    outline.replaceChildren()
    const links = element('ul')
    editor.state.doc.descendants((node, position) => {
      if (node.type.name === 'heading' && node.textContent.trim()) {
        const item = element('li')
        const jump = button(node.textContent.slice(0, 100), 'outline-jump')
        jump.addEventListener('click', () => {
          (editor.view.nodeDOM(position) as Element | null)?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
          if (wb.start!.mode() === 'overlay') wb.start!.setOpen(false)
        })
        item.append(jump)
        links.append(item)
      }
      return !node.isTextblock
    })
    if (links.childNodes.length) outline.append(element('strong', '', t('editor.sectionsInThisChapter')), links)
  }

  // The editing tools only work on the editable pane; with a reference focused they rest.
  const editNodes: (HTMLButtonElement | HTMLSelectElement)[] = [heading, bold, italic, underline, lists, quote, moreFormat, image, rule, noteAdd, noteDisplay]
  function refreshFormat() {
    const locked = Boolean(splitEditor.focusedReference())
    // Unchanged attribute writes still invalidate style and notify observers
    // on every edit, just before the caret needs to measure the line.
    for (const { node, active } of markControls) {
      const pressed = String(!locked && (typeof active === 'string' ? editor.isActive(active) : active()))
      if (node.getAttribute('aria-pressed') !== pressed) node.setAttribute('aria-pressed', pressed)
    }
    const level = editor.isActive('heading') ? String(editor.getAttributes('heading').level) : '0'
    if (heading.value !== level) heading.value = level
    for (const node of editNodes) if (node.disabled !== locked) node.disabled = locked
    const cannotUndo = locked || !editing || !editor.can().undo()
    const cannotRedo = locked || !editing || !editor.can().redo()
    if (undo.disabled !== cannotUndo) undo.disabled = cannotUndo
    if (redo.disabled !== cannotRedo) redo.disabled = cannotRedo
    selection.refresh()
  }

  let targeted: unknown
  function paintTarget() {
    if (!toolbarReady) return
    const reference = splitEditor.focusedReference()
    if (targeted !== reference) {
      // The find bar belongs to the pane it searched; another pane starts afresh.
      if (find.isOpen()) find.close(false)
      selection.hide(true)
      targeted = reference
    }
    workspace.classList.toggle('reference-focused', Boolean(reference))
    const name = reference ? reference.title() || t('compare.loading') : work.title
    workName.querySelector('.toolbar-name-text')!.textContent = name
    workName.title = t('editor.workMenu', [name])
    workName.setAttribute('aria-label', t('editor.workMenu', [name]))
    readOnlyNote.hidden = !reference
    readOnlyNote.textContent = isWebPane(reference) ? t('web.privateNote') : t('compare.readOnly')
    findButton.disabled = Boolean(reference && !reference.editor())
    chapterName.disabled = Boolean(reference && reference.chapters().length < 2)
    bar.setAvailable('compare', splitEditor.isNarrow() && splitEditor.references().length > 0)
    paintChapterName()
    refreshFormat()
    syncToolbarScroll()
  }

  /** The chapter name in the toolbar: the focused pane's. Changing focus touches nothing else. */
  function paintChapterName() {
    const reference = splitEditor.focusedReference()
    const shown = reference ? reference.part() : chapterInfo().title
    chapterTitle.textContent = shown
    chapterName.title = t('editor.switchChapter')
    chapterName.setAttribute('aria-label', t('editor.switchChapterNamed', [shown]))
  }

  // The chapter list is rebuilt only when the chapters or the mode change, never for a change of
  // focus or a pane beside the text loading: a rebuild would pull the entry out from under a press,
  // a drag or an open menu.
  function paintStoryLinks() {
    // Cards for the whole work count in every chapter.
    const linked = storyCards.filter((card) => storyCardApplies(card, { editionId: edition.id, chapterId: chapter.id }))
    // The badge counts the cards linked to the open chapter, and is hidden when there are none.
    storyCount.textContent = linked.length ? String(linked.length) : ''
    storyButton.setAttribute('aria-label', [t('story.entry'), storyCount.textContent].filter(Boolean).join(' '))
    const names = linked.slice(0, 5).map((card) => card.name)
    if (linked.length > names.length) names.push('…')
    storyButton.title = linked.length ? t('story.chapterCards', [linked.length, names.join(t('story.nameSeparator'))]) : t('story.entry')
    if (linked.length) storyButton.setAttribute('aria-description', t('story.chapterCardsBadge', [linked.length]))
    else storyButton.removeAttribute('aria-description')
    bar.layout()
  }

  async function refreshStoryLinks() {
    const turn = ++storyRequest
    try {
      const next = await listStoryCards(storyWork)
      if (signal.aborted || turn !== storyRequest) return
      storyCards = next
      paintStoryLinks()
    } catch { /* A card count never blocks the editor. */ }
  }

  function refreshChapters() {
    brief.reset()
    paintChapterName()
    navLabel.textContent = t('editor.chapterList105', [edition.chapters.length])
    wordLabels = directory.render()
    refreshWords()
    if (tabs.selected() === 'foreshadowing') void linkedForeshadowing.refresh()
  }

  function applyMode() {
    assist.close()
    annotations?.()
    annotations = undefined
    editor.setEditable(editing, false)
    chat.refreshEditing()
    editor.view.dom.setAttribute('role', editing ? 'textbox' : 'document')
    workspace.classList.toggle('edition-reading', !editing)
    for (const id of [...textTools, ...insertTools]) bar.setAvailable(id, editing)
    for (const id of noteTools) bar.setAvailable(id, !editing)
    add.hidden = !editing
    notesHint.hidden = !editing
    tabs.setDisabled('notes', false)
    caret?.refresh()
    if (!editing) {
      annotations = readingAnnotations(documentSurface(editor), annotationTools, {
        kind: 'chapter', library: edition.library, bookId: edition.bookId, editionId: edition.id,
        chapterId: chapter.id, sourceRevision: chapter.revision,
      }, signal, { embedded: true, onChange: (amount) => tabs.setCount('notes', amount ? String(amount) : '') })
    } else {
      tabs.setCount('notes', '')
      if (!document.hidden) rememberWriting(edition, chapter.id)
    }
    find.modeChanged()
    refreshFormat()
    selection.hide(true)
  }

  // ——— Where each chapter was left ———
  function syncToolbarScroll() {
    const scrolled = scroller.scrollTop > 2 || splitEditor.references().some((pane) => pane.scroller.scrollTop > 2)
    top.dataset.scrolled = scrolled ? 'true' : 'false'
  }
  function capturePlace() {
    if (!editor || editor.isDestroyed) return
    saveChapterPlace(edition, chapter.id, measurePlace(editor, scroller), editing)
  }
  function restorePlace() {
    applyPlace(editor, scroller, readChapterPlace(edition, chapter.id))
  }
  scroller.addEventListener('scroll', () => {
    syncToolbarScroll()
    window.clearTimeout(placeTimer)
    placeTimer = window.setTimeout(capturePlace, 250)
  }, { passive: true, signal })
  wb.main.addEventListener('scroll', syncToolbarScroll, { capture: true, passive: true, signal })

  function mountChapter(next: ChapterRecord, turn?: 'next' | 'previous', restore = true) {
    checkDocument(next.content)
    assist.close()
    if (editor) { find.beforeChapterChange(); window.clearTimeout(placeTimer); capturePlace() }
    annotations?.()
    annotations = undefined
    caret?.destroy()
    caret = undefined
    window.clearTimeout(contentsTimer)
    window.cancelAnimationFrame(formatFrame)
    formatFrame = 0
    editor?.destroy()
    paper.replaceChildren()
    chapter = next
    paintStoryLinks()
    announceEditorChapter(storyWork, { editionId: edition.id, chapterId: chapter.id })
    // The comparison list marks the chapter being edited; the tasks put this chapter's first.
    splitEditor.refreshPanel()
    sideTasks.repaint()
    autosave.reset()
    change = saved = 0
    setSaveState('saved')
    error.hidden = saveActions.hidden = true
    editor = new Editor({
      element: paper,
      extensions: [...documentExtensions, SearchHighlight, AnnotationDecorations, AiSuggestions, ...(desktopSpelling ? [DesktopSpelling] : [])],
      content: next.content, editable: editing,
      editorProps: {
        handleScrollToSelection: () => caret?.handlesScroll() ?? false,
        attributes: () => ({ class: 'novel-body', lang: language, 'aria-label': t('editor.chapterText'), 'aria-multiline': 'true', ...(turn ? { 'data-turn': turn } : {}) }),
        transformPastedHTML: (markup) => {
          if (markup.length <= 36 * 1024 * 1024) return cleanMarkup(inertMarkup(markup))
          report(new Error(t('editor.theRichTextOnTheClipboardIsToo')))
          return ''
        },
        handleDrop: (_, event, _slice, moved) => {
          if (!moved && event.dataTransfer?.files.length) { event.preventDefault(); return true }
          return false
        },
      },
      onUpdate: () => {
        change++
        setSaveState('unsaved')
        window.addEventListener('beforeunload', unsaved)
        autosave.changed()
        scheduleContents()
        find.documentChanged()
      },
    })
    editor.on('transaction', scheduleFormat)
    editor.on('update', brief.selectionChanged)
    editor.on('selectionUpdate', () => {
      brief.selectionChanged()
      window.clearTimeout(placeTimer)
      placeTimer = window.setTimeout(capturePlace, 400)
    })
    editor.view.dom.addEventListener('compositionstart', () => {
      autosave.pause()
      window.clearTimeout(contentsTimer)
    })
    editor.view.dom.addEventListener('compositionend', () => {
      if (change !== saved) { autosave.resume(); scheduleContents() }
    })
    caret = writingMotion(editor, paper)
    selection.hide(true)
    applyMode()
    refreshChapters()
    refreshContents()
    refreshFormat()
    if (restore) restorePlace()
    syncToolbarScroll()
    find.chapterMounted()
    void refreshHistoryCount()
  }

  async function refreshHistoryCount() {
    const targetChapterId = chapter.id
    try {
      const totalRevisions = await countChapterRevisions(edition, targetChapterId)
      if (signal.aborted || chapter.id !== targetChapterId) return
      historyTotal = totalRevisions
    } catch {
      // Ignore transient count failure when leaving editor
    }
  }

  async function switchChapter(id: string, wanted: () => boolean = () => true, verify?: (next: ChapterRecord) => Promise<void>) {
    const request = ++selectionRequest
    const current = () => !signal.aborted && request === selectionRequest && wanted()
    if (id === chapter.id) {
      if (verify) await verify(chapter)
      return current() && (!verify || !editor.view.composing)
    }
    try {
      if (!await flush() || !current()) return false
      const next = await readChapter(edition, id)
      if (!await flush() || !current()) return false
      const order = (target: string) => edition.chapters.findIndex((entry) => entry.id === target)
      if (isLongChapter(next)) {
        setSaveState('loading')
        await nextPaint()
        if (!current() || !await flush() || !current()) return false
      }
      if (verify) {
        // The source may change in another window during a save. Do not mount a
        // stale destination or overwrite text typed during the final check.
        const checkpoint = change
        await verify(next)
        if (!current() || change !== checkpoint || change !== saved || editor.view.composing) return false
      }
      mountChapter(next, order(id) < order(chapter.id) ? 'previous' : 'next')
      if (wb.start!.mode() === 'overlay') wb.start!.setOpen(false)
      return true
    } catch (cause) {
      if (verify) throw cause
      report(cause)
      return false
    } finally {
      // A rejected or cancelled jump can leave the original chapter mounted.
      if (request === selectionRequest && status.dataset.state === 'loading') {
        setSaveState(change === saved ? 'saved' : 'unsaved')
      }
    }
  }

  async function alter(changeRequest: Parameters<typeof changeChapters>[1]) {
    if (!await flush()) throw new Error(t('editor.resolveUnsavedChangesFirst'))
    const result = await changeChapters(edition, changeRequest)
    edition = result.edition
    const stillThere = edition.chapters.some((entry) => entry.id === chapter.id)
    // Only a new chapter, or losing the open one, moves the text; other changes stay where they are.
    if (changeRequest.type === 'add' || !stillThere) await switchChapter(result.selected)
    else refreshChapters()
    find.chaptersChanged()
    if (result.trashed) offerUndo(result.trashed, (restored) => {
      if (signal.aborted || !restored.edition) return
      const [record] = restored.entry.chapters
      edition = restored.edition
      words?.set(record.id, wordCount(record.content))
      refreshChapters()
      find.chaptersChanged()
    })
  }

  async function currentChapters(onConflict?: () => void): Promise<ChapterInput[]> {
    if (editor.view.composing) throw new Error(t('editor.finishTheCurrentInputFirst'))
    const expected = edition
    const base = chapter
    const visible = { title: chapterInfo().title, content: editor.getJSON() as DocumentContent }
    const hasChanges = change !== saved
    const bundle = await readBundle(expected).catch((cause) => {
      onConflict?.()
      throw cause
    })
    const infos = bundle.edition.chapters
    const index = infos.findIndex((entry) => entry.id === base.id)
    // A copy can rescue a dirty chapter, but must not silently substitute
    // another window's text for a clean one or combine different directories.
    if (onConflict && (index < 0 || !sameContent(expected, bundle.edition)
      || (!hasChanges && !sameContent(base.content, bundle.chapters[index].content)))) {
      onConflict()
      throw new Error(t('export.sourceChanged'))
    }
    if (index >= 0 && hasChanges) bundle.chapters[index] = { ...bundle.chapters[index], content: visible.content }
    if (index < 0) bundle.chapters.push(visible)
    return bundle.chapters
  }

  // Focus mode hides everything around the text until it is turned off or the page changes.
  let focused = false
  function setFocus(on: boolean) {
    focused = on
    document.documentElement.classList.toggle('focus-writing', on)
    focusButton.setAttribute('aria-pressed', String(on))
    const label = on ? t('editor.exitFocus') : t('editor.focusMode')
    focusButton.setAttribute('aria-label', label)
    focusButton.title = `${label}（Esc）`
  }
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !focused || event.isComposing || document.querySelector('dialog[open]')) return
    // Escape first closes the find bar, an open menu or panel, or the selection tools.
    if (event.target instanceof Element && event.target.closest('.search-panel, .shell-layer, .workbench-panel[data-mode="overlay"]')) return
    event.preventDefault()
    setFocus(false)
  }, { signal })

  // ——— Ideas for this work ———
  let ideasRequest = 0
  let ideasBody: HTMLElement | undefined
  const capture = button(t('ideas.capture'), 'button button-quiet button-small ideas-capture-button', 'plus')
  capture.addEventListener('click', () => openCaptureDialog({ library: edition.library, bookId: edition.bookId }))
  ideasPanel.append(capture)

  function insertIdea(idea: Idea) {
    if (!editing) return
    const paragraphs = idea.text.split(/\n+/).map((line) => line.trim()).filter(Boolean)
      .map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] }))
    editor.chain().focus().insertContent(paragraphs).run()
    void setIdeaUsed(idea, true).catch(report)
  }
  /** The tab and the toolbar button count both halves; each half counts its own. */
  function paintCounts() {
    const waiting = ideas.filter((idea) => !idea.usedAt).length
    const total = waiting + openTasks
    ideasCount.textContent = total ? String(total) : ''
    sideButton.setAttribute('aria-label', [t('editor.sidePanel'), ideasCount.textContent].filter(Boolean).join(' '))
    tabs.setCount('ideas', total ? String(total) : '')
    parts.setCount('ideas', waiting ? String(waiting) : '')
    parts.setCount('tasks', openTasks ? String(openTasks) : '')
    ideasTab.title = total ? t('editor.ideasAndTasksCount', [waiting, openTasks]) : t('editor.ideasAndTasks')
  }
  function paintIdeas() {
    const waiting = ideas.filter((idea) => !idea.usedAt)
    paintCounts()
    let nextBody: HTMLElement
    if (ideas.length) {
      const list = element('ul', 'ideas-panel-list')
      for (const idea of [...waiting, ...ideas.filter((item) => item.usedAt)]) {
        const item = element('li', idea.usedAt ? 'idea-used' : '')
        const text = element('p', 'idea-text')
        text.append(linkedText(idea.text, canBrowse() ? (url) => splitEditor.openWeb(url) : undefined))
        const insert = button(t('ideas.insert'), 'button button-quiet button-small')
        insert.addEventListener('mousedown', (event) => event.preventDefault())
        insert.addEventListener('click', () => insertIdea(idea))
        const used = button(idea.usedAt ? t('ideas.markUnused') : t('ideas.markUsed'), 'button button-quiet button-small')
        used.addEventListener('click', () => { void setIdeaUsed(idea, !idea.usedAt).catch(report) })
        const actions = element('div', 'ideas-panel-actions')
        actions.append(insert, used)
        item.append(text, actions)
        list.append(item)
      }
      nextBody = list
    } else {
      nextBody = element('p', 'dialog-help', t('ideas.noneForWork'))
    }
    if (ideasBody?.parentElement === ideasPanel) ideasBody.replaceWith(nextBody)
    else ideasPanel.insertBefore(nextBody, capture)
    ideasBody = nextBody
  }
  async function refreshIdeas() {
    const turn = ++ideasRequest
    try {
      const next = (await listIdeas()).filter((idea) => idea.library === edition.library && idea.bookId === edition.bookId)
      if (signal.aborted || turn !== ideasRequest) return
      ideas = next
      paintIdeas()
    } catch { /* The panel keeps what it showed. */ }
  }
  libraryChanges.addEventListener('update', () => { void refreshIdeas() }, { signal })
  void refreshIdeas()
  watchStoryChanges(storyWork, () => { void refreshStoryLinks() }, signal)
  window.addEventListener('focus', () => {
    void refreshStoryLinks()
    if (tabs.selected() === 'foreshadowing') void linkedForeshadowing.refresh()
  }, { signal })
  void refreshStoryLinks()
  announceEditorChapter(storyWork, { editionId: edition.id, chapterId: chapter.id })

  // ——— Chapter actions ———
  function renameChapter(id: string) {
    formDialog(root, { title: t('editor.renameChapter'), action: t('editor.saveChapterTitle'), fields: [nameField(t('editor.chapterTitle'), chapterInfo(id).title)] },
      async (data) => alter({ type: 'rename', id, title: String(data.get('name')) }))
  }
  function removeChapter(id: string) {
    formDialog(root, { title: t('editor.deleteThisChapter'), action: t('editor.confirmChapterDeletion'), danger: true, description: t('editor.andItsTextWillBeMovedToThe', [chapterInfo(id).title]) },
      async () => alter({ type: 'delete', id }))
  }
  add.addEventListener('click', () => {
    const field = nameField(t('editor.chapterTitle'))
    formDialog(root, { title: t('editor.newChapter'), action: t('editor.createChapter'), fields: [field] }, async (data) => {
      const previous = editor
      await alter({ type: 'add', title: String(data.get('name')) })
      if (previous === editor || signal.aborted) return
      const created = editor
      // Wait for the modal to release focus. Closing it restores the trigger in most browsers.
      field.closest('dialog')?.addEventListener('close', () => {
        if (signal.aborted || editor !== created || !editing || !editor.isEmpty || !canStartTyping()) return
        if (document.activeElement === add || document.activeElement === document.body || document.activeElement === root) editor.view.focus()
      }, { once: true })
    })
  })

  // ——— "⋯": everything that does not need to be one click away ———
  async function toggleMode() {
    if (!await flush()) return
    closeAllPopovers()
    if (editing) capturePlace()
    editing = !editing
    applyMode()
    refreshChapters()
  }
  const copyLabel = t(book.workId ? 'continuation.copyToParent' : 'editor.saveAsASeparateVersion')
  function saveCopy() {
    const rescue = button(t('editor.exportThisChapter'), 'button button-small', 'download')
    rescue.hidden = true
    const dialog = formDialog(root, {
      title: copyLabel, action: book.workId ? copyLabel : t('editor.saveSeparateVersion'),
      description: book.workId ? t('continuation.copyHelp') : undefined,
      fields: [nameField(t('editor.versionName'), t('editor.copy', [edition.name])), rescue],
    }, async (data) => {
      rescue.hidden = true
      const original = editor
      const path = location.hash
      const current = () => !signal.aborted && original === editor && location.hash === path
      await flush()
      const target = book.workId ? (await readBook(book.library, book.workId))?.book : book
      if (!current()) return
      if (!target || target.workId) throw new Error(t('library.theContinuationProjectHasBeenRemoved'))
      // A legacy source is never reassigned or removed. The explicit rescue
      // action creates fresh chapter IDs and no annotation or history records.
      const options = book.workId && book.format !== 'draft'
        ? { originalId: book.id, sourceDigest: book.digest }
        : { notes: edition.notes, originalId: edition.originalId }
      const checkpoint = change
      const chapters = await currentChapters(() => { rescue.hidden = false })
      if (!current()) return
      const copy = await createEdition(target, chapters, { source: 'copy', copiedFrom: edition.id, ...options }, String(data.get('name')))
      if (!current()) return
      // Only the captured text was rescued. A queued edit can still arrive
      // while reading the bundle or waiting for the copy to commit.
      if (change !== checkpoint || pending || editor.view.composing) {
        showNotice(`${copy.name} · ${t('editor.saved')}`)
        return
      }
      autosave.reset()
      saved = checkpoint
      window.removeEventListener('beforeunload', unsaved)
      location.hash = bookPath(copy.library, copy.bookId, copy.id)
    })
    rescue.addEventListener('click', () => {
      dialog.close()
      if (editing) editor.view.focus()
      else moreButton.focus({ preventScroll: true })
      exportVersion(true)
    })
  }
  function exportVersion(onlyCurrent = false) {
    const requested = editor
    const readWork = async () => {
      try {
        const stored = await readBook(book.library, book.id)
        if (stored) return stored.book
        if (onlyCurrent) return book
        throw new Error(t('store.thisWorkHasBeenRemovedFromTheLibrary'))
      } catch (cause) {
        if (onlyCurrent) return book
        throw cause
      }
    }
    void readWork().then((current) => {
      if (signal.aborted || (onlyCurrent && requested !== editor)) return
      const dialogTitle = onlyCurrent ? `${current.title} - ${chapterInfo().title}` : `${current.title} - ${edition.name}`
      const expected = edition
      const visibleId = chapter.id
      const readSelection = async (ids: Set<string>): Promise<ChapterInput[]> => {
        if (signal.aborted || (onlyCurrent && requested !== editor)) throw new Error(t('export.sourceChanged'))
        if (editor.view.composing) throw new Error(t('editor.finishTheCurrentInputFirst'))
        const base = chapter
        const doc = editor.state.doc
        // The save-failure action must work even if storage is no longer
        // accessible or another window removed the visible chapter.
        if (onlyCurrent && ids.size === 1 && ids.has(visibleId)) {
          return [{ title: chapterInfo(visibleId).title, content: doc.toJSON() }]
        }
        const records = await readExportChapters(expected, ids)
        if (signal.aborted || editor.isDestroyed || edition.id !== expected.id || chapter.id !== visibleId || editor.state.doc !== doc) {
          throw new Error(t('export.sourceChanged'))
        }
        return records.map(({ id, title, content }) => {
          if (id !== visibleId) return { title, content }
          // A concurrent local save may commit while this read waits. A
          // restore, meanwhile, can reuse both chapter id and revision.
          const source = JSON.stringify(content)
          if (source !== JSON.stringify(base.content) && source !== JSON.stringify(chapter.content)) {
            throw new Error(t('export.sourceChanged'))
          }
          return { title, content: doc.toJSON() }
        })
      }
      const originalTxt = async () => {
        const original = await readBook(book.library, expected.originalId ?? book.id)
        if (original?.book.format === 'txt' && (original.book.workId ?? original.book.id) === book.id) return original.blob ?? undefined
      }
      showExportDialog(root, dialogTitle, expected.chapters, readSelection, current, onlyCurrent ? new Set([visibleId]) : undefined,
        !onlyCurrent && expected.source === 'original' ? originalTxt : undefined)
    }, (cause) => report(cause))
  }
  function showHistory() {
    const original = editor
    const chapterId = chapter.id
    const current = () => !signal.aborted && original === editor && !original.isDestroyed && chapter.id === chapterId
    let checkpoint = change
    void showRevisionsDialog({
      signal,
      edition,
      chapterId,
      chapterTitle: chapterInfo().title,
      onBeforeRestore: async () => {
        if (!current() || !await flush() || !current() || change !== saved || editor.view.composing) return false
        checkpoint = change
        return true
      },
      onRestored: (restored) => {
        if (!current()) return false
        // Input already queued when the dialog opened can arrive after the flush.
        // Keep it available for a separate copy instead of replacing the editor.
        if (change !== checkpoint || pending || editor.view.composing) {
          autosave.reset()
          saved = checkpoint
          window.addEventListener('beforeunload', unsaved)
          report(new Error(t('revisions.restoredDuringInput')), true)
          return false
        }
        // Mount the exact transaction result. Counting can fail or finish after
        // further typing, a chapter switch, or even another restore.
        edition = restored.edition
        mountChapter(restored.chapter)
        const mounted = editor
        void chapterWordCounts(edition).then((counts) => {
          if (signal.aborted || editor !== mounted || edition !== restored.edition) return
          counts.set(chapter.id, currentWords)
          words = counts
          refreshWords()
        }, () => {})
        return true
      },
    })
  }
  function removeVersion() {
    formDialog(root, { title: t('editor.deleteThisEditableVersion'), action: t('editor.confirmVersionDeletion'), danger: true, description: t('editor.andAllItsChaptersWillBeMovedTo', [edition.name]) }, async () => {
      if (!await flush()) throw new Error(t('editor.saveTheCurrentChangesOrSaveASeparate'))
      const entry = await deleteEdition(edition)
      const path = bookPath(book.library, book.workId ?? book.id)
      // A legacy link can already be at the work URL. Use its equivalent trailing-slash
      // route to remount the work without reloading the browser and losing Undo.
      location.hash = location.hash === path ? path + '/' : path
      offerUndo(entry, (restored) => {
        if (restored.edition) location.hash = bookPath(book.library, book.id, restored.edition.id)
      })
    })
  }
  const formatIds = [...textTools, ...insertTools, ...noteTools]
  let formatCollapsed = preferences.formatCollapsed
  bar.setCollapsed(formatIds, formatCollapsed)
  const viewTools = new Set(['story', 'find', 'appearance', 'focus', 'side', 'compare'])
  menuButton(moreButton, t('editor.moreActions'), () => {
    const reference = splitEditor.focusedReference()
    if (reference) {
      const overflow = bar.overflowMenu((id) => viewTools.has(id))
      return [...overflow, ...(overflow.length ? [{ separator: true, label: '' }] : []), ...splitEditor.paneMenu(reference)]
    }
    const overflow = bar.overflowMenu()
    // On a phone the work's name gives way to the chapter's; its menu then lives here.
    const workHidden = !workName.offsetParent
    return [
      ...(workHidden ? [{ label: t('editor.workMenu', [work.title]), icon: 'book' as const, children: workItems }] : []),
      ...overflow,
      ...(overflow.length ? [{ separator: true, label: '' }] : []),
      { label: t('aiChat.title'), icon: 'ai', action: () => openSide('chat') },
      ...(canBrowse() ? [{ label: t('web.open'), icon: 'compare' as const, action: () => splitEditor.openWeb() }] : []),
      { label: editing ? t('editor.readingMode') : t('editor.editText'), icon: editing ? 'book' : 'edit', action: () => { void toggleMode() } },
      { label: copyLabel, icon: 'copy', action: saveCopy },
      { label: t('editor.export'), icon: 'download', action: () => exportVersion() },
      { label: t('revisions.button'), icon: 'history', hint: historyTotal ? String(historyTotal) : undefined, action: showHistory },
      { label: t('tasks.addChapterTask'), icon: 'check', action: chapterTask },
      { label: t('foreshadowing.thisChapter'), icon: 'bookmark', action: () => {
        openSide('foreshadowing')
        foreshadowingTab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      } },
      { label: t('aiAssist.chapterMenu'), icon: 'ai', children: () => [
        ...assist.chapterItems(),
        { label: t('storyAi.check'), children: () => (['selection', 'chapter', 'book'] as const).map((scope) => ({
          label: t(`storyAi.scope.${scope}`), disabled: scope === 'selection' && editor.state.selection.empty,
          action: () => checkStory(scope),
        })) },
      ] },
      ...(edition.notes.length ? [{ label: t('editor.viewConversionNotes'), icon: 'file' as const, action: () => { information.hidden = false; information.open = true } }] : []),
      { label: formatCollapsed ? t('editor.showFormatting') : t('editor.hideFormatting'), icon: 'format', action: () => {
        formatCollapsed = !formatCollapsed
        updateEditorPreferences({ formatCollapsed })
        bar.setCollapsed(formatIds, formatCollapsed)
      } },
      { separator: true, label: '' },
      { label: t('editor.deleteVersion'), icon: 'trash', danger: true, action: removeVersion },
    ]
  }, 'more-menu')

  retrySave.addEventListener('click', () => {
    retrySave.disabled = true
    void flush().finally(() => { retrySave.disabled = false })
  })
  exportChapter.addEventListener('click', () => exportVersion(true))
  recover.addEventListener('click', () => formDialog(root, { title: t('editor.discardUnsavedChanges'), action: t('editor.discardAndReturnToLibrary'), danger: true, description: t('editor.theCurrentUnsavedTextWillBeDiscardedPreviously') }, async () => {
    autosave.reset()
    if (pending) await pending
    saved = change
    window.removeEventListener('beforeunload', unsaved)
    location.hash = bookPath(book.library)
  }))
  libraryChanges.addEventListener('update', () => { void refreshHistoryCount() }, { signal })
  chapterSaves.addEventListener('save', (event) => {
    const detail = (event as CustomEvent<{ library: string; bookId: string; editionId?: string; chapterId?: string; snapshot?: boolean }>).detail
    if (detail?.snapshot && detail.library === edition.library && detail.bookId === edition.bookId && detail.editionId === edition.id && detail.chapterId === chapter.id) {
      void refreshHistoryCount()
    }
  }, { signal })

  window.addEventListener('keydown', (event) => {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.isComposing || document.querySelector('dialog[open]')) return
    if (event.key.toLowerCase() === 's') { event.preventDefault(); void flush() }
  }, { signal })
  function leavingWindow() {
    void flush()
    capturePlace()
  }
  window.addEventListener('focus', () => {
    if (editor && editing) rememberWriting(edition, chapter.id)
  }, { signal })
  window.addEventListener('blur', leavingWindow, { signal })
  document.addEventListener('visibilitychange', () => { if (document.hidden) leavingWindow() }, { signal })
  window.addEventListener('pagehide', leavingWindow, { signal })
  coarse.addEventListener('change', () => bar.layout(), { signal })
  const stopFollowing = onAppearanceChange((value) => { paper.spellcheck = !desktopSpelling && value.spellcheck; bar.layout() })
  const session: ActiveEditionSession = {
    library: edition.library,
    bookId: edition.bookId,
    editionId: edition.id,
    getChapterId: () => chapter.id,
    isDirty: () => change !== saved || Boolean(editor?.view.composing),
    reload: async () => {
      if (signal.aborted || session.isDirty()) return
      // Never replace an editor that received input or changed chapters while reads were in flight.
      const original = editor
      const checkpoint = change
      const currentEditions = await listEditions(edition.library, edition.bookId)
      const latest = currentEditions.find((item) => item.id === edition.id)
      if (!latest || signal.aborted || original !== editor) return
      const targetId = latest.chapters.some((item) => item.id === chapter.id) ? chapter.id : latest.chapters[0]?.id
      if (!targetId) return
      const [next, counts] = await Promise.all([readChapter(latest, targetId), chapterWordCounts(latest)])
      if (signal.aborted || original !== editor || change !== checkpoint || session.isDirty()) return
      edition = latest
      words = counts
      mountChapter(next)
    },
  }
  activeSessions.add(session)
  signal.addEventListener('abort', () => {
    activeSessions.delete(session)
    capturePlace()
    stopFollowing()
    setFocus(false)
    closeAllPopovers()
    bar.destroy()
    autosave.reset()
    window.clearTimeout(contentsTimer)
    window.clearTimeout(placeTimer)
    window.cancelAnimationFrame(formatFrame)
    window.removeEventListener('beforeunload', unsaved)
    annotations?.()
    caret?.destroy()
    editor?.destroy()
  }, { once: true })
  // A very long chapter takes the browser a few seconds to lay out: say so before it starts.
  if (isLongChapter(chapter)) {
    const loading = progressNotice(t('editor.openingLongChapter'))
    loading.element.classList.add('editor-loading')
    paper.replaceChildren(loading.element)
    await nextPaint()
    if (signal.aborted) return
  }
  mountChapter(chapter)
  toolbarReady = true
  paintTarget()
  rememberEdition(edition)
  const waiting = takeOpenRequest()
  if (waiting) splitEditor.open(waiting.source, waiting.placement)
  registerLeave(flush)
  if (work.initialFocus?.() && !waiting && !storyJump && !targetChapterId && edition.source === 'blank' && editor.isEmpty) editor.view.focus()
  if (targetExists) capturePlace()
  else if (targetChapterId) showNotice(t('foreshadowing.missingChapter'))
  if (storyJump) {
    try { await goToStoryQuote(storyJump) } catch (cause) { if (!signal.aborted) showNotice(storageError(cause)) }
  }
  function revealTask(position?: TaskWorkLink['position']) {
    if (signal.aborted || editor.view.composing) return
    const reveal = position && selectPassage(editor, position)
    if (wb.end!.mode() === 'overlay') wb.end!.setOpen(false)
    editor.view.focus()
    if (reveal) editor.commands.scrollIntoView()
  }
  bindTaskEditor(edition, signal, async ({ chapterId, position }) => {
    if (!chapterId || !edition.chapters.some(item => item.id === chapterId)) throw new Error(t('tasks.missingTarget'))
    if (await switchChapter(chapterId)) revealTask(position)
  })
  if (targetExists && work.taskPosition) revealTask(work.taskPosition)
  void chapterWordCounts(edition).then((stored) => {
    if (signal.aborted) return
    stored.set(chapter.id, currentWords)
    words = stored
    refreshWords()
  }, () => {})
}
