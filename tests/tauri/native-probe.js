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
    const home = document.querySelector('#main .home')
    if (!home) return null
    const empty = home.hasAttribute('data-empty')
    const entry = empty ? '.first-work .first-actions button' : '.recent-list a, .recent-content > a'
    if (home.querySelector('.recent-head h2')?.textContent !== (empty ? '开始写作' : '最近项目') || !home.querySelector(entry)) return null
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
    if (testParity) {
      const desktop = window.newWorldDesktop
      const waitFor = async (fn, step, timeout = 15_000) => {
        const deadline = Date.now() + timeout
        while (Date.now() < deadline) {
          const val = fn()
          if (val) return val
          await new Promise((r) => setTimeout(r, 80))
        }
        throw new Error(`Timed out in Mac parity probe: ${step}`)
      }
      if (testParity === 'write') {
        const bytes = new Uint8Array(280_000)
        bytes[0] = 80; bytes[1] = 75
        const saved = await desktop.saveBackup('New-World-backup-2031-01-01-010101.zip', bytes)
        await desktop.setBackupFrequency('weekly')
        await desktop.setBackupPassword('mac-parity-secret')
        const plan = await desktop.planBackupRetention('auto-backup', 5)
        await desktop.setWindowTheme('dark')
        document.querySelector('#writing-link').click()
        const startBtn = await waitFor(
          () => [...document.querySelectorAll('.shelf-page button')].find((b) => b.textContent.trim() === '新建作品'),
          'new-work-button',
        )
        startBtn.click()
        const originalBtn = await waitFor(
          () => document.querySelector('.type-options button.mode-original'),
          'mode-original',
        )
        originalBtn.click()
        const titleInput = await waitFor(
          () => document.querySelector('dialog[open] input[type="text"], dialog[open] input:not([type])'),
          'title-input',
        )
        titleInput.value = 'Mac 对等验证'
        titleInput.dispatchEvent(new Event('input', { bubbles: true }))
        const createBtn = [...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === '创建小说')
        createBtn.click()
        const editor = await waitFor(
          () => document.querySelector('[role="textbox"][aria-label="章节正文"]'),
          'editor-textbox',
        )
        editor.focus()
        const paragraph = editor.querySelector('p') || editor
        const editRange = document.createRange()
        editRange.selectNodeContents(paragraph)
        editRange.collapse(true)
        const editSel = getSelection()
        editSel.removeAllRanges()
        editSel.addRange(editRange)
        document.execCommand('insertText', false, 'WKWebView 批注与伏笔正文。')
        if (!editor.textContent.includes('WKWebView 批注与伏笔正文。')) {
          paragraph.textContent = 'WKWebView 批注与伏笔正文。'
          editor.dispatchEvent(new Event('input', { bubbles: true }))
        }
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true }))
        await waitFor(() => document.querySelector('.save-status')?.textContent === '已保存', 'save-status')
        document.querySelector('.more-toggle').click()
        const readBtn = await waitFor(
          () => [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === '阅读模式'),
          'reading-mode',
        )
        readBtn.click()
        await waitFor(() => document.querySelector('.annotation-manager summary')?.textContent?.includes('（0）'), 'annotation-summary')
        const body = document.querySelector('.novel-body')
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
        const node = walker.nextNode()
        const range = document.createRange()
        range.setStart(node, 0); range.setEnd(node, 9)
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range)
        body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        const addBtn = await waitFor(
          () => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '添加批注'),
          'add-annotation-button',
        )
        addBtn.click()
        const noteInput = await waitFor(() => document.querySelector('dialog.annotation-dialog textarea'), 'annotation-textarea')
        noteInput.value = 'Mac 原生批注'
        noteInput.dispatchEvent(new Event('input', { bubbles: true }))
        const saveNote = [...document.querySelectorAll('dialog.annotation-dialog button')].find((b) => b.textContent.trim() === '保存批注')
        saveNote.click()
        await waitFor(() => document.querySelector('.annotation-mark')?.textContent === 'WKWebView', 'annotation-mark')
        const workMenuBtn = await waitFor(() => document.querySelector('.work-name'), 'work-menu-write')
        workMenuBtn.click()
        const boxItem = await waitFor(
          () => [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === '伏笔箱'),
          'foreshadow-menu-write',
        )
        boxItem.click()
        const addForeshadow = await waitFor(
          () => [...document.querySelectorAll('.foreshadowing-page .page-heading button:enabled')].find((b) => b.textContent.trim() === '新增伏笔'),
          'add-foreshadow',
        )
        addForeshadow.click()
        const fInput = await waitFor(() => document.querySelector('.foreshadowing-form input'), 'foreshadow-input')
        fInput.value = 'Mac 伏笔条目'
        fInput.dispatchEvent(new Event('input', { bubbles: true }))
        const doneBtn = await waitFor(
          () => [...document.querySelectorAll('.foreshadowing-form button')].find((b) => b.textContent.trim() === '完成'),
          'foreshadow-done',
        )
        doneBtn.click()
        await waitFor(() => document.querySelector('.foreshadowing-entry')?.textContent?.includes('Mac 伏笔条目'), 'foreshadow-entry-write')
        return { engine, parity: { backupPath: saved.path, retentionFiles: plan.files.length, hash: location.hash } }
      }
      if (testParity === 'verify') {
        const state = await desktop.getBackupState()
        const pw = await desktop.getBackupPassword()
        await desktop.setBackupPassword(null)
        document.querySelector('#writing-link').click()
        const bookLink = await waitFor(
          () => [...document.querySelectorAll('.shelf-page a')].find((a) => (a.getAttribute('aria-label') || a.textContent || '').trim() === '查看 Mac 对等验证'),
          'book-link-verify',
        )
        bookLink.click()
        await waitFor(() => document.querySelector('.more-toggle'), 'more-toggle-verify')
        document.querySelector('.more-toggle').click()
        const readBtn = await waitFor(
          () => [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === '阅读模式'),
          'reading-mode-verify',
        )
        readBtn.click()
        const mark = await waitFor(() => document.querySelector('.annotation-mark')?.textContent, 'annotation-mark-verify')
        const workMenuBtn = await waitFor(() => document.querySelector('.work-name'), 'work-menu-verify')
        workMenuBtn.click()
        const boxItem = await waitFor(
          () => [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === '伏笔箱'),
          'foreshadow-menu-verify',
        )
        boxItem.click()
        const foreshadow = await waitFor(() => document.querySelector('.foreshadowing-entry')?.textContent, 'foreshadow-entry-verify')
        const enPack = await desktop.setLanguage('en')
        return { engine, parity: { frequency: state.frequency, encrypt: state.encrypt, pwMatch: pw === 'mac-parity-secret', mark, foreshadow, locale: enPack.locale } }
      }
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
