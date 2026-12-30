import { scanCounts } from './scan-counts'

self.onmessage = async (event: MessageEvent<{ name: string; edition?: string[] }>) => {
  let db: IDBDatabase | undefined
  try {
    const { name, edition } = event.data
    db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name)
      // Only the application can create or migrate the real database.
      request.onupgradeneeded = () => request.transaction!.abort()
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    })
    db.onversionchange = () => db?.close()
    const progress = () => self.postMessage('progress')
    progress()
    const counts = await scanCounts(db, edition, progress)
    self.postMessage(counts)
  } catch {
    self.postMessage('unavailable')
  } finally { db?.close() }
}
