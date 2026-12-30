import test from 'node:test'
import assert from 'node:assert/strict'
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js'
import { headingRule, possibleHeading } from '../../src/documents/chapter-lines.ts'
import { epubExport } from '../../src/documents/epub-export.ts'

test('a full stop after a chapter number is a title, not the start of a subtitle', () => {
  for (const [line, rule] of [
    ['Chapter One.', 'words'], ['Chapter Twenty-One.', 'words'], ['CHAPTER XII.', 'roman'],
    ['Chapter 2.', 'number'], ['Part Ⅲ．', 'roman'], ['Epilogue.', 'section'],
  ]) {
    assert.equal(headingRule(line), rule, line)
    assert.equal(possibleHeading(line), true, line)
  }
  for (const line of ['Chapter One was missing.', 'Chapter IV ends here.', 'Chapter 2 is missing.', 'Chapter IIX.']) {
    assert.equal(headingRule(line), undefined, line)
  }
})

test('EPUB emits the opening heading once through blank paragraphs and scene breaks, never hiding intervening prose', async () => {
  const title = 'Chapter One'
  const blank = { type: 'paragraph' }
  const space = { type: 'paragraph', content: [{ type: 'text', text: '    ' }] }
  const breakLine = { type: 'horizontalRule' }
  const heading = { type: 'heading', attrs: { level: 2 }, content: [
    { type: 'text', text: 'Chapter ' }, { type: 'text', text: 'One', marks: [{ type: 'italic' }] },
  ] }
  const prose = { type: 'paragraph', content: [{ type: 'text', text: 'Not a title.' }] }
  const chapters = [[blank, space, heading, prose], [breakLine, heading, prose], [blank, prose, heading]]
    .map(content => ({ title, content: { type: 'doc', content } }))
  const before = structuredClone(chapters)
  const reader = new ZipReader(new BlobReader(await epubExport({ title: 'Crossing', chapters })), { useWebWorkers: false })
  try {
    const entries = await reader.getEntries()
    for (const [index, chapter] of chapters.entries()) {
      const path = 'OEBPS/chapters/chapter-00' + (index + 1) + '.xhtml'
      const html = await entries.find(entry => entry.filename === path).getData(new TextWriter())
      const body = html.slice(html.indexOf('<body'))
      assert.equal((body.match(/<h1>/g) ?? []).length, index === 2 ? 1 : 0)
      assert.equal((body.match(/<h2>/g) ?? []).length, 1)
      assert.match(body, /Not a title\./)
      if (index === 0) assert.match(body, /<p><br\/><\/p>\s*<p>    <\/p>\s*<h2>/)
      if (index === 1) assert.match(body, /<hr\/>\s*<h2>/)
      assert.deepEqual(chapter, before[index])
    }
  } finally { await reader.close() }
})
