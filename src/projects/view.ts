import { recordProjectExport } from '../web-storage'
import { t } from '../i18n'
import { formDialog } from '../dialogs'
import { bookPath, downloadFile, element, libraries } from '../ui'
import { showNotice } from '../undo'
import { storageError } from '../library'
import type { Book } from '../library'
import { chapterText } from '../documents/model'
import type { ProjectContents, ProjectRoot } from './model'
import { matchesProjectFile, writeProjectFile } from './web-save'
import { ProjectError, projectMime } from './model'

export function projectMessage(error: unknown) {
  if (error instanceof ProjectError && ['metadata', 'unsupported'].includes(error.code)) return t(`project.${error.code}`, [error.detail])
  return error instanceof ProjectError ? t(`project.${error.code}`) : storageError(error)
}

export function showProjectExport(root: ProjectRoot, title: string) {
  projectExportDialog([{ root, title }], false)
}

export function showProjectCopy(works: Book[]) {
  projectExportDialog(works.map(({ library, id, title }) => ({ root: { library, id }, title })), true)
}

// Directory handles never authorize a write. A native Save As choice is scoped
// to a single file, and existing projects need a second, content-aware decision.
async function acceptDestination(handle: FileSystemFileHandle, root: ProjectRoot, copyOnly: boolean) {
  const selected = await handle.getFile()
  const changed = () => new Error(t('webFolder.destinationChanged'))
  if (!selected.size) {
    return async () => {
      const current = await handle.getFile().catch(() => null)
      if (!current || current.size) throw changed()
    }
  }
  if (copyOnly) throw new Error(t('webFolder.chooseUnused'))
  const [{ readProject }, { folderBytesKey }] = await Promise.all([import('./archive'), import('./folder')])
  const previous = await readProject(selected).catch(() => null)
  if (!previous) throw new Error(t('webFolder.chooseUnused'))
  const prior = previous.manifest.root
  if (prior.id !== root.id || prior.library !== root.library) throw new Error(t('webFolder.unrelatedDestination'))
  const expected = await folderBytesKey(selected).catch(() => null)
  if (!expected) throw changed()
  const work = previous.data.books.find(book => book.id === prior.id)!
  const summary = t('project.summary', [work.title, previous.data.chapters.length, previous.data.editions.length, previous.data.files.length])
  const approved = await new Promise<boolean>(resolve => {
    let replace = false
    const dialog = formDialog(document.body, {
      title: t('webFolder.replaceTitle'), action: t('webFolder.replaceAction'), danger: true, keepActionsVisible: true,
      description: t('webFolder.replaceHelp'), fields: [element('p', '', summary), folderPreview(previous, selected.name)],
    }, async () => { replace = true })
    dialog.addEventListener('close', () => resolve(replace), { once: true })
  })
  if (!approved) throw new DOMException('Cancelled', 'AbortError')
  return async () => {
    if (!await matchesProjectFile(handle, selected, expected, folderBytesKey)) throw changed()
  }
}

function projectExportDialog(works: { root: ProjectRoot; title: string }[], copyOnly: boolean) {
  const choice = element('label', 'field-label', t('webFolder.work'))
  const select = element('select', 'title-input')
  choice.append(select)
  for (const { root, title } of works) {
    select.append(element('option', '', title + ' · ' + libraries[root.library].name + ' · ' + root.id.slice(0, 8)))
  }
  const label = element('label', 'field-label', t('project.filename'))
  const name = element('input', 'title-input')
  name.name = 'filename'; name.required = true; name.maxLength = 240
  const suffix = copyOnly ? '_' + new Date().toISOString().replace(/[:.]/g, '-') : ''
  function suggest() {
    const title = works[select.selectedIndex].title
    name.value = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180) + suffix + '.newworld'
  }
  select.addEventListener('change', suggest)
  suggest()
  label.append(name)
  formDialog(document.body, {
    title: copyOnly ? t('webFolder.saveAs') : t('project.export'), action: t('project.save'),
    description: copyOnly ? t('webFolder.newName') : undefined,
    fields: copyOnly ? [choice, label] : [label],
  }, async () => {
    const { root } = works[select.selectedIndex]
    const filename = /\.newworld$/i.test(name.value) ? name.value : `${name.value}.newworld`
    if (/[<>:"/\\|?*\x00-\x1f]/.test(filename) || !filename.trim()) throw new Error(t('project.badFilename'))
    try {
      // Invoke the browser's picker during the click, while user activation is available.
      const picker = (window as Window & { showSaveFilePicker?: (options: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker
      const handle = !window.newWorldDesktop?.saveProject && picker ? await picker.call(window, { suggestedName: filename, types: [{ description: 'New_World', accept: { [projectMime]: ['.newworld'] } }] }) : undefined
      const checkDestination = handle && await acceptDestination(handle, root, copyOnly)
      const { exportProject } = await import('./store')
      const blob = await exportProject(root)
      if (window.newWorldDesktop?.saveProject) {
        if (!await window.newWorldDesktop.saveProject(filename, new Uint8Array(await blob.arrayBuffer()))) return
      } else if (handle && checkDestination) {
        await writeProjectFile(handle, blob, checkDestination)
      } else downloadFile(blob, filename)
      if (!window.newWorldDesktop) recordProjectExport()
      showNotice(t(!window.newWorldDesktop?.saveProject && !handle ? 'webFolder.downloadRequested' : 'project.exported'))
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      throw new Error(projectMessage(error))
    }
  })
}

let beforeImport: () => Promise<boolean> = async () => true
let pending = Promise.resolve()
export function mountProjectImports(guard: () => Promise<boolean>) { beforeImport = guard }

function waitForDialogs() {
  if (!document.querySelector('dialog[open]')) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('dialog[open]')) { observer.disconnect(); resolve() }
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] })
  })
}

interface CheckedSource { name: string; verify: () => Promise<void> }

function folderPreview(contents: ProjectContents, name: string) {
  const box = element('div', 'web-folder-preview')
  box.append(element('strong', '', name))
  const { editions, chapters } = contents.data
  if (!chapters.length) return box
  const label = element('label', 'field-label', t('webFolder.chapter'))
  const choose = element('select', 'title-input')
  const text = element('p', 'web-folder-excerpt')
  const records = new Map(chapters.map((chapter) => [chapter.editionId + '/' + chapter.id, chapter]))
  for (const edition of editions) {
    for (const chapter of edition.chapters) {
      const key = edition.id + '/' + chapter.id
      const record = records.get(key)!
      const option = element('option', '', edition.name + ' · ' + chapter.title + ' · ' + t('webFolder.revision', [record.revision]))
      option.value = key
      choose.append(option)
    }
  }
  function paint() {
    const value = chapterText(records.get(choose.value)!.content).trim()
    text.textContent = value.slice(0, 240) + (value.length > 240 ? '…' : '')
  }
  label.append(choose)
  choose.addEventListener('change', paint)
  paint()
  box.append(label, text)
  return box
}

async function previewImport(file: Blob, source?: CheckedSource) {
  const [{ readProject }, { inspectConflicts, importProject }] = await Promise.all([import('./archive'), import('./store')])
  const contents = await readProject(file)
  const conflicts = await inspectConflicts(contents)
  const root = contents.data.books.find((b) => b.id === contents.manifest.root.id)!
  const conflict = conflicts.ids > 0 || conflicts.works > 0 || conflicts.originals > 0
  const summary = element('div', 'project-summary')
  summary.append(element('p', '', t('project.summary', [root.title, contents.data.chapters.length, contents.data.editions.length, contents.data.files.length])),
    element('p', 'dialog-help', t('project.library', [libraries[root.library].name])))
  summary.append(element('p', 'dialog-help', t('project.historySummary', [contents.data.revisions.length, contents.data.ideas.length, contents.data.trash.length])))
  summary.append(element('p','dialog-help',t('tasks.projectSummary',[contents.data.tasks.length,contents.data.taskAttachments.length])))
  if (conflict) summary.append(element('p', 'dialog-help', t('project.conflicts', [conflicts.works, conflicts.originals, conflicts.ids])))
  if (source) summary.append(folderPreview(contents, source.name))
  const choices = element('label', 'field-label', t('project.mode'))
  const mode = element('select', 'title-input')
  for (const [value, key] of [...(!conflict ? [['preserve', 'project.preserve']] : []), ['copy', 'project.copy'], ['skip', 'project.skip']]) {
    const option = element('option', '', t(key)); option.value = value; mode.append(option)
  }
  mode.name = 'mode'; choices.append(mode)
  summary.append(choices)
  await new Promise<void>((resolve) => {
    const dialog = formDialog(document.body, { title: t('project.importPreview'), action: t('project.confirm'), fields: [summary], keepActionsVisible: true }, async () => {
      if (mode.value === 'skip') return
      if (!await beforeImport()) throw new Error(t('project.saveFirst'))
      await source?.verify()
      try {
        const imported = await importProject(contents, mode.value as 'copy' | 'preserve')
        if (imported) { showNotice(t('project.imported')); location.hash = bookPath(imported.library, imported.id) }
      } catch (error) { throw new Error(projectMessage(error)) }
    })
    dialog.addEventListener('close', () => resolve(), { once: true })
  })
}
export function enqueueProject(file: () => Promise<Blob | null>, source?: CheckedSource) {
  const job = pending.then(async () => {
    await waitForDialogs()
    const picked = await file()
    if (picked) await previewImport(picked, source)
  })
  // Keep the queue usable after errors. A directory review surfaces its errors
  // inline alongside the selected file, other entry points use a global notice.
  pending = job.catch((error) => { if (!source) showNotice(projectMessage(error)) })
  return source ? job : pending
}
