import test from 'node:test'
import assert from 'node:assert/strict'
import { chapterCharacters, maxTextLines, restoreTxtLines, sourceLines, splitLongLine, textPrefix } from '../../src/documents/text-layout.ts'

test('only rejoin conversion splits confirmed against the whole selected draft, preserving real line breaks', () => {
  const long = '潮'.repeat(159999) + '🌅' + 'x'.repeat(160001)
  const fragments = splitLongLine(long)
  assert.deepEqual(fragments.map(part => part.length), [159999, 160000, 3])
  assert.equal(fragments.join(''), long)
  assert.ok(fragments.every(part => part.isWellFormed()))
  const rows = ['Chapter I', '', long, '', 'A'.repeat(160000), '正文（续 1）', '']
  const original = rows.join('\r\n')
  const body = rows.flatMap(splitLongLine).join('\n')
  assert.equal(restoreTxtLines(body, original), rows.join('\n'))
  for (const changed of [body + 'Edited', body.replace('Chapter I', 'Another'), body.slice(4), body.replace('🌅', '🌁')]) {
    assert.equal(restoreTxtLines(changed, original), changed)
  }
  assert.equal(restoreTxtLines(body, body), body)
})

test('three rounds preserve an untitled 250,000-line TXT at the conversion limit', () => {
  const opening = '界'.repeat(chapterCharacters - 1) + '🌊末'
  const canonical = opening + '\n正文（续 1）\n' + 'line\n'.repeat(maxTextLines - 3)
  let source = canonical.replaceAll('\n', '\r\n')
  for (let round = 1; round <= 3; round++) {
    const rows = sourceLines(source)
    assert.equal(rows.length, maxTextLines)
    const draft = rows.map(line => line.length > chapterCharacters ? splitLongLine(line).join('\n') : line).join('\n')
    assert.equal(draft.length, canonical.length + 1)
    const exported = restoreTxtLines(draft, source)
    assert.equal(exported.length, canonical.length)
    assert.equal(exported, canonical)
    assert.equal(restoreTxtLines(draft, source + '\n'), draft)
    source = exported
  }
})

test('heading and excerpt limits preserve complete supplementary characters at the cut', () => {
  for (const limit of [120, 130]) {
    const prefix = '海'.repeat(limit - 1)
    assert.equal(textPrefix(prefix + '🌊风', limit), prefix)
    assert.equal(textPrefix('🌊' + prefix, limit), '🌊' + prefix.slice(1))
    assert.equal(textPrefix(prefix + '船', limit), prefix + '船')
  }
})
