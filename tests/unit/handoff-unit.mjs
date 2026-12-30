import assert from 'node:assert/strict'
import test from 'node:test'
import { exactPairs, handoffRows, pair, lineChanges } from '../../src/documents/handoff.ts'

const chapters = values => values.map(([title, key, readable = true], index) =>
  ({ id: title + '-' + index, title, key, readable, position: index + 1, words: 1, stale: 0 }))

test('a unique complete body is required; same titles, duplicated bodies, repeated names and empty drafts prove no identity', () => {
  const old = chapters([['Dawn', 1], ['Echo', 2], ['Echo', 3], ['Keep', 4], ['End', 4], ['One', 5], ['Blank', 6, false]])
  const next = chapters([['Morning', 1], ['Echo', 2], [' ECHO ', 3], ['Same', 4], ['One', 7], ['Blank', 6, false]])
  const before = structuredClone([old, next])
  const pairs = exactPairs(old, next)
  assert.deepEqual([...pairs], [[old[0].id, { id: next[0].id, manual: false }]])
  const rows = handoffRows(old, next, pairs)
  assert.equal(rows.filter(row => row.duplicate).length, 4)
  assert.equal(rows.filter(row => !row.before).length, 5)
  assert.equal(rows.filter(row => !row.after).length, 6)
  assert.equal(rows[0].renamed, true)
  assert.equal(rows[0].changed, false)
  assert.deepEqual([old, next], before)
})

test('manual pairing is one-to-one, admits changed prose and does not mutate the source or create spurious moves after insertion', () => {
  const old = chapters([['A', 1], ['B', 2], ['C', 3], ['D', 4]])
  const next = chapters([['New', 9], ['B', 2], ['Edited C', 7], ['D', 4]])
  const pairs = exactPairs(old, next)
  assert.equal(pair(pairs, old, next, 'missing', next[2].id), false)
  assert.equal(pair(pairs, old, next, old[2].id, next[2].id), true)
  assert.equal(pair(pairs, old, next, old[0].id, next[2].id), false)
  assert.equal(pair(pairs, old, next, old[2].id, next[0].id), false)
  const report = handoffRows(old, next, pairs)
  const changed = report.find(row => row.manual)
  assert.equal(changed.changed, true)
  assert.equal(changed.renamed, true)
  assert.equal(report.filter(row => row.moved).length, 0)
  assert.equal(report.filter(row => row.before && row.after).length, 3)
  assert.equal(handoffRows(old.slice(1), next, pairs).filter(row => row.moved).length, 0)
  pairs.delete(old[2].id)
  assert.deepEqual(pairs, exactPairs(old, next))
})

test('moves refer only to relative order among paired chapters, regardless of raw numbering or unpaired insertions', () => {
  const old = chapters([['A', 1], ['B', 2], ['C', 3], ['D', 4]])
  const next = chapters([['Added', 9], ['B', 2], ['A', 1], ['C', 3], ['D', 4]])
  const rows = handoffRows(old, next, exactPairs(old, next))
  assert.deepEqual(rows.filter(row => row.moved).map(row => row.before.title).sort(), ['A', 'B'])
})

test('on-demand text comparison respects blank lines, insertions, deletions and repeated lines', () => {
  const diff = lineChanges(['opening', 'old', '', 'moon', 'tail', 'removed'], ['opening', 'new', '', 'moon', 'extra', 'tail'])
  assert.deepEqual(diff, [
    { before: [1, 2], after: [1, 2] },
    { before: [4, 4], after: [4, 5] },
    { before: [5, 6], after: [6, 6] },
  ])
  assert.deepEqual(lineChanges(['a', '', 'a'], ['a', '', 'a']), [])
  assert.deepEqual(lineChanges(['a', '', 'a'], ['a', 'a']), [{ before: [1, 2], after: [1, 1] }])
  assert.deepEqual(lineChanges([], ['new']), [{ before: [0, 0], after: [0, 1] }])
})

test('large drafts use monotonic exact anchors, never a quadratic comparison matrix', () => {
  const old = Array.from({ length: 25000 }, (_, n) => 'The harbour, paragraph ' + n)
  const next = [...old]
  next[100] = 'A different paragraph.'
  next.splice(22000, 0, 'Inserted.')
  assert.deepEqual(lineChanges(old, next), [
    { before: [100, 101], after: [100, 101] },
    { before: [22000, 22000], after: [22000, 22001] },
  ])
})

test('every reported range is monotonic and every unmarked line matches exactly across repeated and reordered passages', () => {
  const choices = ['a', 'b', '', 'a', '北海', 'I', '2', 'changed']
  let seed = 71
  function integer(size) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return Math.floor(seed / 4294967296 * size)
  }
  function lines() { return Array.from({ length: integer(45) }, () => choices[integer(choices.length)]) }
  for (let i = 0; i < 500; i++) {
    const a = lines(), b = lines()
    let lastA = 0, lastB = 0
    for (const range of lineChanges(a, b)) {
      const [fromA, toA] = range.before
      const [fromB, toB] = range.after
      assert.ok(lastA <= fromA && fromA <= toA && toA <= a.length)
      assert.ok(lastB <= fromB && fromB <= toB && toB <= b.length)
      assert.deepEqual(a.slice(lastA, fromA), b.slice(lastB, fromB))
      assert.notDeepEqual(a.slice(fromA, toA), b.slice(fromB, toB))
      lastA = toA
      lastB = toB
    }
    assert.deepEqual(a.slice(lastA), b.slice(lastB))
  }
})
