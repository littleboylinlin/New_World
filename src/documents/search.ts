import { Extension } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/core'

export interface Match { from: number; to: number }
export interface SearchQuery { text: string; matchCase: boolean; wholeWord: boolean }

interface SearchState {
  matches: Match[]
  active: number
  normal: DecorationSet
  decorations: DecorationSet
}

const searchKey = new PluginKey<SearchState>('novel-search')
const empty: SearchState = { matches: [], active: -1, normal: DecorationSet.empty, decorations: DecorationSet.empty }

// A name next to *any* letter, digit, combining mark or connector isn't a whole
// word. Keep substring search for Han and kana queries. Apostrophes and hyphens
// remain boundaries so a name also matches possessives and compound names.
const wordCharacter = /[\p{L}\p{N}\p{M}\p{Pc}]/u
const wordUnit = wordCharacter.source
// Soft hyphens, joiners and directional controls can be embedded in a word.
// Look past them without shifting offsets. Keep U+200B and U+2063 as separators.
const wordFormat = /[\u00AD\u061C\u200C-\u200F\u202A-\u202E\u2060\u2066-\u206F\uFEFF]/u
const unspaced = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u.source
const queryUnit = `(?!${unspaced})${wordUnit}`
const needsBoundary = new RegExp(queryUnit, 'u')

// A Unicode lookbehind missed the leading letter of “𐐀Ann” in WebKitGTK.
// Inspect the preceding code point forwards instead.
// Every character in wordFormat is a single UTF-16 unit.
function wordBefore(run: string, at: number) {
  while (at && wordFormat.test(run[at - 1])) at--
  if (!at) return false
  const start = at > 1 && run.codePointAt(at - 2)! > 0xffff ? at - 2 : at - 1
  return wordCharacter.test(run.slice(start, at))
}

function scan(doc: Node, { text, matchCase, wholeWord }: SearchQuery, found: (from: number, to: number) => void) {
  if (!text) return
  const literal = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // /u reads complete Unicode code points, while match.index and lastIndex still
  // use the UTF-16 offsets ProseMirror needs. A boundary never consumes a neighbor.
  // Inspect whole code points at both ends. A trailing Unicode property test
  // anchored with $ can miss astral letters in Firefox. Format controls at a
  // query edge should not weaken the corresponding outside boundary either.
  const units = wholeWord ? Array.from(text).filter(unit => !wordFormat.test(unit)) : []
  const checkBefore = units.length > 0 && needsBoundary.test(units[0])
  const after = units.length && needsBoundary.test(units[units.length - 1]) ? `(?!${wordFormat.source}*${wordUnit})` : ''
  const pattern = new RegExp(literal + after, matchCase ? 'gu' : 'giu')

  function searchRun(run: string, start: number) {
    pattern.lastIndex = 0
    for (let match = pattern.exec(run); match; match = pattern.exec(run)) {
      if (checkBefore && wordBefore(run, match.index)) {
        // A rejected occurrence may overlap a valid one ("xAnn-Ann-Ann").
        pattern.lastIndex = match.index + (run.codePointAt(match.index)! > 0xffff ? 2 : 1)
        continue
      }
      found(start + match.index, start + pattern.lastIndex)
    }
  }

  doc.descendants((node, position) => {
    if (!node.isTextblock) return true
    let start = 0
    let run = ''
    // Join text split by formatting, keeping the document positions of each text run.
    node.forEach((child, offset) => {
      if (child.isText) {
        if (!run) start = position + 1 + offset
        run += child.text
      } else if (run) {
        searchRun(run, start)
        run = ''
      }
    })
    if (run) searchRun(run, start)
    return false
  })
}

export function countMatches(doc: Node, query: SearchQuery) {
  let count = 0
  scan(doc, query, () => { count++ })
  return count
}

const matchDecoration = ({ from, to }: Match, active = false) =>
  Decoration.inline(from, to, { class: active ? 'found-text found-text-current' : 'found-text' })

function activeResult(doc: Node, state: SearchState, index: number): SearchState {
  const active = state.matches.length ? Math.max(0, Math.min(index, state.matches.length - 1)) : -1
  const match = state.matches[active]
  const decorations = match
    ? state.normal.remove([matchDecoration(match)]).add(doc, [matchDecoration(match, true)])
    : state.normal
  return { ...state, active, decorations }
}

export const SearchHighlight = Extension.create({
  name: 'novelSearch',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: searchKey,
      state: {
        init: () => empty,
        apply: (transaction, previous) => {
          const result = transaction.getMeta(searchKey) as SearchState | undefined
          if (result) return result
          // An edit invalidates every range until the panel searches the new document.
          return transaction.docChanged && previous !== empty ? { ...empty, active: previous.active } : previous
        },
      },
      props: { decorations: (state) => searchKey.getState(state)?.decorations },
    })]
  },
})

export function searchState(editor: Editor) {
  return searchKey.getState(editor.state)!
}

function applySearch(editor: Editor, result: SearchState) {
  editor.view.dispatch(editor.state.tr.setMeta(searchKey, result).setMeta('addToHistory', false))
  return result
}

export function setSearch(editor: Editor, query?: SearchQuery, preferred: number | ((matches: Match[]) => number) = 0) {
  if (!query?.text) return applySearch(editor, empty)
  const doc = editor.state.doc
  const matches: Match[] = []
  scan(doc, query, (from, to) => { matches.push({ from, to }) })
  const normal = DecorationSet.create(doc, matches.map((match) => matchDecoration(match)))
  const index = typeof preferred === 'number' ? preferred : preferred(matches)
  return applySearch(editor, activeResult(doc, { matches, normal, active: -1, decorations: normal }, index))
}

export function highlightMatch(editor: Editor, match: Match) {
  const decorations = DecorationSet.create(editor.state.doc, [matchDecoration(match, true)])
  // A story quote uses the same styling, but is never a find result.
  applySearch(editor, { ...empty, decorations })
}

export function selectMatch(editor: Editor, index: number) {
  const state = searchState(editor)
  return state.active === index ? state : applySearch(editor, activeResult(editor.state.doc, state, index))
}

export function leaveAtMatch(editor: Editor, match?: Match) {
  const transaction = editor.state.tr.setMeta(searchKey, empty).setMeta('addToHistory', false)
  if (match && editor.isEditable) transaction.setSelection(TextSelection.create(editor.state.doc, match.from))
  editor.view.dispatch(transaction)
  if (editor.isEditable) editor.view.focus()
}

export function replaceMatches(editor: Editor, matches: Match[], replacement: string) {
  if (!matches.length || !editor.isEditable || editor.view.composing) return false
  // Accept only the exact results of the live search, or its active hit.
  // Equal offsets can identify different text after a jump, edit or new query.
  const current = searchState(editor)
  if (matches !== current.matches && (matches.length !== 1 || matches[0] !== current.matches[current.active])) return false
  // insertText would otherwise apply the caret's pending typing style to the
  // first replacement, overriding the formatting of that match.
  const transaction = closeHistory(editor.state.tr).setStoredMarks(null)
  for (const { from, to } of [...matches].reverse()) transaction.insertText(replacement, from, to)
  editor.view.dispatch(transaction)
  editor.view.dispatch(closeHistory(editor.state.tr).setMeta('addToHistory', false))
  return true
}
