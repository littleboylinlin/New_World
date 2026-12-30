import test from 'node:test'
import assert from 'node:assert/strict'
import { chapterBrief } from '../../src/documents/chapter-brief.ts'

const work = { library: 'original', bookId: 'book' }
const edition = { ...work, id: 'edit', chapters: ['x', 'y', 'z'].map(id => ({ id, title: 'Title ' + id })) }
const ref = (chapterId, editionId = 'edit') => ({ editionId, chapterId })
const location = id => ({ chapter: { ...ref(id), title: 'HIDDEN old name' }, note: 'HIDDEN global plan' })
const card = {
  kind: 'card', id: 'owl', name: 'Owl', wholeBook: false, chapters: [ref('y')], body: 'HIDDEN ending',
  states: [
    { ...ref('z'), text: 'HIDDEN later' },
    { ...ref('x'), text: 'has key' },
    { ...ref('y', 'edit-2'), text: 'HIDDEN other version' },
    { ...ref('lost'), text: 'HIDDEN missing' },
  ],
}
const thread = {
  ...work, id: 'thread', title: 'HIDDEN title', description: 'HIDDEN plan', resolved: true, notes: 'HIDDEN notes',
  setups: [location('x'), { note: 'HIDDEN orphan' }], payoffs: [location('z'), location('lost')],
}
const task = { id: 'task', title: 'Edit wind', description: 'HIDDEN global notes', updatedAt: 22,
  completedAt: null, deletedAt: null, link: { ...work, ...ref('y'), title: 'HIDDEN old title' } }
const tasks = [task, ...[
  { link: { ...task.link, ...ref('z') } }, { link: { ...task.link, ...ref('lost') } },
  { link: { ...task.link, library: 'reference' } }, { link: { ...task.link, bookId: 'other' } },
  { link: { ...task.link, editionId: 'edit-2' } }, { link: { ...task.link, unconfirmed: true } },
  { link: { ...task.link, editionId: undefined } }, { link: { ...task.link, chapterId: undefined } },
  { completedAt: 45 }, { deletedAt: 27 },
].map((data, i) => ({ ...task, id: String(i), title: 'HIDDEN task ' + i, updatedAt: 50, ...data }))]
const input = {
  cards: [card, { ...card, id: 'future', name: 'HIDDEN', chapters: [ref('z')] },
    { ...card, id: 'no-state', name: 'HIDDEN', wholeBook: true, states: [{ ...ref('z'), text: 'HIDDEN' }] }],
  clues: [thread, { ...thread, id: 'future', setups: [location('z')] }, { ...thread, id: 'other', bookId: 'wrong' }],
  tasks,
}
test('chapter brief projects evidence only through the live chapter, never global descriptions or later resolutions', () => {
  const result = chapterBrief(edition, 'y', input)
  assert.equal(result.current.title, 'Title y')
  assert.equal(result.previous.id, 'x')
  assert.deepEqual(result.states.map(r => [r.name, r.text, r.chapter.id]), [['Owl', 'has key', 'x']])
  assert.deepEqual(result.clues.map(c => [c.id, c.setup?.id, c.payoff?.id]), [['thread', 'x', undefined]])
  assert.equal(result.task.title, 'Edit wind')
  assert.equal(result.task.chapter.id, 'y')
  assert.equal(result.missing, true)
  assert.doesNotMatch(JSON.stringify(result), /HIDDEN|Title z/)
})

test('reordering recalculates the cutoff and latest states by order, not time or ID', () => {
  const result = chapterBrief({ ...edition, chapters: [edition.chapters[2], ...edition.chapters.slice(0, 2)] }, 'y', input)
  assert.equal(result.states.find(item => item.name === 'Owl').text, 'has key')
  const clue = result.clues.find(c => c.id === 'thread')
  assert.equal(clue.setup.id, 'x')
  assert.equal(clue.payoff.id, 'z')
  assert.equal(clue.open, true, 'a payoff preceding the setup does not close it')
  const closed = chapterBrief(edition, 'z', { ...input, clues: [{ ...thread, resolved: false }] })
  assert.equal(closed.clues[0].open, false, 'historical links do not use the global checkbox')
})

test('a copied edition cannot inherit references by shared chapter IDs, names or copiedFrom', () => {
  const copy = chapterBrief({ ...edition, id: 'copy', copiedFrom: edition.id }, 'y', input)
  assert.deepEqual(copy.states, [])
  assert.deepEqual(copy.clues, [])
  assert.equal(copy.task, undefined)
  assert.equal(copy.missing, false)
  assert.equal(chapterBrief(edition, 'deleted', input), undefined)
  assert.equal(chapterBrief({ ...edition, chapters: [...edition.chapters, edition.chapters[0]] }, 'x', input), undefined)
})

test('deleted links and tasks without a confirmed chapter never become guesses or nearest matches', () => {
  const result = chapterBrief({ ...edition, chapters: edition.chapters.slice(1) }, 'y', {
    ...input, tasks: [{ ...task, link: { ...task.link, chapterId: 'x' } }],
  })
  assert.equal(result.missing, true)
  assert.deepEqual(result.states, [])
  assert.deepEqual(result.clues, [])
  assert.equal(result.task, undefined)
  assert.equal(result.previous, undefined)
  assert.doesNotMatch(JSON.stringify(result), /HIDDEN/)
})
