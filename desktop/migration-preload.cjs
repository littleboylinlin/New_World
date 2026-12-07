const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('writeMigrationRecord', (...args) => ipcRenderer.invoke('tauri-migration:write', ...args))
