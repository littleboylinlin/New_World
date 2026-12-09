(() => {
  let blockedSyntheticClick
  let openedDockCapture = false

  async function probe() {
    const engine = navigator.userAgent
    const alert = document.querySelector('.language-startup[role=alert]')?.textContent
    if (alert) return { engine, alert }
    if (!document.querySelector('#main')?.textContent?.includes('最近项目')) return null
    if (webSite) return { engine, webPanes: await webPanesProbe(webSite) }
    if (testProject) return { engine, project: await projectProbe() }
    if (testSpelling) return { engine, spelling: await window.__TAURI_INTERNALS__.invoke('desktop_call', { method: 'nativeSmokeSpelling', args: [] }) }
    if (testDock) {
      const result = await window.__TAURI_INTERNALS__.invoke('desktop_call', {
        method: 'nativeSmokeDock', args: [!openedDockCapture],
      })
      openedDockCapture = true
      return result.capture ? { engine, dockMenu: result.titles } : null
    }
    if (testLocalApi) {
      const dialog = document.querySelector('dialog.ai-confirm-dialog[open]')
      if (dialog && blockedSyntheticClick === undefined) {
        dialog.querySelector('.ai-danger-btn').click()
        blockedSyntheticClick = dialog.open
        dialog.querySelector('.button-quiet').click()
      }
      if (blockedSyntheticClick === undefined) return null
      const audit = await window.newWorldDesktop.listAiAudit(10)
      return audit.some(({ outcome }) => outcome === 'rejected') ? { engine, blockedSyntheticClick } : null
    }
    const library = await importedLibrary()
    if (testPdf) await printProbe()
    return { engine, library, storage: await window.newWorldDesktop.getStorageLocation() }
  }

  async function run() {
    let result
    for (let attempt = 0; attempt < 200 && !result; attempt += 1) {
      try { result = await probe() } catch (error) { result = { error: String(error) } }
      if (!result) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await window.__TAURI_INTERNALS__.invoke('desktop_call', {
      method: 'nativeSmokeResult', args: [result ?? { error: 'Application did not render the expected startup state' }],
    })
    window.newWorldDesktop.closeWindow()
  }
  void run()
})()
