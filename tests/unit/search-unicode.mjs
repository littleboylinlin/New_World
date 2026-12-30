import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Schema } from '@tiptap/pm/model'
import { countMatches } from '../../src/documents/search.ts'

const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'inline*' },
    text: { group: 'inline' },
    hardBreak: { inline: true, group: 'inline' },
  },
  marks: { strong: {} },
})

function count(source, text, wholeWord = true, matchCase = false) {
  const content = typeof source === 'string' ? [schema.text(source)] : source
  const doc = schema.node('doc', undefined, [schema.node('paragraph', undefined, content)])
  return countMatches(doc, { text, matchCase, wholeWord })
}

test('whole words preserve accents, astral letters, connector punctuation and digits', () => {
  const names = 'Ann Anne ANN ann’s Ann-Marie ÉAnn Année. I can’t travel; I can.'
  assert.equal(count(names, 'Ann'), 4)
  assert.equal(count(names, 'Ann', true, true), 2)
  assert.equal(count(names, 'Ann', false), 7)
  assert.equal(count(names, 'can'), 2)
  assert.equal(count('E\u0301Ann Ann\u0301 𝒜Ann Ann𝒜 ١Ann Ann２ _Ann Ann_ 中Ann Ann文', 'Ann'), 0)
  assert.equal(count('𝒜B 𝒜 B𝒜 𝒜𝒜 🌏𝒜!', '𝒜'), 2)
  assert.equal(count('É École café CAFÉ', 'É'), 1)
  assert.equal(count('猫咪 小猫 猫', '猫'), 3)
})

test('word edges respect formatting, explicit breaks and literal punctuation', () => {
  const bold = (text) => schema.text(text, [schema.mark('strong')])
  const mixed = [bold('A'), schema.text('nn'), schema.node('hardBreak'), schema.text('Ann'), bold('ée'), schema.text(' '), bold('É'), schema.text('Ann')]
  assert.equal(count(mixed, 'Ann'), 1)
  assert.equal(count('x[Ann]y [Ann]', '[Ann]'), 2)
  assert.equal(count('xAnn+ Ann+Ann', 'Ann+'), 1)
  assert.equal(count('AnnAnn Ann Ann', 'Ann'), 2)
})
