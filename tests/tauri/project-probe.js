async function projectProbe() {
  const report = (value) => window.__TAURI_INTERNALS__.invoke('desktop_call', { method: 'nativeSmokeResult', args: [value] })
  async function waitFor(find, purpose, timeout = 12_000) {
    const end = performance.now() + timeout
    while (performance.now() < end) {
      const value = find()
      if (value) return value
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`Expected ${purpose}`)
  }
  const preview = () => [...document.querySelectorAll('dialog[open]')]
    .find((dialog) => dialog.textContent.includes('导入工程预览'))
  const dialogNamed = (title) => [...document.querySelectorAll('dialog[open]')]
    .find((dialog) => dialog.querySelector('h2')?.textContent === title)
  const first = await waitFor(preview, 'the cold-start project preview')
  const summary = first.querySelector('.project-summary p').textContent
  first.querySelector('select[name="mode"]').value = 'preserve'
  first.querySelector('button[type="submit"]').click()
  const editInformation = await waitFor(() => [...document.querySelectorAll('.work-information button')]
    .find((button) => button.textContent.trim() === '编辑作品信息'), 'the work information button')
  editInformation.click()
  const information = await waitFor(() => dialogNamed('编辑作品信息'), 'the work information dialog')
  for (const [field, value] of Object.entries({
    author: 'Desktop Author', subtitle: 'Desktop subtitle', synopsis: 'Desktop introduction.\n\nSecond paragraph.',
  })) information.querySelector(`[name="work-${field}"]`).value = value
  information.querySelector('button[type="submit"]').click()
  await waitFor(() => !information.open, 'the saved work information')
  const version = await waitFor(() => [...document.querySelectorAll('.version-tab')]
    .find((link) => link.textContent === '初稿'), 'the imported original edition')
  version.click()
  const editor = await waitFor(() => document.querySelector('.novel-body[contenteditable="true"]'), 'the manuscript editor')
  const initialText = editor.textContent
  function replaceText(text) {
    editor.focus()
    const range = document.createRange()
    range.selectNodeContents(editor)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(range)
    document.execCommand('insertText', false, text)
    return editor.textContent
  }
  const editing = replaceText('Launch Services 打开时正在编辑。')
  await report({ projectEditing: true })
  const second = await waitFor(preview, 'the Launch Services project preview')
  const conflict = second.querySelector('.project-summary').textContent
  const textDuringImport = editor.textContent
  second.querySelector('button[type="button"]').click()
  await waitFor(() => !second.open, 'the canceled project import')
  await waitFor(() => document.querySelector('.save-status')?.textContent === '已保存', 'the saved manuscript')

  const manuscript = 'Desktop project manuscript.'
  replaceText(manuscript)
  // execCommand changes the DOM before the editor processes the mutation.
  await waitFor(() => editor.textContent === manuscript && document.querySelector('.save-status[data-state="unsaved"]'),
    'the manuscript edit in the editor')
  document.querySelector('.more-toggle').click()
  const action = await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')]
    .find((entry) => entry.textContent.trim() === '导出'), 'the Editor export menu item')
  action.click()
  const exportForm = await waitFor(() => dialogNamed('导出编辑稿'), 'the manuscript export dialog')
  exportForm.querySelector('input[value="pdf"]').click()
  for (const field of ['title', 'author', 'synopsis']) {
    const box = exportForm.querySelector(`[name="include-${field}"]`)
    if (box.checked) throw new Error(`Expected ${field} to be optional in the PDF export`)
    box.click()
  }
  await waitFor(() => {
    const page = exportForm.querySelector('.export-preview-page:not([aria-busy])')
    return page?.textContent.includes(manuscript) && page.textContent.includes('Desktop Author')
  }, 'the edited manuscript and cover in the PDF preview')
  exportForm.querySelector('button[type="submit"]').click()
  await waitFor(() => {
    const failure = exportForm.querySelector('.field-error:not([hidden])')?.textContent
    if (failure) throw new Error(failure)
    return !exportForm.open
  }, 'the exported manuscript PDF', 65_000)
  return { summary, initialText, editing, conflict, textDuringImport }
}
