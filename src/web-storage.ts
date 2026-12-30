import { t } from './i18n'
import { cornerTip } from './corner-tips'
import { element } from './ui'
import { libraryChanges, openDatabase, resultOf } from './library'

const legacyExportKey = 'new-world:last-export'
const lastProjectKey = 'new-world:last-project-export'
const lastBackupKey = 'new-world:last-library-backup'
const lastInspectionKey = 'new-world:last-library-inspection'
const firstWorkKey = 'new-world:first-work-seen'
const reminderKey = 'new-world:backup-reminder'
const dismissedKey = reminderKey + ':dismissed'
const noticeKey = 'new-world:web-notice-seen'
export const backupReminderDays = 7
const dayMs = 24 * 60 * 60 * 1000
const interval = backupReminderDays * dayMs
export const desktopDownloadUrl = 'https://writenewworld.com/'

const session = new Map<string, string | null>()
function read(key: string) {
  if (session.has(key)) return session.get(key) ?? null
  try { return localStorage.getItem(key) } catch { return null }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    session.delete(key)
  } catch {
    session.set(key, value)
  }
}

function timestamp(key: string) {
  const value = Number(read(key))
  return Number.isSafeInteger(value) && value > 0 && value <= Date.now() ? value : 0
}

/** Asks the browser not to evict the library under storage pressure. Null where the API is missing. */
export async function requestPersistence(): Promise<boolean | null> {
  if (window.newWorldDesktop || !navigator.storage?.persist) return null
  try {
    return await navigator.storage.persisted() || await navigator.storage.persist()
  } catch {
    return false
  }
}

export async function persistenceState(): Promise<boolean | null> {
  if (window.newWorldDesktop || !navigator.storage?.persisted) return null
  try { return await navigator.storage.persisted() } catch { return false }
}

const summaryChanges = new EventTarget()

function record(key: string) {
  if (window.newWorldDesktop) return
  write(key, String(Date.now()))
  summaryChanges.dispatchEvent(new Event('change'))
}

export function recordProjectExport() { record(lastProjectKey) }
export function recordLibraryInspection() { record(lastInspectionKey) }

/** A ZIP was generated. A browser download cannot prove the file was kept or restored. */
export function recordLibraryBackup() {
  if (window.newWorldDesktop) return
  record(lastBackupKey)
  scheduleReminder()
}

export function webBackupSummary() {
  const summary = element('div', 'web-backup-summary')
  const dates = element('dl')
  dates.setAttribute('aria-live', 'polite')
  dates.setAttribute('aria-atomic', 'true')
  summary.append(dates, element('p', 'dialog-help', t('webBackup.evidence')))
  const formatter = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { dateStyle: 'medium', timeStyle: 'short' })
  function paint() {
    dates.replaceChildren()
    for (const [key, label, empty] of [
      [lastProjectKey, 'webBackup.lastProject', 'webBackup.unrecorded'],
      [lastBackupKey, 'webBackup.lastBackup', 'webBackup.unrecorded'],
      [lastInspectionKey, 'webBackup.lastInspection', 'webBackup.unchecked'],
    ]) {
      const time = timestamp(key)
      dates.append(element('dt', '', t(label)), element('dd', '', time ? formatter.format(time) : t(empty)))
    }
  }
  summaryChanges.addEventListener('change', paint)
  paint()
  return summary
}

export function backupReminderEnabled() {
  return read(reminderKey) !== 'off'
}

export const reminderChanges = new EventTarget()

export function setBackupReminder(enabled: boolean) {
  write(reminderKey, enabled ? null : 'off')
  reminderChanges.dispatchEvent(new Event('change'))
  scheduleReminder()
}

let active: ReturnType<typeof cornerTip> | undefined
let timer = 0
let generation = 0

function hideReminder() {
  active?.remove()
  active = undefined
}

function scheduleReminder() {
  void checkReminder().catch(() => {})
}

async function checkReminder() {
  const turn = ++generation
  window.clearTimeout(timer)
  if (!backupReminderEnabled()) return hideReminder()
  const now = Date.now()
  const generated = timestamp(lastBackupKey)
  // Older versions also set last-export for a single project or simply seeing a
  // work. On upgrade it signals an unknown history, never a successful ZIP.
  const baseline = generated || (read(legacyExportKey) ? 0 : timestamp(firstWorkKey))
  const due = Math.max(baseline, timestamp(dismissedKey)) + interval
  if (due > now) {
    hideReminder()
    timer = window.setTimeout(scheduleReminder, due - now)
    return
  }
  if (document.hidden) return
  const db = await openDatabase()
  const count = await resultOf(db.transaction('books').objectStore('books').count())
  if (turn !== generation || document.hidden) return
  if (!count) return hideReminder()
  if (!generated && !timestamp(firstWorkKey) && !read(legacyExportKey)) {
    // Start once the first work exists. This is not a backup timestamp.
    write(firstWorkKey, String(now))
    return scheduleReminder()
  }
  if (active) return
  const message = generated ? t('webBackup.reminder', [Math.floor((now - generated) / dayMs)]) : t('webBackup.noRecord')
  active = cornerTip('backup', message, [
    {
      label: t('webBackup.open'), primary: true,
      run: () => { hideReminder(); location.hash = '#/settings/backup' },
    },
    {
      label: t('webBackup.never'),
      run: () => setBackupReminder(false),
    },
  ], () => {
    active = undefined
    write(dismissedKey, String(Date.now()))
    scheduleReminder()
  })
}

function showFirstVisitNotice() {
  if (read(noticeKey)) return
  const tip = cornerTip('web-notice', t('webStorage.notice'), [
    { label: t('webStorage.getDesktop'), run: () => { window.open(desktopDownloadUrl, '_blank', 'noopener') } },
    { label: t('webStorage.understood'), primary: true, run: () => { write(noticeKey, '1'); tip.remove() } },
  ], () => write(noticeKey, '1'))
}

export function mountWebStorage() {
  if (window.newWorldDesktop) return
  void requestPersistence()
  showFirstVisitNotice()
  scheduleReminder()
  libraryChanges.addEventListener('update', scheduleReminder)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleReminder() })
  window.addEventListener('storage', ({ key }) => {
    if (!key) session.clear()
    else session.delete(key)
    if (!key || [lastProjectKey, lastBackupKey, lastInspectionKey].includes(key)) summaryChanges.dispatchEvent(new Event('change'))
    if (!key || key === reminderKey) reminderChanges.dispatchEvent(new Event('change'))
    if (!key || [lastBackupKey, reminderKey, dismissedKey, firstWorkKey].includes(key)) scheduleReminder()
  })
}
