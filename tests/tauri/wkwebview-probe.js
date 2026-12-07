(() => {
  async function probe() {
    const engine = navigator.userAgent
    const alert = document.querySelector('.language-startup[role=alert]')?.textContent
    if (alert) return { engine, alert }
    if (!document.querySelector('#main')?.textContent?.includes('最近项目')) return null
    const library = await importedLibrary()
    if (testPdf) await printProbe()
    return { engine, library }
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
