import { t } from './i18n'
import { listBooks } from './library'
import { button, element, link } from './ui'
import { enqueueProject, projectMessage, showProjectCopy } from './projects/view'
import type { FolderEntry, FolderProject } from './projects/folder'
import { checkedFolderFile, chooseFolder, folderChanges, folderState, folderSupported, forgetFolder, reconnectFolder } from './web-folder'
import { desktopDownloadUrl, persistenceState, requestPersistence } from './web-storage'

function when(time: number) {
  if (Number.isNaN(new Date(time).getTime())) return t('webFolder.unknownTime')
  return new Intl.DateTimeFormat(document.documentElement.lang || undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(time)
}

const quiet = 'button button-quiet button-small'
const primary = 'button button-primary button-small'

function projectActions() {
  const row = element('div', 'web-storage-row web-project-actions')
  const actions = element('div', 'settings-actions')
  const saveAs = button(t('webFolder.saveAs'), primary)
  const open = button(t('webFolder.open'), quiet)
  const file = element('input')
  file.type = 'file'
  file.accept = '.newworld'
  file.hidden = true
  const error = element('p', 'field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  actions.append(saveAs, open, link('#/settings/backup', t('webBackup.open'), quiet), file)
  row.append(element('p', 'web-storage-label', t('webFolder.copies')), element('p', 'dialog-help', t('webFolder.copiesHelp')), actions, error)
  saveAs.addEventListener('click', async () => {
    error.hidden = true
    saveAs.disabled = true
    try {
      const works = [...await listBooks('original'), ...await listBooks('reference')].filter((book) => !book.workId)
      if (!works.length) throw new Error(t('webFolder.noWorks'))
      if (row.isConnected) showProjectCopy(works)
    } catch (cause) {
      error.textContent = projectMessage(cause)
      error.hidden = false
    } finally {
      saveAs.disabled = false
    }
  })
  open.addEventListener('click', () => { error.hidden = true; file.click() })
  file.addEventListener('change', () => {
    const selected = file.files?.[0]
    file.value = ''
    if (selected) void enqueueProject(async () => selected)
  })
  return row
}

function folderRow(entry: FolderEntry, preview: (item: FolderProject) => void) {
  const row = element('li', 'web-folder-file')
  const name = element('strong', '', entry.name)
  row.append(name)
  if ('error' in entry) {
    row.append(element('p', 'web-storage-value', t('webFolder.unreadable')))
    if (entry.error) row.append(element('p', 'dialog-help', projectMessage(entry.error)))
    return row
  }
  const info = element('p', 'web-storage-value', t('webFolder.about', [entry.title, entry.chapters, when(entry.createdAt)]))
  if (entry.revisionRange) {
    const [min, max] = entry.revisionRange
    info.append(' · ', t('webFolder.revision', [min === max ? min : min + '–' + max]))
  }
  const notes = [t('webFolder.' + entry.local)]
  if (entry.changed) notes.push(t('webFolder.changed'))
  if (entry.variants) notes.push(t('webFolder.variants'))
  if (entry.duplicates) notes.push(t('webFolder.duplicates'))
  const status = element('p', 'web-folder-match', notes.join(' · '))
  if (entry.local === 'different' || entry.variants) status.dataset.conflict = 'true'
  const check = button(t('webFolder.preview'), quiet)
  check.setAttribute('aria-label', t('webFolder.preview') + ' ' + entry.name)
  check.addEventListener('click', () => preview(entry))
  row.append(info, status, check)
  return row
}

function folderReview() {
  const folder = element('div', 'web-storage-row web-storage-folder')
  const label = element('p', 'web-storage-label', t('webFolder.title'))
  const value = element('p', 'web-storage-value')
  value.setAttribute('role', 'status')
  const help = element('p', 'dialog-help', folderSupported() ? t('webFolder.help') : t('webFolder.unsupported'))
  const choose = button(t('webFolder.choose'), primary)
  const reconnect = button(t('webFolder.reconnect'), primary)
  const stop = button(t('webFolder.stop'), quiet)
  const actions = element('div', 'settings-actions')
  actions.append(choose, reconnect, stop)
  const error = element('p', 'field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const summary = element('p', 'dialog-help', t('webFolder.resultsHelp'))
  const list = element('ul', 'web-folder-results')
  list.setAttribute('aria-label', t('webFolder.results'))
  folder.append(label, value, help, actions, error, summary, list)

  let operation = 0
  let running = false
  function paint() {
    const supported = folderSupported()
    const current = folderState()
    const ready = current.permission === 'granted'
    choose.hidden = !supported
    reconnect.hidden = !supported || !current.name
    stop.hidden = !current.name
    stop.disabled = running && !current.scanning
    choose.textContent = current.name ? t('webFolder.change') : t('webFolder.choose')
    choose.className = current.name ? quiet : primary
    reconnect.textContent = ready ? t('webFolder.rescan') : t('webFolder.reconnect')
    if (!supported) value.textContent = t('webFolder.browserOnly')
    else if (!current.name) value.textContent = t('webFolder.none')
    else if (!ready) value.textContent = t('webFolder.needsPermission', [current.name])
    else if (current.scanning) value.textContent = t('webFolder.scanning', [current.name, current.checked])
    else if (current.checkedAt) value.textContent = t('webFolder.checked', [current.name, when(current.checkedAt), current.checked])
    else value.textContent = t('webFolder.ready', [current.name])
    list.hidden = summary.hidden = !current.entries.length || current.scanning
    if (list.hidden) list.replaceChildren()
    else if (list.childElementCount === 0) {
      const fragment = document.createDocumentFragment()
      for (const item of current.entries) {
        fragment.append(folderRow(item, (entry) => void run(() => enqueueProject(() => checkedFolderFile(entry), {
          name: entry.name, verify: async () => { await checkedFolderFile(entry) },
        }))))
      }
      list.replaceChildren(fragment)
    }
    choose.disabled = reconnect.disabled = running
    for (const button of list.querySelectorAll('button')) button.disabled = running
  }

  async function run(action: () => Promise<void>) {
    error.hidden = true
    const turn = ++operation
    running = true
    paint()
    try {
      await action()
    } catch (cause) {
      if (turn !== operation || (cause instanceof DOMException && cause.name === 'AbortError')) return
      error.textContent = cause instanceof DOMException && cause.name === 'NotAllowedError'
        ? t('webFolder.denied') : t('webFolder.failed', [projectMessage(cause)])
      error.hidden = false
    } finally {
      if (turn === operation) { running = false; paint() }
    }
  }
  choose.addEventListener('click', () => void run(chooseFolder))
  reconnect.addEventListener('click', () => void run(reconnectFolder))
  stop.addEventListener('click', () => void run(forgetFolder))
  folderChanges.addEventListener('change', paint)
  paint()
  return folder
}

/** Web-only part of Settings → Storage. */
export function mountWebStorageSettings(content: HTMLElement) {
  const warning = element('p', 'web-storage-warning', t('webStorage.notice'))
  warning.append(' ', link(desktopDownloadUrl, t('webStorage.getDesktop')))
  warning.querySelector('a')!.target = '_blank'

  const persistence = element('div', 'web-storage-row')
  const persistenceLabel = element('p', 'web-storage-label', t('webStorage.persistence'))
  const persistenceValue = element('p', 'web-storage-value')
  persistenceValue.setAttribute('role', 'status')
  const persist = button(t('webStorage.requestPersistence'), quiet)
  persist.hidden = true
  persistence.append(persistenceLabel, persistenceValue, persist)
  content.append(warning, persistence, projectActions(), folderReview())

  async function paintPersistence() {
    const granted = await persistenceState()
    persistenceValue.textContent = granted === null ? t('webStorage.persistenceUnsupported') : granted ? t('webStorage.persisted') : t('webStorage.notPersisted')
    persistenceValue.dataset.state = granted ? 'on' : 'off'
    persist.hidden = granted !== false
  }

  persist.addEventListener('click', () => void requestPersistence().then(paintPersistence))
  void paintPersistence()
}
