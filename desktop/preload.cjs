const { contextBridge, ipcRenderer } = require('electron')

// This may arrive while the story window is still loading its language pack.
let storyHash
let onStoryContext
ipcRenderer.on('new-world:story-context', (_event, hash) => {
  storyHash = hash
  onStoryContext?.(hash)
})

contextBridge.exposeInMainWorld('newWorldDesktop', {
  platform: process.platform,
  arch: process.arch,
  reportReady: () => ipcRenderer.send('new-world:ready'),
  onSettingsRequested: (listener) => { ipcRenderer.on('new-world:open-settings', () => listener()) },
  getLanguage: () => ipcRenderer.invoke('new-world:get-language'),
  setLanguage: (locale) => ipcRenderer.invoke('new-world:set-language', locale),
  reloadForLanguage: () => ipcRenderer.invoke('new-world:reload-language'),
  downloadUpdate: (tag) => ipcRenderer.invoke('new-world:download-update', tag),
  installUpdate: (tag) => ipcRenderer.invoke('new-world:install-update', tag),
  getTauriTransition: () => ipcRenderer.invoke('new-world:tauri-transition'),
  openTauriTransition: (tag) => ipcRenderer.invoke('new-world:open-tauri-transition', tag),
  onUpdateProgress: (listener) => {
    ipcRenderer.on('new-world:update-progress', (_event, progress) => listener(progress))
  },
  openProject: () => ipcRenderer.invoke('new-world:project-open'),
  readProject: (token) => ipcRenderer.invoke('new-world:project-read', token),
  saveProject: (name, bytes) => ipcRenderer.invoke('new-world:project-save', name, bytes),
  savePdf: (name) => ipcRenderer.invoke('new-world:save-pdf', name),
  getStorageLocation: () => ipcRenderer.invoke('new-world:get-storage-location'),
  setStorageLocation: () => ipcRenderer.invoke('new-world:set-storage-location'),
  resetStorageLocation: () => ipcRenderer.invoke('new-world:reset-storage-location'),
  getLoginItem: () => ipcRenderer.invoke('new-world:get-login-item'),
  setLoginItem: (enabled) => ipcRenderer.invoke('new-world:set-login-item', enabled),
  getCloseBehavior: () => ipcRenderer.invoke('new-world:get-close-behavior'),
  setCloseBehavior: (mode) => ipcRenderer.invoke('new-world:set-close-behavior', mode),
  setWindowTheme: (theme) => ipcRenderer.invoke('new-world:set-window-theme', theme),
  minimizeWindow: () => ipcRenderer.send('new-world:window-minimize'),
  toggleMaximizeWindow: () => ipcRenderer.send('new-world:window-maximize'),
  closeWindow: () => ipcRenderer.send('new-world:window-close'),
  isMaximized: () => ipcRenderer.invoke('new-world:window-is-maximized'),
  onMaximizeChange: (listener) => { ipcRenderer.on('new-world:window-maximized', (_event, maximized) => listener(maximized)) },
  exitFullScreen: () => ipcRenderer.send('new-world:window-exit-fullscreen'),
  isFullScreen: () => ipcRenderer.invoke('new-world:window-is-fullscreen'),
  onFullScreenChange: (listener) => { ipcRenderer.on('new-world:window-fullscreen', (_event, fullScreen) => listener(fullScreen)) },
  getCaptureState: () => ipcRenderer.invoke('new-world:capture-state'),
  setCaptureShortcut: (shortcut) => ipcRenderer.invoke('new-world:set-capture-shortcut', shortcut),
  hideCapture: () => ipcRenderer.invoke('new-world:hide-capture'),
  onCaptureShown: (listener) => { ipcRenderer.on('new-world:capture-shown', () => listener()) },
  setRecentWorks: (works) => ipcRenderer.invoke('new-world:set-recent-works', works),
  openReadingWindow: (hash) => ipcRenderer.invoke('new-world:open-reading-window', hash),
  openStorySettings: (hash) => ipcRenderer.invoke('new-world:open-story-settings', hash),
  openStoryEditor: (hash) => ipcRenderer.invoke('new-world:story-editor', hash),
  newStoryWindow: (hash) => ipcRenderer.invoke('new-world:new-story-window', hash),
  onStoryContext: (listener) => {
    onStoryContext = listener
    if (storyHash) listener(storyHash)
  },
  web: (action, id, ...args) => ipcRenderer.invoke('new-world:web', action, id, ...args),
  onWebState: (listener) => { ipcRenderer.on('new-world:web-state', (_event, state) => listener(state)) },
  onWebKeep: (listener) => { ipcRenderer.on('new-world:web-keep', (_event, entry) => listener(entry)) },
  onCommand: (listener) => { ipcRenderer.on('new-world:command', (_event, command) => listener(command)) },
  getBackupState: () => ipcRenderer.invoke('new-world:backup-state'),
  setBackupFrequency: (frequency) => ipcRenderer.invoke('new-world:backup-set-frequency', frequency),
  planBackupRetention: (kind, limit) => ipcRenderer.invoke('new-world:backup-retention-plan', kind, limit),
  applyBackupRetention: (kind, limit, token) => ipcRenderer.invoke('new-world:backup-retention-apply', kind, limit, token),
  chooseBackupFolder: () => ipcRenderer.invoke('new-world:backup-choose-folder'),
  resetBackupFolder: () => ipcRenderer.invoke('new-world:backup-reset-folder'),
  setBackupPassword: (password) => ipcRenderer.invoke('new-world:backup-set-encryption', password),
  getBackupPassword: () => ipcRenderer.invoke('new-world:backup-password'),
  saveBackup: (name, bytes, checked, writeToken, rotate) => ipcRenderer.invoke('new-world:backup-save', name, bytes, checked, writeToken, rotate),
  openBackup: () => ipcRenderer.invoke('new-world:backup-open'),
  showBackupFolder: () => ipcRenderer.invoke('new-world:backup-show-folder'),
  getSpellingDictionaries: () => ipcRenderer.invoke('new-world:spelling-state'),
  importSpellingDictionaries: () => ipcRenderer.invoke('new-world:spelling-import'),
  downloadSpellingDictionary: (link) => ipcRenderer.invoke('new-world:spelling-download', link),
  removeSpellingDictionary: (language) => ipcRenderer.invoke('new-world:spelling-remove', language),
  onCloseRequested: (save) => {
    ipcRenderer.on('new-world:save-before-close', async () => {
      const saved = await Promise.resolve().then(save).catch(() => false)
      ipcRenderer.send('new-world:close-result', saved === true)
    })
  },
  aiProvider: {
    call: (method, ...args) => ipcRenderer.invoke('new-world:ai-provider-call', method, args),
    start: (id, request) => ipcRenderer.invoke('new-world:ai-provider-start', id, request),
    next: (id) => ipcRenderer.invoke('new-world:ai-provider-next', id),
    cancel: (id) => ipcRenderer.send('new-world:ai-provider-cancel', id),
    release: (id) => ipcRenderer.send('new-world:ai-provider-release', id),
  },
  getAiState: () => ipcRenderer.invoke('new-world:ai-state'),
  setAiEnabled: (enabled) => ipcRenderer.invoke('new-world:ai-set-enabled', enabled === true),
  setAiPort: (port) => ipcRenderer.invoke('new-world:ai-set-port', port),
  createAiClient: (input) => ipcRenderer.invoke('new-world:ai-create-client', input),
  updateAiClient: (id, patch) => ipcRenderer.invoke('new-world:ai-update-client', id, patch),
  rotateAiToken: (id) => ipcRenderer.invoke('new-world:ai-rotate-token', id),
  deleteAiClient: (id) => ipcRenderer.invoke('new-world:ai-delete-client', id),
  listAiAudit: (limit) => ipcRenderer.invoke('new-world:ai-list-audit', limit),
  clearAiAudit: () => ipcRenderer.invoke('new-world:ai-clear-audit'),
  onAiDispatch: (handler) => {
    const listener = (_event, packet) => handler(packet)
    ipcRenderer.on('new-world:ai-dispatch', listener)
    return () => ipcRenderer.removeListener('new-world:ai-dispatch', listener)
  },
  sendAiDispatchResult: (callId, result) => ipcRenderer.send('new-world:ai-dispatch-result', { callId, result }),
  onAiConfirmOpen: (handler) => {
    const listener = (_event, request) => handler(request)
    ipcRenderer.on('new-world:ai-confirm-open', listener)
    return () => ipcRenderer.removeListener('new-world:ai-confirm-open', listener)
  },
  onAiConfirmClose: (handler) => {
    const listener = (_event, detail) => handler(detail)
    ipcRenderer.on('new-world:ai-confirm-close', listener)
    return () => ipcRenderer.removeListener('new-world:ai-confirm-close', listener)
  },
  sendAiConfirmDecision: (confirmationId, approved) => ipcRenderer.invoke('new-world:ai-confirm-decision', {
    confirmationId,
    approved: approved === true,
  }),
})
