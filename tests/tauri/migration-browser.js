export async function importedLibrary() {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open('new-world-library')
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => {
      const db = opening.result
      const version = db.version
      const transaction = db.transaction(['books', 'files'])
      transaction.onerror = () => reject(transaction.error)
      const key = ['reference', 'a0000000-0000-4000-a000-000000000001']
      const file = transaction.objectStore('files').get(key)
      const book = transaction.objectStore('books').get(key)
      const count = transaction.objectStore('books').count()
      transaction.oncomplete = () => {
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
}
