import { annotationSegments, markAttributes } from './model'
import type { ReadingAnchor, ReadingAnnotation } from './model'

export interface ReadingSelection { from: number; to: number; quote: string; rect: DOMRect }
export interface AnnotationSurface {
  element: HTMLElement
  source: string
  kind: ReadingAnchor['kind']
  size: number
  quote: (from: number, to: number) => string
  selection: () => ReadingSelection | undefined
  range: (from: number, to: number) => Range
  render: (items: ReadingAnnotation[]) => void
  destroy: () => void
}

export function selectionRect(range: Range) {
  const view = window.visualViewport
  const top = view?.offsetTop ?? 0, bottom = top + (view?.height ?? innerHeight)
  return [...range.getClientRects()].filter((rect) => rect.height > 0 && rect.bottom >= top && rect.top <= bottom).at(-1) ?? range.getBoundingClientRect()
}

export function selectedRange(root: HTMLElement) {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  for (const node of [range.startContainer, range.endContainer]) {
    if (!root.contains(node) || (node instanceof Element ? node : node.parentElement)?.closest('[data-annotation-ui]')) return
  }
  return range
}

/** Text preview offsets count source characters only, without annotation UI in the text tree. */
export function textSurface(root: HTMLElement): AnnotationSurface {
  const source = root.textContent ?? ''
  const quote = (from: number, to: number) => source.slice(from, to)
  const offsetAt = (node: Node, offset: number) => {
    const range = document.createRange()
    range.selectNodeContents(root)
    range.setEnd(node, offset)
    const fragment = range.cloneContents()
    for (const ui of fragment.querySelectorAll('[data-annotation-ui]')) ui.remove()
    return fragment.textContent?.length ?? 0
  }
  const initial = root.querySelector('mark[data-preview-highlight]')
  const highlightFrom = initial ? offsetAt(initial, 0) : -1
  const highlightTo = initial ? offsetAt(initial, initial.childNodes.length) : -1
  let marked = false
  return {
    element: root, source, kind: 'text', size: source.length, quote,
    selection: () => {
      const range = selectedRange(root)
      if (!range) return
      const from = offsetAt(range.startContainer, range.startOffset)
      const to = offsetAt(range.endContainer, range.endOffset)
      const text = quote(from, to)
      if (to > from && text.trim()) return { from, to, quote: text, rect: selectionRect(range) }
    },
    range: (from, to) => {
      const range = document.createRange()
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let offset = 0, start = false
      while (walker.nextNode()) {
        const node = walker.currentNode as Text
        if (!start && offset + node.length >= from) { range.setStart(node, from - offset); start = true }
        if (offset + node.length >= to) { range.setEnd(node, to - offset); return range }
        offset += node.length
      }
      throw new RangeError('Annotation range outside source text')
    },
    render: (items) => {
      const segments = annotationSegments(items.filter((item) => item.display === 'mark'))
      if (!marked && !segments.length) return
      marked = segments.length > 0
      const boundaries = [...new Set([
        0, source.length, ...segments.flatMap(({ from, to }) => [from, to]),
        ...(initial ? [highlightFrom, highlightTo] : []),
      ])].sort((a, b) => a - b)
      const nodes: Node[] = []
      let index = 0
      for (let i = 0; i < boundaries.length - 1; i++) {
        const from = boundaries[i], to = boundaries[i + 1]
        while (segments[index] && segments[index].to <= from) index++
        const segment = segments[index]
        let text: Node = document.createTextNode(source.slice(from, to))
        if (initial && from >= highlightFrom && to <= highlightTo) {
          const mark = initial.cloneNode(false) as HTMLElement
          mark.append(text)
          text = mark
        }
        if (segment && segment.from <= from && segment.to >= to) {
          const mark = document.createElement('span')
          for (const [key, value] of Object.entries(markAttributes(segment.items))) mark.setAttribute(key, value)
          mark.append(text)
          nodes.push(mark)
        } else nodes.push(text)
      }
      root.replaceChildren(...nodes)
    },
    destroy: () => { if (marked || initial) root.textContent = source },
  }
}
