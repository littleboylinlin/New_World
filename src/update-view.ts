import { locale, t } from './i18n'
import { button, element } from './ui'
import { checkForUpdate, runningVersion } from './updates'
import type { UpdateResult } from './updates'

export function mountUpdateView(
  content: HTMLElement,
  saveBeforeLeaving: () => Promise<boolean>,
  openHelp: () => void,
  setBusy: (busy: boolean, allowClose?: boolean) => void,
) {
  const desktop = window.newWorldDesktop
  const macos = desktop?.platform === 'darwin'
  const macArch = desktop?.arch === 'arm64' ? 'Apple Silicon' : 'Intel'
  const platformLabel = macos ? `macOS ${macArch}` : desktop?.platform === 'linux' ? 'Linux' : 'Windows x64'
  const settings = document.querySelector<HTMLElement>('#settings')!
  const banner = document.querySelector<HTMLElement>('#update-banner')!
  document.querySelector('#app-version')!.textContent = runningVersion

  const currentVersion = element('p', 'update-version', t('update.runningVersion', [runningVersion, desktop ? ` · ${platformLabel}` : '']))
  if (window.__NEW_WORLD_TAURI__ && !desktop?.checkSignedUpdate) {
    content.append(currentVersion)
    return
  }
  const state = element('p', 'update-state')
  state.setAttribute('role', 'status')
  const check = button(t('update.checkForUpdates'), 'button button-primary')
  const controls = element('div', 'update-actions')
  controls.append(check)

  const release = element('section', 'update-release')
  release.hidden = true
  const notes = element('p', 'update-notes')
  const releaseLink = element('a', 'button button-quiet', t('update.viewGithubRelease'))
  releaseLink.target = '_blank'
  releaseLink.rel = 'noopener noreferrer'
  const update = button(desktop ? t('update.updateAndRestart') : t('update.reloadThisPage'), desktop ? 'button button-primary' : 'button button-quiet')
  update.hidden = desktop?.canInstallUpdates === false
  const releaseActions = element('div', 'update-actions')
  releaseActions.append(releaseLink, update)
  const updateError = element('p', 'field-error')
  updateError.setAttribute('role', 'alert')
  updateError.hidden = true
  const progress = element('progress', 'update-progress')
  progress.setAttribute('aria-label', t('update.installerDownloadProgress'))
  progress.hidden = true
  release.append(element('h4', '', t('update.releaseNotes')), notes, releaseActions, progress, updateError)
  if (!desktop) {
    content.append(currentVersion, element('p', 'dialog-help', t('webUpdate.automatic')))
    return
  }
  content.append(currentVersion, controls, state, release)

  const bannerMessage = element('p', 'update-banner-message')
  bannerMessage.setAttribute('role', 'status')
  const bannerActions = element('div', 'update-actions')
  const details = button(t('update.viewUpdate'), 'button button-primary button-small')
  const ignore = button(t('update.ignoreForNow'), 'button button-quiet button-small')
  bannerActions.append(details, ignore)
  banner.append(bannerMessage, bannerActions)

  let started = false
  let checking = false
  let updating = false
  let applying = false
  let offeredTag: string | undefined
  let installerTag: string | undefined
  let ignoredTag: string | undefined
  let transition = false

  function present(result: UpdateResult) {
    state.classList.toggle('update-state-error', result.kind === 'failed')
    release.hidden = result.kind !== 'available'
    updateError.hidden = true
    bannerMessage.setAttribute('role', 'status')
    transition = result.kind === 'available' && result.transition === true
    releaseLink.hidden = transition
    update.hidden = !transition && desktop?.canInstallUpdates === false
    if (desktop) update.textContent = t(transition ? 'update.exportAndOpenTauri' : 'update.updateAndRestart')
    offeredTag = result.kind === 'available' ? result.tag : undefined
    installerTag = result.kind === 'available' && (result.windows || result.macos || result.transition) ? result.tag : undefined
    banner.hidden = !offeredTag || offeredTag === ignoredTag
    switch (result.kind) {
      case 'available':
        state.textContent = t('update.newVersionAvailable', [result.tag])
        bannerMessage.textContent = state.textContent
        notes.textContent = transition
          ? [t('update.tauriHandoff'), result.notes].filter(Boolean).join('\n\n')
          : result.notes || t('update.thisReleaseHasNoReleaseNotes')
        releaseLink.href = result.url
        break
      case 'current': state.textContent = t('update.youAreUsingTheLatestVersion'); break
      case 'ahead': state.textContent = t('update.theRunningVersionIsNewerThanTheLatest', [desktop ? ` ${macos ? 'macOS' : 'Windows'} ` : '', result.tag]); break
      case 'unpublished': state.textContent = macos ? t('macUpdate.noInstaller', [macArch]) : desktop ? t('update.noVerifiableWindowsX64StableInstallerIsAvailable') : t('update.noComparableStableReleaseIsAvailableOnGithub'); break
      case 'failed': state.textContent = result.message; break
    }
  }

  async function runCheck() {
    if (checking || updating) return
    started = true
    checking = check.disabled = true
    release.hidden = true
    state.classList.remove('update-state-error')
    state.textContent = t('update.checkingForUpdates')
    try {
      present(await checkForUpdate())
    } finally {
      checking = check.disabled = false
    }
  }

  details.addEventListener('click', openHelp)
  check.addEventListener('click', () => { void runCheck() })
  ignore.addEventListener('click', () => {
    ignoredTag = offeredTag
    banner.hidden = true
    settings.focus()
  })
  function updateStatus(message: string) {
    bannerMessage.setAttribute('role', 'status')
    state.textContent = bannerMessage.textContent = message
  }

  const speedNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  desktop?.onUpdateProgress(({ tag, received, total, bytesPerSecond }) => {
    if (!updating || applying || tag !== installerTag) return
    progress.max = total
    progress.value = received
    const speed = Number.isFinite(bytesPerSecond) ? Math.max(0, bytesPerSecond) : 0
    const rate = speed >= 1024 * 1024 ? `${speedNumber.format(speed / (1024 * 1024))} MiB/s`
      : speed >= 1024 ? `${speedNumber.format(speed / 1024)} KiB/s` : `${speedNumber.format(speed)} B/s`
    updateStatus(t('update.downloading', [tag, Math.floor(100 * received / total), rate]))
  })

  update.addEventListener('click', async () => {
    const tag = installerTag
    if (updating || checking || (desktop && !tag)) return
    updating = check.disabled = update.disabled = ignore.disabled = true
    setBusy(true, true)
    updateError.hidden = true
    let restarting = false
    try {
      if (!await saveBeforeLeaving()) {
        throw new Error(desktop ? t('update.theCurrentTextIsNotSavedSaveIt') : t('update.theCurrentTextIsNotSavedSaveIt396'))
      }
      if (!desktop) {
        window.location.reload()
        return
      }
      banner.hidden = false
      progress.hidden = false
      progress.removeAttribute('value')
      updateStatus(t('update.preparingToDownload', [tag]))
      const downloaded = await desktop.downloadUpdate(tag!)
      if (!downloaded.ok) throw new Error(downloaded.message)
      if (downloaded.canceled) { updateStatus(t('update.newVersionAvailable', [tag])); return }

      applying = true
      setBusy(true)
      progress.hidden = true
      updateStatus(t(macos ? 'macUpdate.verified' : 'update.installerVerifiedSavingTextAndInstalling'))
      if (!await saveBeforeLeaving()) throw new Error(t('update.theCurrentTextIsNotSavedTheInstaller'))
      openHelp()
      if (transition) {
        if (!await desktop.openTauriTransition?.(tag!)) throw new Error(t('update.tauriExportFailed'))
        restarting = true
        updateStatus(t(macos ? 'macUpdate.ready' : 'update.tauriExportReady'))
        return
      }
      const installed = await desktop.installUpdate(tag!)
      if (!installed.ok) throw new Error(installed.message)
      restarting = true
      updateStatus(t(macos ? 'macUpdate.ready' : 'update.updatingAndRestartingNewWorld'))
    } catch (error) {
      const message = error instanceof Error ? error.message : t('update.theUpdateFailedTryAgainLater')
      updateError.textContent = message
      updateError.hidden = false
      if (desktop && tag) {
        state.textContent = t('update.newVersionAvailable', [tag])
        bannerMessage.setAttribute('role', 'alert')
        bannerMessage.textContent = message
      }
    } finally {
      if (!restarting) {
        applying = updating = check.disabled = update.disabled = ignore.disabled = false
        setBusy(false)
        progress.hidden = true
        banner.hidden = !offeredTag || offeredTag === ignoredTag
      }
    }
  })

  window.setTimeout(() => { if (!started) void runCheck() }, 0)
}
