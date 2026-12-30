import type { ProviderMethods } from '../../shared/ai-provider/types.mjs'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { readFile, writeFile } from './file-transfer'

type Desktop = NonNullable<Window['newWorldDesktop']>
type Host = Pick<Desktop, 'platform' | 'arch'> & {
  label: string; version: string; signedUpdates: boolean; webPanes: boolean; updatedApp: boolean; restoredApp: boolean
  profileReady?: boolean; language?: { locale: string; sha256: string }
}

declare global {
  interface Window {
    __NEW_WORLD_TAURI__?: Host
  }
}

export async function call<T>(method: string, ...args: unknown[]): Promise<T> {
  try {
    return await invoke<T>('desktop_call', { method, args })
  } catch (cause) {
    throw cause instanceof Error ? cause : new Error(String(cause))
  }
}

export function send(method: string, ...args: unknown[]) {
  void call(method, ...args).catch((error) => console.error(method, error))
}

const subscriptions = new Set<Promise<unknown>>()

export function on<T>(event: string, listener: (payload: T) => void) {
  let active = true
  const registration = listen<T>(`new-world:${event}`, ({ payload }) => {
    if (active) listener(payload)
  })
  subscriptions.add(registration)
  void registration.catch(console.error).finally(() => subscriptions.delete(registration))
  return () => {
    active = false
    void registration.then((stop) => stop(), () => {})
  }
}

export function installDesktopAdapter() {
  const host = window.__NEW_WORLD_TAURI__
  if (window.newWorldDesktop || !host || !isTauri()) return
  let selected: { ticket: string; text: string; spelling?: Range } | undefined

  async function update(method: string, tag: string) {
    try {
      return await call<Awaited<ReturnType<Desktop['downloadUpdate']>>>(method, tag)
    } catch (error) {
      console.error(method, error)
      return {
        ok: false as const,
        message: document.documentElement.lang === 'zh-CN'
          ? '无法验证或安装签名更新，请重试。'
          : 'The signed update could not be verified or installed. Try again.',
      }
    }
  }

  async function moveStorage(method: string) {
    const result = await call<StorageResult | null>(method)
    if (result?.restart) window.setTimeout(() => send('restartForStorage'), 200)
    return result
  }

  window.newWorldDesktop = {
    platform: host.platform,
    arch: host.arch,
    canInstallUpdates: host.signedUpdates,
    checkSignedUpdate: host.signedUpdates ? () => call('checkSignedUpdate') : undefined,
    async reportReady() {
      await Promise.resolve()
      await Promise.allSettled(subscriptions)
      send('reportReady')
    },
    onSettingsRequested: (listener) => on('open-settings', listener),
    getLanguage: () => call('getLanguage'),
    setLanguage: (locale) => call('setLanguage', locale),
    reloadForLanguage: () => call('reloadForLanguage'),
    downloadUpdate: (tag) => update('downloadSignedUpdate', tag),
    installUpdate: (tag) => update('installSignedUpdate', tag),
    onUpdateProgress: (listener) => on('update-progress', listener),
    savePdf: ['win32', 'darwin', 'linux'].includes(host.platform) ? (name, margin) => call('savePdf', name, margin) : undefined,
    taskReminders: host.platform === 'darwin' && host.label === 'main' ? {
      permission: () => call('taskReminderPermission'),
      requestPermission: () => call('requestTaskReminderPermission'),
      show: (body, tag) => call('showTaskReminder', { body, tag }),
    } : undefined,
    openProject: async () => readFile(await call('openProject')),
    readProject: async (token) => {
      const file = await readFile(await call('readProject', token))
      if (!file) throw new Error('Invalid project request')
      return file
    },
    saveProject: async (name, bytes) => {
      const id = await call<string | null>('saveProject', name, bytes.length)
      return id ? writeFile(id, bytes, 'finishProject') : false
    },
    async downloadFile(blob, filename) {
      const id = await call<string | null>('saveDownload', filename, blob.size)
      if (id) await writeFile(id, blob, 'finishDownload')
    },
    onCommand: (listener) => {
      on('command', listener)
      if (host.label === 'main') on<string>('selection-idea', (ticket) => {
        if (ticket !== selected?.ticket) return
        const { text } = selected
        selected = undefined
        listener({ type: 'idea', text })
      })
      if (host.label === 'main' && host.platform === 'darwin') {
        on<{ ticket: string; suggestion?: string }>('spelling-choice', ({ ticket, suggestion }) => {
          if (ticket !== selected?.ticket || !selected.spelling) return
          const { spelling, text } = selected
          selected = undefined
          if (!spelling.commonAncestorContainer.isConnected || spelling.toString() !== text) return
          if (suggestion === undefined) {
            send('learnSpellingWord', text)
            return
          }
          const ancestor = spelling.commonAncestorContainer
          const target = ancestor instanceof Element ? ancestor : ancestor.parentElement
          const editor = target?.closest<HTMLElement>('[contenteditable="true"]')
          const selection = window.getSelection()
          if (!editor?.isContentEditable || !selection) return
          editor.focus({ preventScroll: true })
          selection.removeAllRanges()
          selection.addRange(spelling)
          document.execCommand('insertText', false, suggestion)
        })
      }
    },
    openReferenceLink: (url) => call('openReferenceLink', url),
    ...(host.label === 'main' && host.platform !== 'darwin' ? {
      getSpellingDictionaries: () => call<SpellingState>('getSpellingDictionaries'),
      importSpellingDictionaries: () => call<SpellingResult>('importSpellingDictionaries'),
      downloadSpellingDictionary: (link: string) => call<SpellingResult>('downloadSpellingDictionary', link),
      removeSpellingDictionary: (language: string) => call<SpellingState>('removeSpellingDictionary', language),
      checkSpellingWords: (words: string[]) => call<string[]>('checkSpellingWords', words),
      learnSpellingWord: (word: string) => call<void>('learnSpellingWord', word),
      chooseSpellingSuggestion: (word: string, ticket: string, x: number, y: number) =>
        call<void>('chooseSpellingSuggestion', { word, ticket, x, y }),
      onSpellingChanged: (listener: () => void) => on('spelling-changed', listener),
      onSpellingChoice: (listener: (choice: { ticket: string; suggestion?: string }) => void) => on('spelling-choice', listener),
    } : {}),
    ...(host.webPanes ? {
      web: (action: WebPaneAction, id: string, ...args: unknown[]) => call('webPane', action, id,
        ...(action === 'place' ? [...args, devicePixelRatio] : args)),
      onWebState: (listener: (state: WebPaneState) => void) => on('web-state', listener),
      onWebKeep: (listener: (entry: WebKeepEntry) => void) => on('web-keep', listener),
    } : {}),
    openReadingWindow: (hash) => call('openReadingWindow', hash),
    openStorySettings: (hash) => call('openStorySettings', hash),
    openStoryEditor: (hash) => call('openStoryEditor', hash),
    newStoryWindow: (hash) => call('newStoryWindow', hash),
    onStoryContext: (listener) => {
      on('story-context', listener)
      void Promise.allSettled(subscriptions).then(() => send('reportStoryReady'))
    },
    getBackupState: () => call('getBackupState'),
    setBackupFrequency: (frequency) => call('setBackupFrequency', frequency),
    planBackupRetention: (kind, limit) => call('planBackupRetention', kind, limit),
    applyBackupRetention: (kind, limit, token) => call('applyBackupRetention', kind, limit, token),
    chooseBackupFolder: () => call('chooseBackupFolder'),
    resetBackupFolder: () => call('resetBackupFolder'),
    setBackupPassword: (password) => call('setBackupPassword', password),
    getBackupPassword: () => call('getBackupPassword'),
    saveBackup: async (name, bytes, checked, token, rotate) => {
      const id = await call<string>('saveBackup', name, bytes.length, checked === true, token ?? null)
      return writeFile(id, bytes, 'finishBackup', checked === true, token ?? null, rotate !== false)
    },
    openBackup: async () => readFile(await call('openBackup')),
    showBackupFolder: () => call('showBackupFolder'),
    getStorageLocation: () => call('getStorageLocation'),
    setStorageLocation: () => moveStorage('setStorageLocation'),
    resetStorageLocation: () => moveStorage('resetStorageLocation'),
    getLoginItem: () => call('getLoginItem'),
    setLoginItem: (enabled) => call('setLoginItem', enabled),
    getCaptureState: () => call('getCaptureState'),
    setCaptureShortcut: (shortcut) => call('setCaptureShortcut', shortcut),
    hideCapture: () => call('hideCapture'),
    onCaptureShown: (listener) => on('capture-shown', listener),
    setRecentWorks: (works) => call('setRecentWorks', works),
    getCloseBehavior: () => call('getCloseBehavior'),
    setCloseBehavior: (mode) => call('setCloseBehavior', mode),
    setWindowTheme: (theme) => call('setWindowTheme', theme),
    minimizeWindow: () => send('minimizeWindow'),
    toggleMaximizeWindow: () => send('toggleMaximizeWindow'),
    closeWindow: () => send('closeWindow'),
    isMaximized: () => call('isMaximized'),
    onMaximizeChange: (listener) => on('window-maximized', listener),
    toggleFullScreen: () => send('toggleFullScreen'),
    exitFullScreen: () => send('exitFullScreen'),
    isFullScreen: () => call('isFullScreen'),
    onFullScreenChange: (listener) => on('window-fullscreen', listener),
    onCloseRequested: (save) => on('save-before-close', async () => {
      const saved = await Promise.resolve().then(save).catch(() => false)
      send('closeResult', saved === true)
    }),
    ...(host.label === 'main' ? {
      getAiState: () => call<AiSettingsState>('getAiState'),
      setAiEnabled: (enabled: boolean) => call<AiSettingsState>('setAiEnabled', enabled),
      setAiPort: (port: number) => call<AiSettingsState>('setAiPort', port),
      createAiClient: (input: Parameters<NonNullable<Desktop['createAiClient']>>[0]) =>
        call<AiClientCreateResult>('createAiClient', input),
      updateAiClient: (id: string, patch: Parameters<NonNullable<Desktop['updateAiClient']>>[1]) =>
        call<{ state: AiSettingsState; client: AiClientSummary }>('updateAiClient', id, patch),
      rotateAiToken: (id: string) => call<AiClientCreateResult>('rotateAiToken', id),
      deleteAiClient: (id: string) => call<AiSettingsState>('deleteAiClient', id),
      listAiAudit: (limit?: number) => call<AiAuditEntry[]>('listAiAudit', limit ?? 100),
      clearAiAudit: () => call<AiAuditEntry[]>('clearAiAudit'),
      onAiDispatch: (handler: (packet: AiDispatchPacket) => void) => on('ai-dispatch', handler),
      sendAiDispatchResult: (id: string, result: unknown) => send('aiDispatchResult', id, result),
      onAiConfirmOpen: (handler: (request: AiConfirmRequest) => void) => on('ai-confirm-open', handler),
      onAiConfirmClose: (handler: (detail: { confirmationId: string; reason: string }) => void) => on('ai-confirm-close', handler),
      sendAiConfirmDecision: (id: string, approved: boolean) =>
        call<{ ok: boolean; status: string }>('aiConfirmDecision', id, approved),
    } : {}),
    aiProvider: {
      call: <M extends keyof ProviderMethods>(method: M, ...args: Parameters<ProviderMethods[M]>) =>
        call('providerCall', method, args) as ReturnType<ProviderMethods[M]>,
      start: (id, request) => call('providerStart', id, request),
      next: (id) => call('providerNext', id),
      cancel: (id) => send('providerCancel', id),
      release: (id) => send('providerRelease', id),
    },
  }

  if (host.label === 'main') document.addEventListener('contextmenu', (event) => {
    if (!event.isTrusted || event.defaultPrevented || !(event.target instanceof Element)) return
    const field = event.target.closest<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
    if (field instanceof HTMLInputElement && field.type === 'password') return
    const selection = window.getSelection()
    const selectedText = field && field.selectionStart !== null && field.selectionEnd !== null
      ? field.value.slice(field.selectionStart, field.selectionEnd)
      : selection?.toString()
    const text = selectedText?.trim()
    if (!text) return
    const editable = field ? !field.readOnly && !field.disabled
      : Boolean(event.target.closest<HTMLElement>('[contenteditable]')?.isContentEditable)
    const ticket = crypto.randomUUID()
    const spelling = host.platform === 'darwin' && !field && editable && text === selectedText && text.length <= 128
      && !/\s/u.test(text) && event.target.closest<HTMLElement>('[spellcheck]')?.spellcheck && selection?.rangeCount
      ? selection.getRangeAt(0).cloneRange() : undefined
    selected = { ticket, text, spelling }
    event.preventDefault()
    void call('popupSelectionMenu', { ticket, editable, x: event.clientX, y: event.clientY, ...(spelling ? { spellWord: text } : {}) }).catch(console.error)
  })

  document.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return
    if (!event.target.closest('.site-header, .capture-panel')
      || event.target.closest('a, button, textarea, input, select, label, [contenteditable]')) return
    if (event.detail === 2 && location.hash !== '#/capture') send('toggleMaximizeWindow')
    else if (event.detail === 1) send('startDragging')
  })
}
