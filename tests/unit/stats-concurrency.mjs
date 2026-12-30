import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// Use the same controlled Worker for Vite's bundled constructor. Browser
// tests separately exercise the generated script and real worker IndexedDB.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './count-worker.ts?worker&inline') {
      const wrapper = "export default function CountWorker(options) { return new Worker('blob:fixture', options) }"
      return { url: 'data:text/javascript,' + encodeURIComponent(wrapper), shortCircuit: true }
    }
    return next(['./scan-counts', './word-count'].includes(specifier) ? specifier + '.ts' : specifier, context)
  },
})

const tick = () => new Promise(resolve => setImmediate(resolve))
const edition = { library: 'original', bookId: 'book', id: 'draft' }
const first = { key: ['original', 'book', 'draft', 'a'], revision: 1, words: 7 }
const second = { ...first, key: [...first.key.slice(0, 3), 'b'], words: 4 }

// The worker only replies when the test releases it. No IndexedDB connections,
// persistent settings or wall-clock waits are involved.
function requestFor(result) {
  const request = { result }
  queueMicrotask(() => request.onsuccess())
  return request
}

async function fixture(t, offline = false) {
  const workers = []
  const storage = new Map()
  let channel
  function fake(name, value) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name])
  }
  fake('window', Object.assign(new EventTarget(), { setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout }))
  fake('localStorage', { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) })
  fake('BroadcastChannel', class {
    constructor(key) { this.key = key; channel = this }
    postMessage() {}
  })
  fake('IDBKeyRange', { lowerBound: (lower, lowerOpen) => ({ lower, lowerOpen }) })
  fake('Worker', class {
    constructor() {
      if (offline) throw new Error('Offline worker')
      workers.push(this)
    }
    postMessage({ edition }) { this.edition = edition }
    terminate() { this.stopped = true }
    async reply(rows) {
      assert.ok(!this.stopped)
      this.onmessage({ data: rows })
      await tick()
    }
  })
  const db = {
    name: 'new-world-library',
    transaction: () => ({ objectStore: () => ({ count: () => requestFor(2) }) }),
  }
  const api = await import('../../src/documents/count-cache.ts?' + encodeURIComponent(t.name))
  const localSave = row => {
    const tx = { mode: 'readwrite', db, objectStoreNames: { contains: name => name === 'chapters' } }
    if (row) {
      const [library, bookId, editionId, id] = row.key
      api.noteSingleEdit(tx, { library, bookId, editionId, id, revision: row.revision }, row.words)
    }
    api.countsCommitted(tx)
  }
  const peerSave = (row, deliver = true) => {
    const previous = storage.get(channel.key) ?? ''
    const next = crypto.randomUUID()
    storage.set(channel.key, next)
    const send = () => channel.onmessage({ data: { previous, next, row } })
    if (deliver) send()
    return send
  }
  return { ...api, db, workers, localSave, peerSave }
}

test('a burst of commits while cold counting shares one library scan and rejects mixed results', async t => {
  const { db, workers, localSave, countChanges, libraryWordCount } = await fixture(t)
  const readers = []
  const delivered = []
  const refresh = () => readers.push(libraryWordCount(db).then(total => delivered.push(total)))
  countChanges.addEventListener('change', refresh)
  refresh()
  await tick()
  for (let i = 1; i <= 4; i++) {
    localSave({ ...first, revision: first.revision + i, words: first.words + i })
    await tick()
  }
  assert.equal(workers.filter(worker => !worker.stopped).length, 1)
  assert.equal(workers.length, 1)
  await workers[0].reply([first, second])
  assert.deepEqual(delivered, [])
  assert.equal(workers.length, 2)
  assert.ok(workers[0].stopped)
  await workers[1].reply([{ ...first, revision: 5, words: 11 }, second])
  await Promise.all(readers)
  assert.deepEqual(delivered, [15, 15, 15, 15, 15])
  assert.equal(await libraryWordCount(db), 15)
  assert.equal(workers.length, 2)
})

test('draft handoffs may narrow invalidation only for a continuous sequence of single-chapter commits', async t => {
  const { localSave, peerSave, countChanges } = await fixture(t)
  const changes = []
  countChanges.addEventListener('change', event => changes.push(event.detail ?? null))
  localSave(first)
  peerSave(second)
  peerSave(first, false)
  peerSave(second)
  localSave()
  assert.deepEqual(changes, [first.key, second.key, null, null])
})

test('a scan observing a peer save before its message still warns an open handoff', async t => {
  const { db, workers, peerSave, countChanges, editionWordCounts } = await fixture(t)
  const changes = []
  countChanges.addEventListener('change', event => changes.push(event.detail ?? null))
  const deliver = peerSave(first, false)
  const counts = editionWordCounts(db, edition)
  await tick()
  deliver()
  await workers[0].reply([first, second])
  await counts
  assert.deepEqual(changes, [null])
})

test('known edits to a different book, version or shelf cannot starve an edition scan', async t => {
  const { db, workers, localSave, peerSave, editionWordCounts } = await fixture(t)
  const result = editionWordCounts(db, edition)
  await tick()
  assert.deepEqual(workers[0].edition, first.key.slice(0, 3))
  localSave({ ...first, key: ['original', 'other', 'draft', 'a'] })
  peerSave({ ...first, key: ['original', 'book', 'copy', 'a'] })
  peerSave({ ...first, key: ['imported', 'book', 'draft', 'a'] })
  await workers[0].reply([first, second])
  assert.equal(workers.length, 1)
  assert.deepEqual([...(await result)], [['a', 7], ['b', 4]])
})

test('a matching edit, a restore reusing IDs or a missed peer commit invalidates edition results', async t => {
  const { db, workers, localSave, peerSave, editionWordCounts } = await fixture(t)
  const a = editionWordCounts(db, edition)
  const b = editionWordCounts(db, edition)
  await tick()
  assert.equal(workers.length, 1)
  const next = { ...first, revision: 2, words: 10 }
  peerSave(next)
  await workers[0].reply([first, second])
  assert.equal(workers.length, 2)
  localSave() // bulk restore without a chapter delta
  await workers[1].reply([next, second])
  assert.equal(workers.length, 3)
  peerSave({ ...next, revision: 3, words: 20 }, false)
  peerSave({ ...second, key: ['original', 'other', 'draft', 'b'] })
  await workers[2].reply([next, second])
  assert.equal(workers.length, 4)
  const saved = { ...next, revision: 4, words: 21 }
  peerSave(saved, false)
  await workers[3].reply([{ ...next, revision: 3, words: 20 }, second])
  assert.equal(workers.length, 5)
  await workers[4].reply([saved, second])
  const counts = await a
  assert.deepEqual([...counts], [['a', 21], ['b', 4]])
  counts.clear()
  assert.deepEqual([...(await b)], [['a', 21], ['b', 4]])
})

test('a commit between two actual fallback batches discards the mixed scan', async t => {
  const { db, libraryWordCount, localSave } = await fixture(t, true)
  const records = Array.from({ length: 9 }, (_, i) => ({
    library: 'original', bookId: 'book', editionId: 'draft', id: String(i), revision: 1, content: { text: '山' },
  }))
  let batches = 0
  const store = {
    count: () => requestFor(records.length),
    getAll(range, limit) {
      batches++
      const start = range ? Number(range.lower[3]) + Number(range.lowerOpen) : 0
      if (batches === 2) {
        assert.equal(start, 8)
        records[0] = { ...records[0], revision: 2, content: { text: '山水画' } }
        localSave({ ...first, key: [...first.key.slice(0, 3), '0'], revision: 2, words: 3 })
      }
      return requestFor(records.slice(start, start + limit))
    },
  }
  db.transaction = () => ({ objectStore: () => store })
  assert.equal(await libraryWordCount(db), 11)
  assert.equal(batches, 4)
  assert.equal(await libraryWordCount(db), 11)
  assert.equal(batches, 4)
})

test('an incomplete worker response fails all waiters without poisoning the next scan', async t => {
  const { db, workers, libraryWordCount } = await fixture(t)
  const waiters = [libraryWordCount(db), libraryWordCount(db)].map(promise => assert.rejects(promise, /changed while counting/))
  await tick()
  await workers[0].reply([first])
  await Promise.all(waiters)
  const fresh = libraryWordCount(db)
  await tick()
  assert.equal(workers.length, 2)
  await workers[1].reply([first, second])
  assert.equal(await fresh, 11)
})

test('a closed stats panel cannot trigger more scans on every later save', async t => {
  const { db, workers, localSave, libraryWordCount } = await fixture(t)
  let open = true
  const reading = libraryWordCount(db, () => open)
  const cancelled = assert.rejects(reading, { name: 'AbortError' })
  await tick()
  open = false
  localSave({ ...first, revision: 2, words: 9 })
  await workers[0].reply([first, second])
  assert.equal(workers.length, 1)
  assert.ok(workers[0].stopped)
  await cancelled

  const reopened = libraryWordCount(db)
  await tick()
  assert.equal(workers.length, 2)
  await workers[1].reply([{ ...first, revision: 2, words: 9 }, second])
  assert.equal(await reopened, 13)
})

test('a new panel can join a stale scan before the previous owner disappears', async t => {
  const { db, workers, peerSave, libraryWordCount } = await fixture(t)
  let firstOpen = true
  const old = libraryWordCount(db, () => firstOpen)
  await tick()
  const fresh = libraryWordCount(db, () => true)
  firstOpen = false
  const edited = { ...first, revision: 2, words: 17 }
  peerSave(edited)
  await workers[0].reply([first, second])
  assert.equal(workers.length, 2)
  await workers[1].reply([edited, second])
  assert.deepEqual(await Promise.all([old, fresh]), [21, 21])
})

test('returning home can reuse an edition only when it covers the verified library', async t => {
  const { db, workers, localSave, libraryWordCount, editionWordCounts } = await fixture(t)
  const draft = editionWordCounts(db, edition)
  await tick()
  await workers[0].reply([first, second])
  await draft
  localSave({ ...first, revision: 2, words: 9 })
  const home = libraryWordCount(db)
  await tick()
  assert.equal(workers.length, 1)
  assert.equal(await home, 13)

  localSave() // Same IDs, different restored contents.
  const restored = libraryWordCount(db)
  await tick()
  assert.equal(workers.length, 2)
  await workers[1].reply([{ ...first, words: 1 }, second])
  assert.equal(await restored, 5)
})

test('partial, out-of-order and missed editor counts never substitute for the whole library', async t => {
  const { db, workers, localSave, peerSave, libraryWordCount, editionWordCounts } = await fixture(t)
  for (const reason of ['partial', 'gap', 'missed', 'restore']) {
    localSave()
    const previous = workers.length
    const draft = editionWordCounts(db, edition)
    await tick()
    await workers[previous].reply(reason === 'partial' ? [first] : [first, second])
    await draft
    if (reason === 'gap') peerSave({ ...first, revision: 5, words: 20 })
    if (reason === 'missed') peerSave({ ...first, revision: 2, words: 20 }, false)
    if (reason === 'restore') localSave()
    const home = libraryWordCount(db)
    await tick()
    assert.equal(workers.length, previous + 2, reason)
    await workers.at(-1).reply([{ ...first, words: 20 }, second])
    assert.equal(await home, 24, reason)
  }
})

test('the first single-chapter save can provide a total while the original count is pending', async t => {
  const { db, workers, localSave, libraryWordCount, editionWordCounts } = await fixture(t)
  db.transaction = () => ({ objectStore: () => ({ count: () => requestFor(1) }) })
  const draft = editionWordCounts(db, edition)
  await tick()
  localSave({ ...first, revision: 2, words: 12 })
  const home = libraryWordCount(db)
  await tick()
  assert.equal(workers.length, 1)
  assert.equal(await home, 12)
  await workers[0].reply([first])
  assert.deepEqual([...(await draft)], [['a', 12]])
})
