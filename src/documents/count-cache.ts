import CountWorker from './count-worker.ts?worker&inline'
import { countKey, scanCounts, type CountRow } from './scan-counts'
import type { ChapterRecord, EditionKey } from './model'

/** No manuscript text in this cache. It lives only for this window and is never
 * written into a project, a backup or the versioned Electron/Tauri database. */
type Counts = { rows: Map<string, CountRow>; total: number }
type Change = { previous: string | null; next: string; row?: CountRow }
type Scan = { stale: boolean; result: Promise<Counts>; readers: Set<() => boolean> }
const key = 'new-world:chapter-count-generation'
const wholeLibrary = ''
const always = () => true
const singleEdits = new WeakMap<IDBTransaction, CountRow>()
const scans = new Map<string, Scan>()
export const countChanges = new EventTarget()
let cache: Counts | undefined
// At most one recent edition or committed chapter. It cannot answer any
// query until the live library confirms it contains every active chapter.
let candidate: Counts | undefined
let token = readToken()
let channel: BroadcastChannel | undefined

function readToken() {
  try { return localStorage.getItem(key) ?? '' } catch { return null }
}

// Keep the running job registered even when its current batch becomes stale.
// Otherwise each save could start another worker before the first one returns.
function invalidate(row?: CountRow) {
  const scope = row && JSON.stringify(row.key.slice(0, 3))
  for (const [key, scan] of scans) {
    if (!scope || key === wholeLibrary || key === scope) scan.stale = true
  }
  const id = row ? JSON.stringify(row.key) : ''
  const known = cache ?? candidate
  const before = known?.rows.get(id)
  if (known && row && before && before.revision + 1 === row.revision) {
    known.total += row.words - before.words
    known.rows.set(id, row)
  } else {
    cache = undefined
    candidate = row ? index([row]) : undefined
  }
}

function sync() {
  const value = readToken()
  if (value === token) return
  invalidate()
  token = value
  // A matching broadcast arriving after this scan will be a duplicate.
  countChanges.dispatchEvent(new Event('change'))
}

function accept({ previous, next, row }: Change) {
  if (next === token) return
  // A delta narrows invalidation only when it follows our last observed write.
  // A missing predecessor might have touched any edition, even the current one.
  const single = previous !== null && previous === token ? row : undefined
  invalidate(single)
  token = next
  // Other readers can skip unrelated saves only when we know the exact key.
  countChanges.dispatchEvent(new CustomEvent('change', { detail: single?.key }))
}

// The durable marker contains a random token only. Peer windows can share an
// incremental count locally. A missed or out-of-order message forces a rebuild.
if (typeof window !== 'undefined') {
  try {
    channel = new BroadcastChannel(key)
    channel.onmessage = ({ data }: MessageEvent<Change>) => {
      if (data && data.next === readToken()) accept(data)
      else { invalidate(); token = readToken(); countChanges.dispatchEvent(new Event('change')) }
    }
  } catch { /* The storage event and foreground check are sufficient. */ }
  window.addEventListener('storage', event => {
    if (event.key === null || (!channel && event.key === key)) {
      invalidate()
      token = readToken()
      countChanges.dispatchEvent(new Event('change'))
    }
  })
}

export function noteSingleEdit(tx: IDBTransaction, chapter: ChapterRecord, words: number) {
  singleEdits.set(tx, { key: countKey(chapter), revision: chapter.revision, words })
}

/** Called only after a successful live readwrite transaction. Imports, restores,
 * history, trash, copies and bulk writes invalidate even if IDs are reused. */
export function countsCommitted(tx: IDBTransaction) {
  if (tx.mode !== 'readwrite' || tx.db.name !== 'new-world-library' || !tx.objectStoreNames.contains('chapters')) return
  const previous = readToken()
  const next = crypto.randomUUID()
  const change = { previous, next, row: singleEdits.get(tx) }
  try {
    localStorage.setItem(key, next)
    accept(change)
  } catch {
    invalidate()
    token = null
    countChanges.dispatchEvent(new Event('change'))
  }
  try { channel?.postMessage(change) } catch { /* A foreground check also verifies the token. */ }
}

async function offThread(db: IDBDatabase, edition?: string[]) {
  let worker: Worker | undefined
  let timer = 0
  try {
    // A short-lived page may unload before WebKit can fetch an external
    // worker. Bundle this small scanner so it can also start while offline.
    worker = new CountWorker({ name: 'count-worker' })
    return await new Promise<CountRow[]>((resolve, reject) => {
      const arm = () => {
        window.clearTimeout(timer)
        timer = window.setTimeout(() => reject(new Error('Counting worker stopped responding')), 12_000)
      }
      arm()
      worker!.onerror = event => { event.preventDefault(); reject(event) }
      worker!.onmessageerror = reject
      worker!.onmessage = ({ data }) => {
        if (data === 'progress') arm()
        else if (Array.isArray(data)) resolve(data)
        else reject(new Error('Counting worker unavailable'))
      }
      worker!.postMessage({ name: db.name, edition })
    })
  } catch {
    // Restricted workers or unavailable worker IndexedDB. Do not block the
    // recent list, load the whole library at once or report a false zero.
    return scanCounts(db, edition)
  } finally {
    window.clearTimeout(timer)
    worker?.terminate()
  }
}

function index(rows: CountRow[]): Counts {
  return {
    rows: new Map(rows.map(row => [JSON.stringify(row.key), row])),
    total: rows.reduce((sum, item) => sum + item.words, 0),
  }
}

function chapterCount(db: IDBDatabase) {
  return new Promise<number>((resolve, reject) => {
    const query = db.transaction('chapters').objectStore('chapters').count()
    query.onsuccess = () => resolve(query.result)
    query.onerror = () => reject(query.error)
  })
}

function countsFor(db: IDBDatabase, edition?: string[], wanted = always) {
  const scope = edition ? JSON.stringify(edition) : wholeLibrary
  const pending = scans.get(scope)
  if (pending) {
    pending.readers.add(wanted)
    return pending.result
  }

  // Register before starting the first read. A retry keeps its original waiters
  // and never awaits its own promise, even if the change listener reads again.
  const scan: Scan = { stale: false, result: Promise.resolve().then(run), readers: new Set([wanted]) }
  scans.set(scope, scan)
  return scan.result

  // An in-flight result can still warm the cache after navigation. Start a new
  // scan only for active readers, including a panel that reopened in the meantime.
  function requireReader() {
    for (const active of scan.readers) if (active()) return
    throw new DOMException('Statistics panel closed', 'AbortError')
  }

  async function run(): Promise<Counts> {
    try {
      for (;;) {
        requireReader()
        sync()
        scan.stale = false
        if (edition && cache && token !== null) return cache
        const records = edition ? undefined : await chapterCount(db)
        sync()
        if (scan.stale) continue
        // A complete edition often is the entire library. A matching
        // cardinality is useful only after both generation checks above.
        // An import, delete, restore or unknown write drops the candidate.
        if (!edition && token !== null) {
          if (cache && cache.rows.size === records) return cache
          if (candidate && candidate.rows.size === records) {
            cache = candidate
            candidate = undefined
            return cache
          }
        }

        requireReader()
        const rows = records === 0 ? [] : await offThread(db, edition)
        sync()
        if (scan.stale) continue
        const counts = index(rows)
        if (!edition) {
          if (counts.rows.size !== records) throw new Error('Library changed while counting')
          cache = counts
          candidate = undefined
        } else if (!cache && token !== null) candidate = counts
        return counts
      }
    } finally { scans.delete(scope) }
  }
}

export async function libraryWordCount(db: IDBDatabase, wanted?: () => boolean) {
  return (await countsFor(db, undefined, wanted)).total
}

export async function editionWordCounts(db: IDBDatabase, edition: EditionKey) {
  const prefix = [edition.library, edition.bookId, edition.id]
  const counts = await countsFor(db, prefix)
  const result = new Map<string, number>()
  for (const row of counts.rows.values()) {
    if (prefix.every((part, i) => row.key[i] === part)) result.set(row.key[3], row.words)
  }
  return result
}
