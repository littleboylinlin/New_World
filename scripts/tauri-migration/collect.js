async (allowedDatabases) => {
  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }

  // Use an explicit type for every container so data properties never act as transport markers.
  async function encode(value, depth = 0) {
    if (depth > 200) throw new Error('Migration record is nested too deeply.')
    if (value === undefined) return ['undefined']
    if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) {
      return ['number', Object.is(value, -0) ? '-0' : String(value)]
    }
    if (value === null || typeof value !== 'object') return value
    if (value instanceof Blob || value instanceof Uint8Array || value instanceof ArrayBuffer) {
      const id = crypto.randomUUID()
      const bytes = value instanceof Blob ? value : new Blob([value])
      const chunk = 256 * 1024
      for (let offset = 0; offset < bytes.size; offset += chunk) {
        await writeMigrationRecord('binary', id, new Uint8Array(await bytes.slice(offset, offset + chunk).arrayBuffer()))
      }
      const base = [id, bytes.size]
      if (value instanceof File) return ['file', ...base, value.type, value.name, value.lastModified]
      if (value instanceof Blob) return ['blob', ...base, value.type]
      return [value instanceof ArrayBuffer ? 'buffer' : 'bytes', ...base]
    }
    if (value instanceof Date) return ['date', value.getTime()]
    if (Array.isArray(value)) {
      const children = []
      for (const child of value) children.push(await encode(child, depth + 1))
      return ['array', children]
    }
    if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error('Unsupported value in Electron profile.')
    const entries = []
    for (const [key, child] of Object.entries(value)) entries.push([key, await encode(child, depth + 1)])
    return ['object', entries]
  }

  const databases = []
  let records = 0
  for (const { name, version } of await indexedDB.databases()) {
    if (!allowedDatabases.includes(name)) continue
    const db = await requestResult(indexedDB.open(name))
    const stores = []
    try {
      for (const name of db.objectStoreNames) {
        const store = db.transaction(name).objectStore(name)
        const indexes = Array.from(store.indexNames, (name) => {
          const index = store.index(name)
          return { name, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry }
        })
        const start = records
        let previous
        for (;;) {
          const range = previous === undefined ? undefined : IDBKeyRange.lowerBound(previous, true)
          const cursor = await requestResult(db.transaction(name).objectStore(name).openCursor(range))
          if (!cursor) break
          previous = cursor.primaryKey
          await writeMigrationRecord('record', String(records++), [await encode(previous), await encode(cursor.value)])
        }
        stores.push({ name, keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes, start, end: records })
      }
      databases.push({ name, version, stores })
    } finally {
      db.close()
    }
  }
  return { databases, records, local: Object.entries(localStorage).filter(([key]) => key.startsWith('new-world:')) }
}
