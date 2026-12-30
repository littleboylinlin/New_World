import { t } from './i18n'
import { openLibrary, resultOf } from './library'

const registration = 'new-world:pending-trial:'
const trialName = (id: string) => 'new-world-restore-trial-' + id
const proofStore = (proof: string) => 'trial-proof-' + proof
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

async function removeTrial(id: string) {
  await resultOf(indexedDB.deleteDatabase(trialName(id)))
  localStorage.removeItem(registration + id)
}

/** Keep a random receipt, never a password, pathname or decrypted record. Before a
 * trial can write plaintext there must be a durable cleanup instruction. */
export async function withTrialLibrary<T>(work: (db: IDBDatabase, stores: string[]) => Promise<T>) {
  const id = crypto.randomUUID()
  const proof = crypto.randomUUID()
  const run = async () => {
    const open = openLibrary(trialName(id), proofStore(proof))
    let created = false
    open.addEventListener('upgradeneeded', event => { created = event.oldVersion === 0 })
    const db = await resultOf(open)
    try {
      if (!created) throw new Error(t('library.theLocalLibraryOperationFailedTryAgain'))
      localStorage.setItem(registration + id, proof)
      return await work(db, Array.from(db.objectStoreNames).filter(name => name !== proofStore(proof)))
    } finally {
      db.close()
      if (created) await removeTrial(id)
    }
  }
  return navigator.locks ? navigator.locks.request(trialName(id), run) : run()
}

async function retire(id: string) {
  const key = registration + id
  const proof = localStorage.getItem(key)
  if (!proof || !uuid.test(proof)) return
  const open = indexedDB.open(trialName(id))
  let missing = false
  open.onupgradeneeded = () => {
    // An interrupted deletion may already have removed the database.
    missing = true
    open.transaction!.abort()
  }
  const db = await resultOf(open).catch(error => {
    if (!missing) throw error
    if (localStorage.getItem(key) === proof) localStorage.removeItem(key)
  })
  if (!db) return
  const owned = db.objectStoreNames.contains(proofStore(proof))
  db.close()
  // A same-prefix or even same-name database without our private marker is not ours.
  if (owned && localStorage.getItem(key) === proof) await removeTrial(id)
}

/** Recover after a tab crash. Never close another tab's trial or block the live library. */
export async function cleanupTrialLibraries() {
  const ids: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(registration)) ids.push(key.slice(registration.length))
    }
  } catch { return }
  for (const id of ids) {
    if (!uuid.test(id)) continue
    try {
      if (navigator.locks) {
        await navigator.locks.request(trialName(id), { ifAvailable: true }, lock => lock ? retire(id) : undefined)
      } else await retire(id)
    } catch { /* The registration remains available for the next start. */ }
  }
}
