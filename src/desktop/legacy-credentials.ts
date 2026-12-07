import { t } from '../i18n'
import { button, element } from '../ui'
import { call } from './tauri'

export async function showLegacyCredentialNotice() {
  const notice = await call<{ model: boolean; backup: boolean }>('legacyCredentialNotice')
  if (!notice.model && !notice.backup) return

  const dialog = element('dialog', 'manage-dialog')
  const form = element('form', 'manage-form')
  const title = element('h2', '', t('migration.credentialsTitle'))
  title.id = 'legacy-credential-notice-title'
  dialog.setAttribute('aria-labelledby', title.id)
  form.append(title, element('p', 'dialog-help', t('migration.credentialsExplanation')))
  if (notice.model) form.append(element('p', 'dialog-help', t('migration.credentialsModel')))
  if (notice.backup) form.append(element('p', 'dialog-help', t('migration.credentialsBackup')))
  const error = element('p', 'field-error')
  error.hidden = true
  error.setAttribute('role', 'alert')
  const done = button(t('migration.credentialsAcknowledge'), 'button button-primary')
  done.type = 'submit'
  const controls = element('div', 'dialog-controls')
  controls.append(done)
  form.append(error, controls)
  dialog.append(form)
  document.body.append(dialog)

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    done.disabled = true
    error.hidden = true
    try {
      await call('acknowledgeLegacyCredentialNotice')
      dialog.close()
    } catch {
      error.textContent = t('settings.settingsCouldNotBeSavedTryAgain')
      error.hidden = false
      done.disabled = false
    }
  })
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
  dialog.showModal()
  done.focus()
}
