import './styles.css'
import { initializeLanguage } from './i18n'
import { installFieldTyping } from './typing/field-typing'
import { introReady } from './intro'
import { storyRoutePrefix } from './story-settings/route'
import { installDesktopAdapter } from './desktop/tauri'

// Every text field, in the main window and the quick note window, shares one caret and reading box.
installFieldTyping()

async function start() {
  installDesktopAdapter()
  await import('./appearance')
  try {
    await initializeLanguage()
  } catch {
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
  else await import('./app')
}

void start()
