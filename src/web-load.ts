import { t } from './i18n'

// A failed module URL can remain failed in the browser's module map for this
// document's lifetime. Vite also remembers CSS that it has already attempted.
// Always retry in a fresh document, preserving the existing work's route.
let editor: Promise<typeof import('./documents/editor-view')> | undefined
const requestEditor = () => editor ??= import('./documents/editor-view')

export function warmWebEditor(signal: AbortSignal, reading?: Promise<void>) {
  if (window.newWorldDesktop || editor || signal.aborted) return
  const warm = () => {
    if (editor || signal.aborted) return
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
    if (!navigator.onLine || document.hidden || connection?.saveData) return
    // The library remains usable even when the editor or a stylesheet is unavailable.
    void requestEditor().catch(() => {})
  }
  const schedule = () => {
    if (editor || signal.aborted) return
    if (window.requestIdleCallback) window.requestIdleCallback(warm, { timeout: 2000 })
    else window.setTimeout(warm, 0)
  }
  if (!reading) return schedule()
  // An idle callback can run while IndexedDB is still reading the source.
  // Let the preview lay out first. A short pause on a continuation's list
  // also lets the reader open an original without competing with the editor.
  // Explicit navigation to a draft always calls requestEditor immediately.
  void reading.then(() => {
    if (!editor && !signal.aborted) window.setTimeout(schedule, 1000)
  })
}

export async function loadEditor() {
  if (window.newWorldDesktop) return requestEditor()
  // A stalled connection can leave an import pending without firing an error.
  // A late module may warm this tab, but must not mount on a different page.
  let timer: number | undefined
  try {
    return await Promise.race([
      requestEditor(),
      new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 12_000) }),
    ])
  } catch {
    return undefined
  } finally {
    window.clearTimeout(timer)
  }
}

export async function canReloadWebApp() {
  if (!navigator.onLine) return false
  try {
    const response = await fetch(new URL('./version.json', document.baseURI), {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) return false
    const data = await response.json()
    return typeof data?.build === 'string' && data.build.length > 0
  } catch { return false }
}

/** Only for a startup or editor load failure, before an editable surface exists. */
export function reloadActions(parent: HTMLElement, signal?: AbortSignal, chapterPath?: string) {
  const actions = document.createElement('div')
  actions.className = 'version-actions'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.className = 'button button-primary'
  retry.textContent = t('webLoad.retry')
  const status = document.createElement('p')
  status.setAttribute('role', 'status')
  status.hidden = true
  retry.addEventListener('click', async () => {
    if (retry.disabled || signal?.aborted) return
    const route = location.href
    retry.disabled = true
    status.hidden = false
    status.textContent = t('webLoad.checking')
    const reachable = await canReloadWebApp()
    if (signal?.aborted || !retry.isConnected || route !== location.href) return
    if (!reachable) {
      status.textContent = t('webLoad.unavailable')
      retry.disabled = false
      return
    }
    // The router consumes an explicit chapter ID when it first opens a work.
    if (chapterPath) history.replaceState(null, '', chapterPath)
    location.reload()
  })
  actions.append(retry)
  parent.append(actions, status)
  return actions
}
