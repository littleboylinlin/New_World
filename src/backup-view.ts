import { backupReminderDays, backupReminderEnabled, recordLibraryBackup, reminderChanges, setBackupReminder, webBackupSummary } from './web-storage'
import { locale, t } from './i18n'
import { confirmDialog, formDialog } from './dialogs'
import { BackupError, backupName, checkRestoreStorage, createBackup, isEncrypted, readBackup, restoreBackup } from './backup'
import type { BackupContents } from './backup'
import { checkFile } from './backup-inspection'
import type { SaveMigration } from './backup-inspection'
import { storageError } from './library'
import { button, downloadFile, element, link } from './ui'
import { writingFilter } from './navigation-preferences'
import { listSafetyCopies, preserveWebCopy, readSafetyCopy, removeSafetyCopy } from './restore-safety'

const frequencies: BackupFrequency[] = ['off', 'daily', 'weekly']
const retainedKinds: RetainedBackup[] = ['auto-backup', 'before-restore']
const backupLimits: BackupLimit[] = [5, 10, 20, null]
const webEncryptKey = 'new-world:backup-encrypt'
// Never silently undo a request for encryption when localStorage is full or blocked.
// This override holds a boolean for this window only, never a password.
let webEncryptionOverride: boolean | undefined
function webEncryption() {
  if (webEncryptionOverride === true) return { encrypted: true, temporary: true }
  try {
    const value = localStorage.getItem(webEncryptKey)
    if (value === null || value === '0' || value === '1') return { encrypted: value === '1', temporary: webEncryptionOverride !== undefined }
  } catch { /* A missing preference and an unreadable preference are different. */ }
  return { encrypted: webEncryptionOverride !== false, temporary: true }
}

let automaticFailure = ''
let running = false

async function exclusive<T>(work: () => Promise<T>) {
  if (running) throw new Error(t('backup.busy'))
  running = true
  try { return await work() } finally { running = false }
}

function worksText(works: number) {
  return t(works === 1 ? 'backup.worksOne' : 'backup.worksMany', [works])
}

function when(time: number) {
  return new Date(time).toLocaleString(locale, { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function passwordField(label: string, name: string) {
  const field = element('label', 'field-label', label)
  const input = element('input', 'title-input')
  input.type = 'password'
  input.name = name
  input.required = true
  input.maxLength = 256
  input.autocomplete = 'new-password'
  input.spellcheck = false
  field.append(input)
  return field
}

/** Asks for a new password twice. Resolves with it, or null when cancelled. */
function choosePassword(title: string) {
  return new Promise<string | null>((resolve) => {
    let chosen: string | null = null
    const dialog = formDialog(document.body, {
      title, action: t('backup.setPassword'), keepActionsVisible: true, description: t('backup.passwordHint'),
      fields: [passwordField(t('backup.password'), 'password'), passwordField(t('backup.confirmPassword'), 'confirm')],
    }, async (data) => {
      const password = String(data.get('password'))
      if (password !== String(data.get('confirm'))) throw new Error(t('backup.passwordsDiffer'))
      chosen = password
    })
    dialog.addEventListener('close', () => resolve(chosen), { once: true })
  })
}

/** Builds a backup with the current encryption setting. */
async function build(password: string | null) {
  return createBackup(password ?? undefined)
}

async function desktopPassword(state: BackupState) {
  if (!state.encrypt) return null
  const password = await window.newWorldDesktop!.getBackupPassword!()
  if (!password) throw new Error(t('backup.passwordMissing'))
  return password
}

type Flush = () => Promise<boolean>

async function writeDesktopZip(kind: 'backup' | RetainedBackup, state: BackupState, blob: Blob, rotate = true) {
  const desktop = window.newWorldDesktop!
  // The verified flag is sent only after a successful full read-back. Never trim raw transfers.
  const saved = await desktop.saveBackup!(backupName(new Date(), kind), new Uint8Array(await blob.arrayBuffer()), true, state.writeToken, rotate)
  window.dispatchEvent(new CustomEvent('new-world:backup-change'))
  return saved
}

async function desktopBackup(kind: 'backup' | 'before-restore', state: BackupState) {
  const { blob, summary, snapshot, empty } = await createBackup(await desktopPassword(state) ?? undefined, kind === 'before-restore')
  // Even an empty profile must verify and save its promised safety ZIP.
  // It is not evidence that an older manuscript can safely be evicted.
  const saved = await writeDesktopZip(kind, state, blob, kind !== 'before-restore' || !empty)
  return { saved, summary, snapshot }
}

/** The tray must flush the live editor too, including the last unfinished debounce. */
export async function backUpToFolder(flush: Flush) {
  return exclusive(async () => {
    if (!await flush()) throw new Error(t('settings.languageSaveRequired'))
    const { saved, summary } = await desktopBackup('backup', await window.newWorldDesktop!.getBackupState!())
    return t('backup.saved', [worksText(summary.works), saved.path])
  })
}

export function startAutomaticBackups(flush: Flush) {
  const desktop = window.newWorldDesktop
  if (!desktop?.getBackupState) return
  const check = async () => {
    if (running) return
    try {
      await exclusive(async () => {
        const state = await desktop.getBackupState!()
        if (!state.due) return
        if (!await flush()) throw new Error(t('settings.languageSaveRequired'))
        // An empty profile (for example before a migration) must not evict a
        // writer's old backups. Count all rows in the exact snapshot we packed,
        // including trash, independent tasks and writing days, not just books.
        const { blob, empty } = await createBackup(await desktopPassword(state) ?? undefined)
        if (!empty) await writeDesktopZip('auto-backup', state, blob)
        automaticFailure = ''
      })
    } catch (error) {
      automaticFailure = storageError(error)
    }
    window.dispatchEvent(new CustomEvent('new-world:backup-change'))
  }
  window.setTimeout(() => void check(), 20_000)
  window.setInterval(() => void check(), 10 * 60 * 1000)
}

export function mountBackupView(section: HTMLElement, saveBeforeLeaving: () => Promise<boolean>, setBusy: (busy: boolean) => void, loadNow = true) {
  const desktop = window.newWorldDesktop?.getBackupState ? window.newWorldDesktop : undefined
  let state: BackupState | undefined
  let latestRead = 0

  const heading = (text: string) => element('h4', 'appearance-heading', text)
  const radios = <T extends string>(label: string, name: string, values: readonly T[], text: (value: T) => string) => {
    const group = element('div', 'settings-options choice-options')
    group.setAttribute('role', 'radiogroup')
    group.setAttribute('aria-label', label)
    const inputs = values.map((value) => {
      const item = element('label', 'settings-option')
      const input = element('input')
      input.type = 'radio'
      input.name = name
      input.value = value
      item.append(input, element('span', '', text(value)))
      group.append(item)
      return input
    })
    return { group, inputs }
  }

  const frequencyText = (value: BackupFrequency) => ({ off: t('backup.off'), daily: t('backup.daily'), weekly: t('backup.weekly') })[value]
  const frequency = radios(t('backup.automatic'), 'backup-frequency', frequencies, frequencyText)

  const location = element('div', 'storage-location-box backup-location')
  const locationBadge = element('span', 'storage-badge')
  const locationPath = element('code', 'storage-path')
  location.append(locationBadge, locationPath)
  const chooseFolder = button(t('backup.chooseFolder'), 'button button-quiet button-small')
  const resetFolder = button(t('backup.defaultFolder'), 'button button-quiet button-small')
  const showFolder = button(t('backup.showFolder'), 'button button-quiet button-small')
  const folderActions = element('div', 'settings-actions')
  folderActions.append(chooseFolder, resetFolder, showFolder)

  const retention = element('div', 'backup-retention')
  const retentionRows = retainedKinds.map((kind) => {
    const row = element('div', 'backup-retention-row')
    const label = element('label', 'field-label', t(`backup.retain.${kind}`))
    const select = element('select', 'title-input')
    for (const limit of backupLimits) select.add(new Option(limit === null ? t('backup.unlimited') : t('backup.copies', [limit]), String(limit)))
    label.append(select)
    const excess = element('div', 'settings-actions backup-excess')
    const description = element('span', 'dialog-help')
    const clean = button(t('backup.clean'), 'button button-quiet button-small', 'trash')
    excess.append(description, clean)
    row.append(label, excess)
    retention.append(row)
    select.onchange = () => {
      const limit = backupLimits.find((choice) => String(choice) === select.value)
      if (limit !== undefined) void changeRetention(kind, limit)
    }
    clean.onclick = () => { if (state) void changeRetention(kind, state.retention[kind]) }
    return { kind, select, excess, description }
  })

  const encryption = radios(t('backup.encryption'), 'backup-encryption', ['plain', 'encrypted'] as const,
    (value) => value === 'plain' ? t('backup.plain') : t('backup.encrypted'))
  encryption.group.classList.remove('choice-options')
  const changePassword = button(t('backup.changePassword'), 'button button-quiet button-small')

  const preferenceWarning = element('p', 'dialog-help backup-preference-warning', t('backup.preferenceTemporary'))
  preferenceWarning.hidden = true
  preferenceWarning.setAttribute('role', 'status')
  const last = element('p', 'dialog-help backup-last')
  const backupNow = button(t('backup.now'), 'button button-primary', 'backup')
  const restore = button(t('backup.restore'), 'button button-quiet', 'undo')
  const check = button(t('check.choose'), 'button button-quiet', 'check')
  const actions = element('div', 'settings-actions')
  actions.append(backupNow, check, restore)
  const checkHelp = element('p', 'dialog-help backup-check-help', t('check.hint'))
  const status = element('p', 'settings-state backup-state')
  status.setAttribute('role', 'status')
  const error = element('p', 'field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true

  const settingsError = element('p', 'field-error')
  settingsError.setAttribute('role', 'alert')
  const retry = button(t('backup.retrySettings'), 'button button-quiet button-small', 'reload')
  settingsError.hidden = retry.hidden = true
  retry.onclick = async () => {
    retry.disabled = true
    try {
      await refresh()
      if (state) backupNow.focus()
    } finally { retry.disabled = false }
  }

  if (desktop) {
    section.append(settingsError, retry, heading(t('backup.automatic')), frequency.group, heading(t('backup.location')), location, folderActions)
    if (desktop.planBackupRetention && desktop.applyBackupRetention) {
      section.append(heading(t('backup.retention')), retention, element('p', 'dialog-help', t('backup.manualRetained')))
    }
  }
  section.append(heading(t('backup.encryption')), encryption.group, changePassword, preferenceWarning, last, actions, status, error, checkHelp,
    ...(desktop ? [] : [element('p', 'dialog-help', t('backup.webHint'))]))
  if (!desktop) {
    const reminder = element('label', 'appearance-check')
    const toggle = element('input')
    toggle.type = 'checkbox'
    toggle.checked = backupReminderEnabled()
    toggle.addEventListener('change', () => setBackupReminder(toggle.checked))
    reminderChanges.addEventListener('change', () => { toggle.checked = backupReminderEnabled() })
    reminder.append(toggle, element('span', '', t('webBackup.setting', [backupReminderDays])))
    section.append(heading(t('webBackup.title')), reminder)
    section.append(webBackupSummary())
  }

  const safety = element('div', 'backup-safety')
  if (!desktop) section.append(safety)

  async function showSafetyCopies() {
    if (desktop) return
    try {
      const copies = await listSafetyCopies()
      safety.replaceChildren()
      if (!copies.length) return
      safety.append(heading(t('backup.safetyList')), element('p', 'dialog-help', t('backup.safetyHelp')))
      for (const copy of copies) {
        const { size, id, createdAt, works, encrypted } = copy
        const row = element('div', 'settings-actions')
        const label = when(createdAt)
        const download = button(t('backup.downloadSafety', [label]), 'button button-quiet button-small', 'download')
        download.onclick = () => void task(async () => downloadFile(await readSafetyCopy(copy), backupName(new Date(createdAt), 'before-restore')))
        const remove = button(t('shelf.delete'), 'button button-quiet button-small', 'trash')
        remove.setAttribute('aria-label', t('backup.removeSafety', [label]))
        remove.onclick = async () => {
          if (await confirmDialog(t('backup.removeSafety', [label]), [t('backup.removeWarning')], t('shelf.delete'), true)) {
            await task(() => removeSafetyCopy(id))
          }
        }
        const info = t('backup.safetyInfo', [works, t(encrypted ? 'backup.encrypted' : 'backup.plain'), (size / 1024 / 1024).toFixed(2)])
        row.append(download, element('span', 'dialog-help', info), remove)
        safety.append(row)
      }
    } catch {
      safety.replaceChildren(element('p', 'dialog-help', t('backup.safetyUnavailable')))
    }
  }

  function fail(cause: unknown) {
    status.textContent = ''
    if (cause instanceof BackupError) {
      checkHelp.textContent = t(cause.problem === 'tooLarge' ? 'check.limitHelp'
        : cause.problem === 'format' ? 'check.invalidHelp' : 'check.hint')
    }
    error.textContent = cause instanceof BackupError ? cause.message : storageError(cause)
    error.hidden = false
  }

  function paint() {
    const preference = desktop ? { encrypted: Boolean(state?.encrypt), temporary: false } : webEncryption()
    const { encrypted } = preference
    preferenceWarning.hidden = !preference.temporary
    for (const input of encryption.inputs) input.checked = (!desktop || !!state) && input.value === (encrypted ? 'encrypted' : 'plain')
    changePassword.hidden = !desktop || !encrypted
    if (!desktop) {
      last.hidden = true
      return
    }
    for (const input of frequency.inputs) {
      input.checked = input.value === state?.frequency
      input.disabled = !state
    }
    for (const input of encryption.inputs) input.disabled = !state || (input.value === 'encrypted' && !state.canEncrypt && !state.encrypt)
    // A lost plan is not evidence for a default folder or plaintext. Keep
    // standalone checks available without allowing a write or replacement.
    chooseFolder.disabled = showFolder.disabled = backupNow.disabled = restore.disabled = !state
    locationBadge.textContent = !state ? '' : state.custom ? t('backup.customBadge') : t('backup.defaultBadge')
    locationPath.textContent = state?.folder ?? ''
    resetFolder.disabled = !state?.custom
    for (const { kind, select, excess, description } of retentionRows) {
      const count = state?.excess[kind] ?? 0
      select.value = state ? String(state.retention[kind]) : ''
      select.disabled = !state
      excess.hidden = !count
      description.textContent = t('backup.excess', [count])
    }
    last.hidden = !state
    last.textContent = automaticFailure
      ? t('backup.automaticFailed', [automaticFailure])
      : state?.lastAutomatic ? t('backup.lastAutomatic', [when(state.lastAutomatic)]) : t('backup.noAutomaticYet')
    last.classList.toggle('field-error', Boolean(automaticFailure))
  }

  async function refresh() {
    if (desktop) {
      const read = ++latestRead
      try {
        const next = await desktop.getBackupState!()
        if (read !== latestRead) return
        state = next
        settingsError.hidden = retry.hidden = true
        settingsError.textContent = ''
      } catch (cause) {
        if (read !== latestRead) return
        state = undefined
        settingsError.textContent = storageError(cause)
        settingsError.hidden = retry.hidden = false
      }
    }
    paint()
    await showSafetyCopies()
  }

  async function task(work: () => Promise<void>) {
    setBusy(true)
    error.hidden = true
    try {
      await work()
    } catch (cause) {
      fail(cause)
    } finally {
      setBusy(false)
      await refresh()
    }
  }

  // Automatic and tray saves can run while the settings page is interactive.
  // Serialize changes to the destination, retention schedule and encryption
  // with all backup writes, including confirmation after an asynchronous dialog.
  function changeSetting(work: () => Promise<void>) {
    return task(() => exclusive(work))
  }

  async function changeRetention(kind: RetainedBackup, limit: BackupLimit) {
    await task(async () => {
      const plan = await desktop!.planBackupRetention!(kind, limit)
      const apply = () => exclusive(async () => {
        state = await desktop!.applyBackupRetention!(kind, limit, plan.token)
        status.textContent = t('editor.saved')
        paint()
      })
      if (!plan.files.length) { await apply(); return }
      const files = element('ul', 'backup-prune-files')
      for (const name of plan.files) {
        const item = element('li')
        item.append(element('code', '', name))
        files.append(item)
      }
      formDialog(document.body, {
        title: t('backup.cleanTitle'), action: t('backup.clean'),
        description: t('backup.cleanConfirm', [plan.files.length]), fields: [files], danger: true,
      }, apply)
    })
  }

  for (const input of frequency.inputs) {
    input.addEventListener('change', () => void changeSetting(async () => {
      state = await desktop!.setBackupFrequency!(input.value as BackupFrequency)
      status.textContent = t('editor.saved')
    }))
  }
  chooseFolder.addEventListener('click', () => void changeSetting(async () => {
    const next = await desktop!.chooseBackupFolder!()
    if (next) { state = next; status.textContent = t('backup.folderChanged') }
  }))
  resetFolder.addEventListener('click', () => void changeSetting(async () => {
    state = await desktop!.resetBackupFolder!()
    status.textContent = t('backup.folderChanged')
  }))
  showFolder.addEventListener('click', () => void task(async () => { await desktop!.showBackupFolder!() }))

  async function enableEncryption() {
    const password = await choosePassword(t('backup.setPasswordTitle'))
    if (password === null) return paint()
    await changeSetting(async () => {
      state = await desktop!.setBackupPassword!(password)
      status.textContent = t('backup.encryptionOn')
    })
  }
  for (const input of encryption.inputs) {
    input.addEventListener('change', () => {
      const encrypt = input.value === 'encrypted'
      if (!desktop) {
        webEncryptionOverride = encrypt
        try {
          const value = encrypt ? '1' : '0'
          localStorage.setItem(webEncryptKey, value)
          if (localStorage.getItem(webEncryptKey) === value) webEncryptionOverride = undefined
        } catch { /* The current window keeps the explicit choice and explains its scope. */ }
        status.textContent = encrypt ? t('backup.encryptionOnWeb') : t('backup.encryptionOff')
        return paint()
      }
      if (encrypt) return void enableEncryption()
      void changeSetting(async () => {
        state = await desktop.setBackupPassword!(null)
        status.textContent = t('backup.encryptionOff')
      })
    })
  }
  changePassword.addEventListener('click', () => void enableEncryption())

  // Another tab can enable password protection while this one is waiting for
  // confirmation, encoding a ZIP or storing its blocks. Never downgrade an
  // encrypted request and do not publish an unprotected result after a change.
  function checkEncryption(protectedCopy: boolean) {
    if (!protectedCopy && (encryption.inputs[1]!.checked || webEncryption().encrypted)) {
      paint()
      throw new Error(t('backup.preferenceChanged'))
    }
  }

  backupNow.addEventListener('click', () => void (async () => {
    let password: string | null = null
    if (!desktop && (encryption.inputs[1]!.checked || webEncryption().encrypted)) {
      password = await choosePassword(t('backup.passwordForBackup'))
      if (password === null) return
    }
    await task(() => exclusive(async () => {
      status.textContent = t('backup.working')
      if (!await saveBeforeLeaving()) throw new Error(t('settings.languageSaveRequired'))
      const name = backupName(new Date())
      if (desktop) {
        const { saved, summary } = await desktopBackup('backup', await desktop.getBackupState!())
        state = saved.state
        status.textContent = t('backup.saved', [worksText(summary.works), saved.path])
      } else {
        const { blob, summary } = await build(password)
        checkEncryption(!!password)
        const url = URL.createObjectURL(blob)
        const anchor = element('a')
        anchor.href = url
        anchor.download = name
        document.body.append(anchor)
        anchor.click()
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
        recordLibraryBackup()
        status.textContent = t('backup.downloaded', [worksText(summary.works), name])
      }
    }))
  })())

  function confirmRestore(contents: BackupContents, openedWith?: string) {
    const { summary } = contents
    const chapters = t(summary.chapters === 1 ? 'backup.chaptersOne' : 'backup.chaptersMany', [summary.chapters])
    const taskCount = contents.taskData?.tasks.length
    const tasks = taskCount === undefined ? t('tasks.backupKeep') : t(taskCount === 1 ? 'tasks.backupReplaceOne' : 'tasks.backupReplace', [taskCount])
    const encryptCopy = !desktop && (encryption.inputs[1]!.checked || webEncryption().encrypted)
    const extra = encryptCopy ? ' ' + t(openedWith ? 'backup.protectSamePassword' : 'backup.protectNewPassword') : ''
    formDialog(document.body, {
      title: t('backup.restoreTitle'), action: t('backup.restoreConfirm'), keepActionsVisible: true, danger: true,
      description: t('backup.restoreDescription', [when(summary.createdAt), worksText(summary.works), chapters]) + ' ' + tasks
        + (desktop ? ` ${t('backup.restoreSafety')}` : ` ${t('backup.restoreWebWarning')}`) + extra,
    }, async () => {
      setBusy(true)
      try {
        if (!await saveBeforeLeaving()) throw new Error(t('settings.languageSaveRequired'))
        await exclusive(async () => {
          await checkRestoreStorage(contents)
          let snapshot
          try {
            if (desktop) {
              snapshot = (await desktopBackup('before-restore', await desktop.getBackupState!())).snapshot
            } else {
              checkEncryption(encryptCopy)
              const password = encryptCopy ? openedWith ?? await choosePassword(t('backup.protectPassword')) : undefined
              if (password === null) throw new Error(t('backup.protectCancelled'))
              const copy = await createBackup(password, true)
              snapshot = copy.snapshot
              const guard = () => checkEncryption(!!password)
              guard()
              if (!copy.empty) {
                await preserveWebCopy(copy.blob, copy.summary.works, !!password, guard)
              }
            }
          } catch (cause) {
            throw new Error(t('backup.protectionFailed', [storageError(cause)]))
          }
          await restoreBackup(contents, snapshot)
        })
        const archived = contents.books.filter(book => !book.workId && book.archivedAt).length
        try {
          sessionStorage.setItem('new-world:restored', JSON.stringify({
            works: summary.works, archived, tasks: !!taskCount, ideas: !!contents.ideas?.length,
          }))
        } catch { /* Only the notice is lost. */ }
        // Start again from the home page without leaving through the current view, which no longer exists.
        // The library has committed. A desktop window restart can now fail
        // independently. Never reopen the destructive prompt as if it had failed.
        status.textContent = t('backup.reopenRestored')
        try {
          history.replaceState(null, '', '#/')
        } catch {
          try { window.location.hash = '#/' } catch { /* The user can still restart manually. */ }
        }
        if (desktop?.reloadForLanguage) {
          try {
            await desktop.reloadForLanguage()
            return
          } catch { /* Fall back to reloading this view from disk. */ }
        }
        try { window.location.reload() } catch { /* Keep the committed-state notice visible. */ }
      } finally {
        setBusy(false)
        void showSafetyCopies()
      }
    })
  }

  // Rescue never rewrites the source. Keep an encrypted input's password,
  // but apply the current protection setting when converting a plain ZIP.
  const saveMigration: SaveMigration = (encrypted, create) => exclusive(async () => {
    if (desktop) {
      const settings = await desktop.getBackupState!()
      const password = encrypted ? undefined : await desktopPassword(settings)
      const blob = await create(password ?? undefined)
      const saved = await desktop.saveBackup!(backupName(new Date()), new Uint8Array(await blob.arrayBuffer()), true, settings.writeToken)
      return t('check.savedCopy', [saved.path])
    }
    const protect = !encrypted && (encryption.inputs[1]!.checked || webEncryption().encrypted)
    const password = protect ? await choosePassword(t('check.migratePassword')) : undefined
    if (password === null) return
    const blob = await create(password)
    checkEncryption(encrypted || !!password)
    const name = backupName(new Date()).replace('.zip', '-recovered.zip')
    downloadFile(blob, name)
    return t('check.downloadCopy', [name])
  })

  async function open(file: Blob, inspection = false) {
    error.hidden = true
    checkHelp.textContent = t('check.hint')
    status.textContent = t('check.reading')
    const read = async (password?: string) => {
      if (inspection) return checkFile(file as File, password, saveMigration)
      const contents = await readBackup(file, password)
      return () => confirmRestore(contents, password)
    }
    try {
      if (!(inspection && file instanceof File && /\.newworld$/i.test(file.name)) && await isEncrypted(file)) {
        formDialog(document.body, {
          title: t('backup.enterPasswordTitle'), action: t('backup.open'), keepActionsVisible: true, description: t('backup.enterPasswordHint'),
          fields: [passwordField(t('backup.password'), 'password')],
        }, async (data) => {
          try {
            const show = await read(String(data.get('password')))
            window.setTimeout(show)
          } catch (error) {
            if (error instanceof BackupError && error.problem === 'tooLarge') {
              throw new Error(error.message + ' ' + t('check.limitHelp'))
            }
            throw error
          }
        })
        return
      }
      const show = await read()
      show()
    } finally { status.textContent = '' }
  }

  // The web version picks the file with a file input that exists only while the picker is open.
  function pickFile(inspection = false) {
    const input = element('input')
    input.type = 'file'
    input.accept = inspection ? '.newworld,.zip,application/zip' : '.zip,application/zip'
    input.hidden = true
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      input.remove()
      if (file) void task(() => open(file, inspection))
    })
    input.addEventListener('cancel', () => input.remove())
    section.append(input)
    input.click()
  }

  check.onclick = () => pickFile(true)
  section.addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
  })
  section.addEventListener('drop', event => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    event.stopPropagation()
    if (section.closest('fieldset:disabled') || document.querySelector('dialog[open]')) return
    const files = event.dataTransfer.files
    if (files.length !== 1) { fail(new Error(t('check.oneFile'))); return }
    void task(() => open(files[0], true))
  })
  restore.addEventListener('click', () => {
    if (!desktop) return pickFile()
    void task(() => exclusive(async () => {
      const picked = await desktop.openBackup!()
      if (picked) await open(new Blob([picked.bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }))
    }))
  })

  if (!desktop) window.addEventListener('storage', event => {
    if (event.key === webEncryptKey || event.key === null) paint()
  })
  window.addEventListener('new-world:backup-change', () => void refresh())
  if (desktop) paint()
  if (loadNow) void refresh()
  return refresh
}

/** After a restore the page reloads; this tells the reader it worked. */
export function restoredNotice() {
  try {
    const stored = sessionStorage.getItem('new-world:restored')
    if (stored === null) return null
    sessionStorage.removeItem('new-world:restored')
    const data = JSON.parse(stored)
    const { works, archived, tasks, ideas } = typeof data === 'number' ? { works: data, archived: 0 } : data
    if (!Number.isSafeInteger(works) || !Number.isSafeInteger(archived) || archived < 0 || archived > works) return null
    const result = element('div', 'notice restore-result')
    const summary = element('span', '', t('backup.restored', [worksText(works)]))
    summary.setAttribute('role', 'status')
    result.append(summary)
    const active = works - archived
    if (active || (!works && !tasks && !ideas)) {
      const title = active ? t(active === 1 ? 'backup.viewActiveOne' : 'backup.viewActiveMany', [active]) : t('navigation.writing')
      const writing = link('#/writing', title, 'button button-quiet')
      writing.addEventListener('click', () => writingFilter.set('all'))
      result.append(writing)
    }
    if (archived) result.append(link('#/archive', t(archived === 1 ? 'backup.viewArchivedOne' : 'backup.viewArchivedMany', [archived]), 'button button-quiet'))
    if (!works && tasks) result.append(link('#/notes/tasks', t('notes.tasks'), 'button button-quiet'))
    if (!works && ideas) result.append(link('#/notes/ideas', t('ideas.title'), 'button button-quiet'))
    return result
  } catch {
    return null
  }
}
