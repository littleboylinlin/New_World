(() => {
  async function probe() {
    const engine = navigator.userAgent
    const alert = document.querySelector('[role=alert]')?.textContent
    if (alert?.includes('旧版') || alert?.includes('迁移文件')) return { engine, alert }
    if (!document.querySelector('#main')?.textContent?.includes('最近项目')) return null
    const library = await new Promise((resolve, reject) => {
      const opening = indexedDB.open('new-world-library')
      opening.onerror = () => reject(opening.error)
      opening.onsuccess = () => {
        const db = opening.result
        const version = db.version
        const tx = db.transaction(['books', 'files'])
        tx.onerror = () => reject(tx.error)
        const books = tx.objectStore('books')
        const key = ['reference', 'a0000000-0000-4000-a000-000000000001']
        const book = books.get(key)
        const count = books.count()
        const file = tx.objectStore('files').get(key)
        tx.oncomplete = () => {
          db.close()
          void Promise.resolve().then(async () => {
            const blob = file.result.blob
            const text = await blob.text()
            return {
              version, count: count.result, fileName: blob.name, text: text.slice(0, 6), tail: text.at(-1), size: blob.size,
              title: book.result.title, theme: JSON.parse(localStorage.getItem('new-world:appearance')).theme,
            }
          }).then(resolve, reject)
        }
      }
    })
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
