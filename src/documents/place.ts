import type { Editor } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { hashDocumentContent } from '../confirm-state'
import type { DocumentContent } from './model'
import type { ChapterPlace } from './editor-prefs'

// A restored backup can reuse both chapter ID and revision. Avoid saving
// actual prose in localStorage. Hash only nonempty selections, once per
// immutable ProseMirror document, never on the ordinary typing path.
const fingerprints = new WeakMap<Node, string>()
function selectionHash(doc: Node) {
  let value = fingerprints.get(doc)
  if (value === undefined) {
    value = hashDocumentContent(doc.toJSON() as DocumentContent)
    fingerprints.set(doc, value)
  }
  return value
}

/** Where a chapter is being read in a pane: the text at the pane's top, the scroll and the selection. */
export function measurePlace(editor: Editor, scroller: HTMLElement): Omit<ChapterPlace, 'at'> {
  const view = scroller.getBoundingClientRect()
  const text = editor.view.dom.getBoundingClientRect()
  const hit = editor.view.posAtCoords({ left: text.left + Math.min(40, text.width / 2), top: Math.max(view.top + 2, text.top + 2) })
  const position = hit?.pos ?? 0
  let offset = 0
  try { offset = editor.view.coordsAtPos(position).top - view.top } catch { /* Positions outside the text fall back to the raw scroll. */ }
  const { from, to } = editor.state.selection
  const hash = from !== to && editor.isEditable ? selectionHash(editor.state.doc) : undefined
  return { top: position, offset, scroll: scroller.scrollTop, height: scroller.scrollHeight, from, to, selectionHash: hash }
}

/** Puts a pane back where a chapter was left. A pane of another size follows the text instead. */
export function applyPlace(editor: Editor, scroller: HTMLElement, place: ChapterPlace | undefined, select = true) {
  const size = editor.state.doc.content.size
  if (!place) { scroller.scrollTop = 0; return }
  const { from, to } = place
  if (select && Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to && to <= size) {
    // A legacy or mismatched range must not overwrite unrelated text on the first key.
    const safe = from === to || !!place.selectionHash && place.selectionHash === selectionHash(editor.state.doc)
    try { editor.commands.setTextSelection(safe ? { from, to } : from) } catch { /* A stale place is skipped. */ }
  }
  scroller.scrollTop = place.scroll
  if (place.height !== undefined && Math.abs(place.height - scroller.scrollHeight) < 2) return
  if (place.top <= size) {
    try {
      const view = scroller.getBoundingClientRect()
      scroller.scrollTop += editor.view.coordsAtPos(place.top).top - view.top - place.offset
    } catch { /* Keeps the raw scroll. */ }
  }
}
