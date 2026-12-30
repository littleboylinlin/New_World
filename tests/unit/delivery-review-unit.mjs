import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewManuscript } from '../../src/documents/delivery-review.ts'
import { metadataLimits, readSpellingExceptions, validateWorkMetadata } from '../../src/work-metadata.ts'

test('marks repeated chapter names, missing text, differing first headings, consecutive blanks, author names and quote locations', () => {
  const input = [
    { title: 'Chapter 1', heading: 'Chapter 2', text: 'Chapter 2\nI left.\n\n   \n\n“Let’s go.\nBy Marina Lee.' },
    { title: ' chapter  1 ', text: '' },
    { title: 'Marina Lee', text: '“Home,” she said.\n"Not yet.' },
  ]
  const prior = structuredClone(input)
  const report = reviewManuscript(input, [], 'Marina Lee')
  assert.equal(report.chapters[0].heading, 'Chapter 2')
  assert.deepEqual(report.chapters[0].blanks, { line: 3, length: 3, groups: 1 })
  assert.equal(report.chapters[0].unmatched, 6)
  assert.equal(report.chapters[0].name, 7)
  assert.equal(report.chapters[1].duplicate, 1)
  assert.equal(report.chapters[1].empty, true)
  assert.equal(report.chapters[2].unmatched, 2)
  assert.equal(report.chapters[2].name, 0)
  assert.equal(report.mixedQuotes, true)
  assert.deepEqual(input, prior)
})

test('treats apostrophes, dialogue, accents, hyphenated names and character voices as prose', () => {
  const input = [{ title: 'One', text: '“Élodie’s harbour-side café isn’t far,” she said.\n\n‘Mind your step,’ he said. The sailors’ boat can\'t float.\nAnnée and café. ’Tis dawn.' }]
  const report = reviewManuscript(input)
  assert.equal(report.chapters[0].unmatched, undefined)
  assert.equal(report.chapters[0].blanks, undefined)
  assert.equal(report.mixedQuotes, false)
  assert.deepEqual(report.variants, [])
})

test('only flags known variant pairs when both occur, with first locations in the current selection and per-book exceptions', () => {
  const first = { title: 'Dawn', text: 'Colour of the harbor,\nthe COLOR of the harbour.\nCafécolor and coloré.' }
  const next = { title: 'Twilight', text: 'The theatre near the river.\nThe Theater by the Moon.' }
  const variants = reviewManuscript([first, next]).variants
  assert.equal(variants.length, 3)
  assert.deepEqual(variants.find(pair => pair[0].word === 'colour'), [
    { word: 'colour', chapter: 1, line: 1 }, { word: 'color', chapter: 1, line: 2 },
  ])
  assert.deepEqual(reviewManuscript([first], ['COLOUR']).variants, [[
    { word: 'harbour', chapter: 1, line: 2 }, { word: 'harbor', chapter: 1, line: 1 },
  ]])
  assert.deepEqual(reviewManuscript([{ title: 'End', text: 'Colour Écolor colorée co-color color_2 color\u0301' }]).variants, [])
})

test('recognized spelling exceptions stay bounded while old opaque work metadata remains valid and untouched', () => {
  for (const spellingExceptions of [null, { future: true }, ['a', 1], ['a\nb'], ['x'.repeat(metadataLimits.tag + 1)], ['']]) {
    const metadata = { spellingExceptions }
    const before = structuredClone(metadata)
    validateWorkMetadata(metadata)
    assert.equal(readSpellingExceptions(metadata), undefined)
    assert.deepEqual(metadata, before)
  }
  assert.deepEqual(readSpellingExceptions(), [])
  assert.deepEqual(readSpellingExceptions({ spellingExceptions: ['Élodie', 'Harbour'] }), ['Élodie', 'Harbour'])
})

test('author hints respect accented names and handle punctuation literally', () => {
  const first = { title: 'Année', text: 'ÉAnn. Année. Ann\u0301. Joanna.\nWritten by Ann.' }
  assert.equal(reviewManuscript([first], [], 'Ann').chapters[0].name, 2)
  const second = { title: 'By A. Lee (Jr.)', text: 'A$ Lee (Jr.)' }
  assert.equal(reviewManuscript([second], [], 'A. Lee (Jr.)').chapters[0].name, 0)
  assert.equal(reviewManuscript([{ title: '序章', text: '本文由林海撰写。' }], [], '林海').chapters[0].name, 1)
})

test('byline hints match typographic punctuation in the title and prose without changing names or matching a longer surname', () => {
  const author = "Mae O'Neil-Smith"
  const input = [
    { title: 'By Mae O’Neil‑Smith', text: 'The End.' },
    { title: 'Afterword', text: 'Thank you.\nBy Mae OʼNeil‐Smith.' },
    { title: 'By Mae O’Neil-Smithson', text: 'By Esmae O’Neil-Smith.' },
  ]
  const before = structuredClone(input)
  assert.deepEqual(reviewManuscript(input, [], author).chapters.map(chapter => chapter.name), [0, 2, undefined])
  assert.deepEqual(reviewManuscript([{ title: 'Notes', text: author }], [], 'Mae O’Neil‑Smith').chapters[0].name, 1)
  assert.deepEqual(input, before)
})
