import { enqueueProject } from './projects/view'
import { t } from './i18n'
import { acceptedExtensions } from './formats'
import { FileImportPaused } from './file-import-storage'
import { importBook, storageError } from './library'
import type { LibraryId } from './library'
import { button, element } from './ui'
import { showWorkInformation } from './work-information-view'

export function bookImport(target: LibraryId | (() => Promise<LibraryId | null>), label: string, onImport: () => void, workId?: string) {
  const choose = button(label, 'button button-primary', 'plus')
  const input = element('input')
  input.type = 'file'
  input.multiple = true
  input.accept = typeof target === 'function' ? acceptedExtensions + ',.newworld' : acceptedExtensions
  input.hidden = true
  input.setAttribute('aria-label', t('bookImport.chooseBookFiles'))
  choose.addEventListener('click', () => input.click())
  const progress = element('section', 'import-notice')
  progress.hidden = true
  const summary = element('p')
  summary.setAttribute('role', 'status')
  const failures = element('ul')
  failures.setAttribute('aria-live', 'polite')
  const information = element('div', 'version-actions')
  const actions = element('div', 'import-controls')
  const cancel = button(t('bookImport.cancel'), 'button button-quiet button-small')
  const retry = button(t('bookImport.retry'), 'button button-quiet button-small')
  actions.append(cancel, retry)
  progress.append(summary, failures, actions, information)

  async function run(id: LibraryId, files: File[], projects: File[]) {
    choose.disabled = true
    progress.hidden = false
    failures.hidden = true
    failures.replaceChildren()
    information.replaceChildren()
    retry.hidden = true
    retry.onclick = null
    cancel.disabled = false
    cancel.hidden = false
    const controller = new AbortController()
    cancel.onclick = () => {
      cancel.disabled = true
      summary.textContent = t('bookImport.confirming')
      controller.abort()
    }
    let imported = 0
    let duplicates = 0
    let failed = 0
    let pending: File[] = []
    try {
      void navigator.storage?.persist?.().catch(() => {})
      for (const [index, file] of files.entries()) {
        if (controller.signal.aborted) { pending = files.slice(index); break }
        summary.textContent = t('bookImport.importing', [index + 1, files.length])
        try {
          const result = await importBook(id, file, workId, controller.signal)
          if (result.duplicate) {
            duplicates++
            failures.append(element('li', '', t('bookImport.matchesTheOriginalFileOfAndWasSkipped', [file.name, result.book.title])))
          } else {
            imported++
            if (!workId) {
              const edit = button(t('work.afterImport', [result.book.title]), 'button button-quiet button-small', 'edit')
              edit.addEventListener('click', () => showWorkInformation(result.book))
              information.append(edit)
            }
          }
        } catch (error) {
          if (error !== controller.signal.reason || !controller.signal.aborted) {
            failures.append(element('li', '', file.name + ' · ' + storageError(error)))
          }
          if (controller.signal.aborted || error instanceof FileImportPaused) {
            pending = files.slice(index)
            break
          }
          failed++
        }
      }
      // A previously unconfirmed commit may appear as a duplicate on retry.
      if (imported || duplicates) onImport()
      if (pending.length || (controller.signal.aborted && projects.length)) {
        summary.textContent = t('bookImport.paused', [imported, pending.length + projects.length])
        retry.hidden = false
        retry.onclick = () => { if (!choose.disabled) void run(id, pending, projects) }
      } else {
        summary.textContent = t('bookImport.importedBookS', [imported, duplicates ? t('bookImport.skippedDuplicateS', [duplicates]) : '', failed ? t('bookImport.fileSFailed', [failed]) : ''])
        if (!controller.signal.aborted) importProjects(projects)
      }
      failures.hidden = !failures.childElementCount
    } finally {
      choose.disabled = false
      cancel.hidden = true
      cancel.onclick = null
    }
  }

  function importProjects(projects: File[]) {
    for (const file of projects) void enqueueProject(async () => file)
  }
  input.addEventListener('change', async () => {
    const picked = Array.from(input.files ?? [])
    input.value = ''
    if (!picked.length || choose.disabled) return
    const projects = typeof target === 'function' ? picked.filter((file) => /\.newworld$/i.test(file.name)) : []
    const files = picked.filter((file) => !projects.includes(file))
    if (!files.length) { importProjects(projects); return }
    choose.disabled = true
    try {
      const id = typeof target === 'function' ? await target() : target
      if (id) await run(id, files, projects)
      else importProjects(projects)
    } finally { choose.disabled = false }
  })

  return { choose, input, progress }
}
