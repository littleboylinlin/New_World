async function projectProbe() {
  const report = (value) => window.__TAURI_INTERNALS__.invoke('desktop_call', { method: 'nativeSmokeResult', args: [value] })
  async function waitFor(find, purpose) {
    const end = performance.now() + 12_000
    while (performance.now() < end) {
      const value = find()
      if (value) return value
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`Expected ${purpose}`)
  }
  const preview = () => [...document.querySelectorAll('dialog[open]')]
    .find((dialog) => dialog.textContent.includes('导入工程预览'))
  const first = await waitFor(preview, 'the cold-start project preview')
  const summary = first.querySelector('.project-summary p').textContent
  first.querySelector('select[name="mode"]').value = 'preserve'
  first.querySelector('button[type="submit"]').click()
  const version = await waitFor(() => [...document.querySelectorAll('.version-tab')]
    .find((link) => link.textContent === '初稿'), 'the imported original edition')
  version.click()
  const editor = await waitFor(() => document.querySelector('.novel-body[contenteditable="true"]'), 'the manuscript editor')
  const initialText = editor.textContent
  editor.focus()
  const range = document.createRange()
  range.selectNodeContents(editor)
  window.getSelection().removeAllRanges()
  window.getSelection().addRange(range)
  document.execCommand('insertText', false, 'Launch Services 打开时正在编辑。')
  const editing = editor.textContent
  await report({ projectEditing: true })
  const second = await waitFor(preview, 'the Launch Services project preview')
  const conflict = second.querySelector('.project-summary').textContent
  const textDuringImport = editor.textContent
  second.querySelector('button[type="button"]').click()
  await waitFor(() => !second.open, 'the canceled project import')
  await waitFor(() => document.querySelector('.save-status')?.textContent === '已保存', 'the saved manuscript')
  return { summary, initialText, editing, conflict, textDuringImport }
}
