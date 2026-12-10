(() => {
  let blockedSyntheticClick
  let sentNativeConfirm = false
  let openedDockCapture = false
  let reminderPermission
  let apiReady = false
  const report = (value) => window.__TAURI_INTERNALS__.invoke('desktop_call', { method: 'nativeSmokeResult', args: [value] })

  async function probe() {
    const engine = navigator.userAgent
    const alert = document.querySelector('.language-startup[role=alert]')?.textContent
    if (alert) return { engine, alert }
    if (testReminders && reminderPermission) {
      const settings = document.querySelector('.task-reminder-controls')
      if (!settings) return null
      if (!settings.open) settings.open = true
      const expected = {
        default: '尚未授予通知权限。',
        denied: '通知被拒绝，请在系统或浏览器设置中更改权限。',
        granted: '已授予通知权限；仍需启用提醒。',
      }
      const statuses = Array.from(settings.querySelectorAll('.dialog-help'), (item) => item.textContent)
      if (!statuses.includes(expected[reminderPermission])) return null
      const canEnable = [...settings.querySelectorAll('button')].some((button) => button.textContent === '启用本地提醒' && !button.disabled)
      return { engine, reminders: { permission: reminderPermission, canEnable } }
    }
    if (!document.querySelector('#main')?.textContent?.includes('最近项目')) return null
    if (webSite) return { engine, webPanes: await webPanesProbe(webSite) }
    if (testProject) return { engine, project: await projectProbe() }
    if (testSpelling) return { engine, spelling: await window.__TAURI_INTERNALS__.invoke('desktop_call', { method: 'nativeSmokeSpelling', args: [] }) }
    if (testCredentialProfile) {
      await report({ credentialHome: true })
      const desktop = window.newWorldDesktop
      const password = await desktop.getBackupPassword()
      const connection = await desktop.aiProvider.call('testConnection', { profileId: testCredentialProfile })
      return { engine, credentials: { backup: password === 'migration-fixture-backup-password', provider: connection.ok && connection.httpStatus === 200 } }
    }
    if (testReminders) {
      reminderPermission = await window.newWorldDesktop.taskReminders.permission()
      if (reminderPermission === 'unsupported') throw new Error('macOS notifications are unavailable in the installed app')
      location.hash = '#/notes/tasks/today'
      return null
    }
    if (testDock) {
      const result = await window.__TAURI_INTERNALS__.invoke('desktop_call', {
        method: 'nativeSmokeDock', args: [!openedDockCapture],
      })
      openedDockCapture = true
      return result.capture ? { engine, dockMenu: result.titles } : null
    }
    if (testLocalApi) {
      if (!apiReady) {
        const { bridge } = await window.newWorldDesktop.getAiState()
        if (bridge.error) throw new Error(bridge.error)
        if (!bridge.running) return null
        apiReady = true
        await report({ apiReady })
      }
      const dialog = document.querySelector('dialog.ai-confirm-dialog[open]')
      if (dialog && blockedSyntheticClick === undefined) {
        dialog.querySelector('.ai-danger-btn').click()
        blockedSyntheticClick = dialog.open
        dialog.querySelector('.button-quiet').click()
      } else if (dialog && !sentNativeConfirm) {
        const button = dialog.querySelector('.ai-danger-btn')
        const rect = button.getBoundingClientRect()
        const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        if (button.contains(document.elementFromPoint(point.x, point.y))) {
          await window.__TAURI_INTERNALS__.invoke('desktop_call', { method: 'nativeSmokeConfirm', args: [point] })
          sentNativeConfirm = true
        }
      }
      if (blockedSyntheticClick === undefined) return null
      const audit = await window.newWorldDesktop.listAiAudit(10)
      const decisions = audit.map(({ outcome }) => outcome)
      return decisions.includes('rejected') && decisions.includes('confirmed')
        ? { engine, blockedSyntheticClick, acceptedNativeClick: sentNativeConfirm } : null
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
    await report(result ?? { error: 'Application did not render the expected startup state' })
    if (!keepOpen) window.newWorldDesktop.closeWindow()
  }
  void run()
})()
