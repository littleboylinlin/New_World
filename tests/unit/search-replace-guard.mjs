import assert from 'node:assert/strict'
import test from 'node:test'
import { history, redo, undo } from '@tiptap/pm/history'
import { Schema } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { SearchHighlight, highlightMatch, replaceMatches, searchState, setSearch } from '../../src/documents/search.ts'

const schema = new Schema({
  nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} },
  marks: { strong: {}, em: {} },
})
const plain = s => schema.text(s)
const emphasis = s => schema.text(s, [schema.mark('em')])
const strong = s => schema.text(s, [schema.mark('strong')])
const documentOf = (...runs) => schema.node('doc', null, schema.node('paragraph', null, runs))

// Use actual ProseMirror documents, transactions, the find plugin and undo stack.
function manuscript(...runs) {
  const doc = documentOf(...runs)
  const plugins = [...SearchHighlight.config.addProseMirrorPlugins.call({}), history()]
  const editor = { isEditable: true, state: EditorState.create({ doc, plugins }) }
  editor.view = { composing: false, dispatch: tx => { editor.state = editor.state.apply(tx) } }
  return editor
}

const find = (editor, text, matchCase = false) => setSearch(editor, { text, matchCase, wholeWord: true }).matches

test('replacement follows the matched text, never the pending typing style at the caret', () => {
  const editor = manuscript(plain('🌍Ann’s '), emphasis('ANN'), plain('!'))
  const before = editor.state.doc
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(before)).setStoredMarks([schema.mark('strong')]))
  const matches = find(editor, 'Ann')
  assert.deepEqual(matches, [{ from: 3, to: 6 }, { from: 9, to: 12 }])
  replaceMatches(editor, matches, 'Jo')
  const expected = documentOf(plain('🌍Jo’s '), emphasis('Jo'), plain('!'))
  assert.deepEqual(editor.state.doc.toJSON(), expected.toJSON())
  assert.ok(undo(editor.state, editor.view.dispatch))
  assert.ok(editor.state.doc.eq(before))
  assert.ok(redo(editor.state, editor.view.dispatch))
  assert.ok(editor.state.doc.eq(expected))
})

test('astral case folding, two-unit offsets and accents split across marks survive a length change', () => {
  const editor = manuscript(plain('💡'), strong('𐐀'), plain("nn's "), emphasis('𐐨NN'), plain(' 𐐀nn'), strong('\u0301'))
  assert.deepEqual(find(editor, '𐐀nn', true), [{ from: 3, to: 7 }])
  const matches = find(editor, '𐐀nn')
  assert.deepEqual(matches, [{ from: 3, to: 7 }, { from: 10, to: 14 }])
  replaceMatches(editor, matches, 'Jo🌼e\u0301')
  const expected = documentOf(plain('💡'), strong('Jo🌼e\u0301'), plain("'s "), emphasis('Jo🌼e\u0301'), plain(' 𐐀nn'), strong('\u0301'))
  assert.deepEqual(editor.state.doc.toJSON(), expected.toJSON())
})

test('invisible formatting inside a name is not a whole-word break', () => {
  const editor = manuscript(plain('É\u00adAnn Ann'), strong('\u00ad'), plain('ée 𐐀\u200cAnn Ann\u200d\u0301 Ann\u2060ée Ann\ufeff4'))
  assert.deepEqual(find(editor, 'Ann'), [])
  const separate = manuscript(plain("Ann's ann’s Ann-Marie Ann\u200bée \u200eAnn \u2066Ann\u2069 Ann\u2063ée"))
  assert.equal(find(separate, 'Ann').length, 7)
  const left = manuscript(strong('𐐀'), plain('Ann 𐐀\u200cAnn 𐐀\u00adAnn 🌍Ann'))
  const matches = find(left, 'Ann')
  assert.equal(matches.length, 1)
  replaceMatches(left, matches, 'Jo')
  assert.equal(left.state.doc.textContent, '𐐀Ann 𐐀\u200cAnn 𐐀\u00adAnn 🌍Jo')
  const overlap = manuscript(plain('xAnn-Ann-Ann'))
  assert.deepEqual(find(overlap, 'Ann-Ann'), [{ from: 6, to: 13 }])
})

test('read-only and composing editor states reject replacement without creating history', () => {
  for (const mode of ['read', 'ime']) {
    const editor = manuscript(plain('Ann Ann'))
    const before = editor.state.doc
    const matches = find(editor, 'Ann')
    editor.view.composing = mode === 'ime'
    editor.isEditable = mode !== 'read'
    replaceMatches(editor, matches, 'Jo')
    assert.ok(editor.state.doc.eq(before))
    assert.equal(undo(editor.state, editor.view.dispatch), false)
  }
})

test('a quote jump must not turn an unrelated highlight into a replacement target', () => {
  const editor = manuscript(plain('Ann sails. A blue ring.'))
  const before = editor.state.doc
  assert.deepEqual(find(editor, 'Ann'), [{ from: 1, to: 4 }])
  // The story checker reuses the find decorations to bring this quote into view.
  const quote = { from: 12, to: 24 }
  highlightMatch(editor, quote)
  const visible = searchState(editor)
  assert.deepEqual(visible.decorations.find().map(({ from, to }) => ({ from, to })), [quote])
  replaceMatches(editor, visible.matches, 'Jo')
  assert.equal(editor.state.doc.textContent, before.textContent)
  assert.equal(undo(editor.state, editor.view.dispatch), false)
  editor.view.dispatch(editor.state.tr.insertText('!', 1))
  assert.deepEqual(searchState(editor).decorations.find(), [])
  replaceMatches(editor, find(editor, 'Ann'), 'Jo')
  assert.equal(editor.state.doc.textContent, '!Jo sails. A blue ring.')
})

test('replacement rejects stale results from an edit, another document, or a different query', () => {
  const editor = manuscript(plain('Ann sails. A blue ring.'))
  const other = manuscript(plain('Ann sails. A blue ring.'))
  const previous = find(editor, 'Ann')
  const before = editor.state.doc
  const current = find(editor, 'blue')
  for (const stale of [previous, find(other, 'Ann'), [{ from: 1, to: 4 }], [current[0], ...previous]]) {
    assert.equal(replaceMatches(editor, stale, 'Jo'), false)
    assert.ok(editor.state.doc.eq(before))
  }
  editor.view.dispatch(editor.state.tr.insertText('!!', 1))
  const edited = editor.state.doc
  assert.equal(replaceMatches(editor, current, 'Jo'), false)
  assert.ok(editor.state.doc.eq(edited))
  assert.equal(replaceMatches(editor, find(editor, 'blue'), 'silver'), true)
  assert.equal(editor.state.doc.textContent, '!!Ann sails. A silver ring.')
})

test('whole-word checks apply to both ends of an astral query even next to format controls', () => {
  const editor = manuscript(plain('𐐀Ann Ann𐐀 𐐨 𐐀𐐀 𐐀\u00adAnn Ann\u00ad𐐀'))
  assert.deepEqual(find(editor, '𐐀'), [{ from: 13, to: 15 }])
  assert.deepEqual(find(editor, '\u00ad𐐀'), [])
  assert.deepEqual(find(editor, '𐐀\u00ad'), [])
  assert.deepEqual(find(editor, '𐐀Ann'), [{ from: 1, to: 6 }])
})
