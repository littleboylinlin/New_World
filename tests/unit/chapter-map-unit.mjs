import test from 'node:test'
import assert from 'node:assert/strict'
import { chapterMap, visibleRows } from '../../src/documents/chapter-brief.ts'
const work = { library: 'original', bookId: 'harbor' }
const edition = { ...work, id: 'main', chapters: ['a','b','c','d'].map(id => ({ id, title: 'Chapter ' + id })) }
const link = (chapterId, editionId = 'main') => ({ editionId, chapterId })
const place = id => ({ chapter: link(id), note: 'global plan' })
const card = { id: 'card', name: 'Élodie', wholeBook: false, chapters: [link('a'), link('b'), link('c'), link('d')],
  body: 'global plan', states: [{ ...link('b'), text: 'Blue' }, { ...link('d'), text: 'Hidden' }] }
const clue = { ...work, id: 'clue', title: 'Hidden', setups: [place('a'),place('c')], payoffs: [place('b'),place('d')], resolved: true }
const source = {
  clues: [clue, { ...clue, id: 'empty', setups: [place('d')], payoffs: [] }, { ...clue, id: 'wrong', library: 'reference' }],
  cards: [card, { ...card, id: 'unlinked', wholeBook: true, name: 'Hidden', states: [{ ...link('b','other'), text: 'Hidden' }] }],
}
test('table uses an ordered prefix, groups evidence in one cell and never carries global or future text', () => {
  const map = chapterMap(edition, 'c', source)
  assert.deepEqual(map.chapters.map(r => r.id), ['a', 'b', 'c'])
  assert.equal(map.rows.length, 2)
  assert.equal(map.rows[0].cells.get(1).link, true)
  assert.equal(map.rows[0].cells.get(1).state, 'Blue')
  assert.equal(map.rows[0].cells.has(3), false)
  assert.equal(map.rows[1].cells.get(0).setup, true)
  assert.equal(map.rows[1].cells.get(1).payoff, true)
  assert.doesNotMatch(JSON.stringify(map, (_, value) => value instanceof Map ? Array.from(value) : value), /global plan|Hidden|Chapter d/)
})
test('filter follows latest setup, independent of global completion, and hides clue names until explicitly requested', () => {
  const rows = id => chapterMap(edition, id, source).rows
  assert.equal(visibleRows(rows('c'), 'open', '', undefined).length, 1)
  assert.equal(visibleRows(rows('b'), 'open', '', undefined).length, 0)
  // At d the original clue is paid off and the separate d-only setup appears for the first time.
  assert.deepEqual(visibleRows(rows('d'), 'open', '', undefined).map(row => row.id), ['empty'])
  assert.equal(rows('d').find(row => row.id === 'clue').open, false)
  assert.equal(visibleRows(rows('c'), 'cards', 'E\u0301LO', undefined).length, 1)
  assert.equal(visibleRows(rows('c'), 'clues', 'hidden', undefined).length, 0)
  assert.equal(visibleRows(rows('c'), 'clues', 'hidden', new Map([['clue','Hidden']])).length, 1)
})
test('matrix never infers copied IDs, invalid targets, duplicate chapter identity or later links', () => {
  assert.equal(chapterMap({ ...edition, id: 'copy' }, 'c', source).rows.length, 0)
  assert.equal(chapterMap(edition, 'missing', source), undefined)
  assert.equal(chapterMap({ ...edition, chapters: [...edition.chapters, edition.chapters[0]] }, 'c', source), undefined)
  const map = chapterMap({ ...edition, chapters: edition.chapters.slice(1) }, 'c', source)
  assert.equal(map.missing, true)
  assert.equal(map.rows[1].cells.get(0).payoff, true)
  assert.equal(map.rows[1].cells.get(0).setup, undefined)
})

test('a state alone cannot reveal a chapter-specific card after its chapter links were moved or removed', () => {
  const current = link('b')
  const state = { ...current, text: 'Previously marked' }
  const cards = [[], [link('d')], [link('c', 'another edition')], [link('removed')]].map((chapters, index) =>
    ({ ...card, id: String(index), name: 'Hidden card', chapters, states: [state] }))
  cards.push({ ...card, id: 'visible', chapters: [link('a')], states: [state] })
  cards.push({ ...card, id: 'global', wholeBook: true, chapters: [], states: [state] })
  const result = chapterMap(edition, 'c', { cards, clues: [] })
  assert.deepEqual(result.rows.map(row => row.id), ['visible', 'global'])
  assert.deepEqual(visibleRows(result.rows, 'cards', 'Hidden'), [])
  assert.equal(result.missing, true)
})
