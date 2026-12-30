import test from 'node:test'
import assert from 'node:assert/strict'
import { countText, wordCount } from '../../src/documents/word-count.ts'

// Frozen v0.32.1 semantics for a deterministic mixed-language differential test.
const ideographs = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}'
const fullWidth = '\\u3000-\\u303f\\uff01-\\uff60\\uffe0-\\uffee'
const letter = `(?:(?![${ideographs}])[\\p{L}\\p{N}\\p{M}])`
const marks = '“”‘’—…·'
const previous = new RegExp(`${letter}+(?:['’.\\-]${letter}+)*|[${ideographs}${fullWidth}]|[${marks}]+`, 'gu')
const east = new RegExp(`[${ideographs}${fullWidth}]`, 'u')
const shared = new RegExp(`^[${marks}]+$`, 'u')
function legacy(text) {
  let total = 0
  for (const match of text.matchAll(previous)) {
    const token = match[0]
    if (!shared.test(token)) { total++; continue }
    const before = text.slice(0, match.index).slice(-2)
    const after = text.slice(match.index + token.length, match.index + token.length + 2)
    if (east.test(Array.from(before).at(-1) ?? '') || east.test(Array.from(after)[0] ?? '')) total += Array.from(token).length
  }
  return total
}

test('mixed-script and punctuation runs match the established counts, including astral symbols', () => {
  const alphabet = [..."爱你，。 𠮷𫝀かぎカタカナＡＢＣ１１２＃ｚ１２abc'déêe\u0301…—-.’“”‘·💡\n‥한글१२"]
  let state = 789
  function next() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return alphabet[state % alphabet.length]
  }
  for (let i = 0; i < 2500; i++) {
    const line = Array.from({ length: 47 }, next).join('')
    assert.equal(countText(line), legacy(line), line)
  }
  assert.equal(countText('𠮷日かカ'.repeat(25000)), 100000)
})

test('formatting does not split a word, different blocks and hard breaks do', () => {
  const text = value => ({ type: 'text', text: value })
  assert.equal(wordCount({ type: 'doc', content: [
    { type: 'paragraph', content: [text('re'), { ...text('write'), marks: [{ type: 'bold' }] }] },
    { type: 'paragraph', content: [text('B'), { type: 'hardBreak' }, text('C')] },
  ] }), 3)
})
