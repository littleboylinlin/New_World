import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileIdentity } from '../../src/file-check.ts'
import { matchesProjectFile, writeProjectFile } from '../../src/projects/web-save.ts'

// Node 22 has no Web Locks. Model its per-name queue there, and use real locks
// when available. Each writer sees the old bytes until a staged stream closes.
function withLocks(t) {
  if (navigator.locks) return
  const queues = new Map()
  const locks = {
    request(name, run) {
      const next = (queues.get(name) ?? Promise.resolve()).then(run)
      queues.set(name, next.catch(() => {}))
      return next
    },
  }
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  t.after(() => { delete navigator.locks })
}

for (const prior of ['', 'REVIEWED']) {
  test('concurrent Web saves to ' + (prior ? 'a reviewed version' : 'an empty destination') + ' publish once if the browser ignores exclusive mode', async t => {
    withLocks(t)
    const selected = new Blob([prior])
    let current = selected
    let writers = 0
    const handle = {
      async createWritable(options) {
        assert.equal(options.mode, 'exclusive')
        writers++
        let staged
        return {
          async write(blob) { staged = blob },
          async close() { current = staged },
          async abort() { staged = undefined },
        }
      },
    }
    const check = async () => {
      if (current !== selected) throw new Error('destination changed')
    }
    const candidates = ['FIRST', 'SECOND'].map(text => new Blob([text]))
    const results = await Promise.allSettled(candidates.map(blob => writeProjectFile(handle, blob, check)))
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
    assert.match(results.find(result => result.status === 'rejected').reason.message, /destination changed/)
    assert.equal(writers, 1)
    assert.equal(current, candidates[results.findIndex(result => result.status === 'fulfilled')])
  })
}

test('an external edit while the last file snapshot is being hashed aborts the staged save', async () => {
  const selected = new File(['APPROVED'], 'work.newworld', { lastModified: 1000 })
  const external = new File(['NEW EDIT'], selected.name, { lastModified: 2000 })
  const expected = await fileIdentity(selected)
  let current = selected
  let staged, aborted = false
  const handle = {
    async getFile() { return current },
    async createWritable() {
      return {
        async write(blob) { staged = blob },
        async close() { current = staged },
        async abort() { aborted = true },
      }
    },
  }
  const digest = async snapshot => {
    // The last block is already in memory when another app changes the file.
    const pending = fileIdentity(snapshot)
    if (staged) current = external
    return pending
  }
  const check = async () => {
    if (!await matchesProjectFile(handle, selected, expected, digest)) throw new Error('destination changed')
  }
  await assert.rejects(writeProjectFile(handle, new Blob(['LOCAL']), check), /destination changed/)
  assert.equal(aborted, true)
  assert.equal(current, external)
})
