import './styles.css'
import { initializeLanguage, t } from './i18n'
import { introReady } from './intro'
import { prepareLegacyProfile } from './desktop/legacy-profile'
import { storyRoutePrefix } from './story-settings/route'
import { call, installDesktopAdapter } from './desktop/tauri'

async function start() {
  if (window.__NEW_WORLD_TAURI__?.label === 'provider') {
    const { startProviderHost } = await import('./desktop/provider-host')
    await startProviderHost()
    return
  }
  installDesktopAdapter()
  const tauriMain = window.__NEW_WORLD_TAURI__?.label === 'main'
  let credentials: Promise<void> | undefined
  if (tauriMain) {
    if (!await prepareLegacyProfile()) return
    const platform = window.newWorldDesktop?.platform
    if (platform === 'win32' || platform === 'darwin') {
      credentials = call<void>('legacyRecoverCredentials').catch(console.error)
    }
  }
  // Every text field in the main window and the quick note window uses the same caret and reading box.
  // Only start reading preferences after migration. Language IPC and the typing
  // module are independent of each other and of Windows credential recovery.
  const typing = import('./typing/field-typing').then(({ installFieldTyping }) => installFieldTyping())
  const language = initializeLanguage().then(() => true, (error) => {
    console.error('Could not initialize language', error)
    return false
  })
  const [loaded] = await Promise.all([language, typing, window.newWorldDesktop?.platform === 'win32' ? credentials : undefined])
  if (!loaded) {
    const panel = document.createElement('main')
    panel.className = 'shell main-content language-startup'
    panel.setAttribute('role', 'alert')
    const message = document.createElement('p')
    message.textContent = 'Unable to load the language pack. Check your connection and retry. / 无法加载语言包，请联网后重试。'
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'button button-primary'
    retry.textContent = 'Retry / 重试'
    retry.addEventListener('click', () => location.reload())
    panel.append(message, retry)
    document.body.replaceChildren(panel)
    introReady()
    return
  }
  // The desktop quick note window loads the same page with its own route and nothing else.
  if (window.newWorldDesktop && location.hash === '#/capture') await import('./capture-app')
  // A reading window (opened by the desktop app) shows one chapter or file on its own.
  else if (location.hash.startsWith('#/compare/')) await import('./reading-window')
  else if (location.hash.startsWith(storyRoutePrefix)) await import('./story-settings/window')
  else {
    // The browser may go offline after its first render. Desktop bundles already contain these files.
    if (!window.newWorldDesktop) {
      await Promise.all([
        import('@zip.js/zip.js'),
        import('./ai/guard'),
        import('./ai/story-manuscript'),
        import('./annotations/document-surface'),
        import('./projects/store'),
      ])
    }
    await import('./app')
    if (window.__NEW_WORLD_TAURI__?.updatedApp) {
      const { openDatabase } = await import('./library')
      await openDatabase()
      await call('confirmUpdatedAppReady')
    }
    if (window.__NEW_WORLD_TAURI__?.restoredApp) {
      const { showNotice } = await import('./undo')
      showNotice(t('macUpdate.restoredOldVersion'))
    }
    if (tauriMain) {
      await credentials
      const { showLegacyCredentialNotice } = await import('./desktop/legacy-credentials')
      await showLegacyCredentialNotice().catch(console.error)
    }
  }
}

void start()
