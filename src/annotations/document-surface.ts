import { Extension } from '@tiptap/core'
import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { annotationSegments, markAttributes } from './model'
import { selectedRange, selectionRect } from './surface'
import type { AnnotationSurface } from './surface'

const annotationKey = new PluginKey<DecorationSet>('reading-annotations')
export const AnnotationDecorations = Extension.create({
  name: 'readingAnnotations',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: annotationKey,
      filterTransaction: (tr) => !tr.docChanged || this.editor.isEditable,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, previous) => tr.getMeta(annotationKey) ?? (tr.docChanged ? DecorationSet.empty : previous),
      },
      props: { decorations: (state) => annotationKey.getState(state) },
    })]
  },
})

export function documentSurface(editor: Editor): AnnotationSurface {
  const root = editor.view.dom
  const doc = editor.state.doc
  const quote = (from: number, to: number) => doc.textBetween(from, to, '\n', '\n')
  const set = (decorations: Decoration[]) => {
    if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(annotationKey, DecorationSet.create(editor.state.doc, decorations)).setMeta('addToHistory', false))
  }
  return {
    element: root, source: JSON.stringify(doc.toJSON()), kind: 'document', size: doc.content.size, quote,
    selection: () => {
      const range = selectedRange(root)
      if (!range) return
      try {
        const from = editor.view.posAtDOM(range.startContainer, range.startOffset, 1)
        const to = editor.view.posAtDOM(range.endContainer, range.endOffset, -1)
        const text = quote(from, to)
        if (to > from && text.trim()) return { from, to, quote: text, rect: selectionRect(range) }
      } catch { /* A selection in a removed node is no longer usable. */ }
    },
    range: (from, to) => {
      const start = editor.view.domAtPos(from, 1), end = editor.view.domAtPos(to, -1)
      const range = document.createRange()
      range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset)
      return range
    },
    render: (items) => set(annotationSegments(items.filter((item) => item.display === 'mark'))
      .map(({ from, to, items }) => Decoration.inline(from, to, markAttributes(items)))),
    destroy: () => set([]),
  }
}
