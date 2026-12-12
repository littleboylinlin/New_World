import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { EditorView } from '@tiptap/pm/view'
import { appearance, onAppearanceChange } from '../appearance'

const key = new PluginKey<DecorationSet>('desktop-spelling')
type Word = { word: string; from: number; to: number }

function scripts({ bundled, added }: SpellingState) {
  const writingSystems = new Set([...bundled, ...added].map((language) => new Intl.Locale(language).maximize().script))
  return new RegExp([...writingSystems].filter(Boolean).map((script) => `\\p{Script=${script}}`).join('|') || '(?!)', 'u')
}

function wordsIn(block: Node, segmenter: Intl.Segmenter): Word[] {
  const words: Word[] = []
  const text = block.textBetween(0, block.content.size, '', ' ')
  for (const { isWordLike, segment, index } of segmenter.segment(text)) {
    if (isWordLike && segment.length <= 128) words.push({ word: segment, from: index, to: index + segment.length })
  }
  return words
}

function check(view: EditorView) {
  const desktop = window.newWorldDesktop!
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })
  const blocks = new WeakMap<Node, Word[]>()
  const cache = new Map<string, boolean>()
  let active = appearance().spellcheck
  let supported: RegExp | undefined
  let timer: number | undefined
  let revision = 0
  let selected: (Word & { doc: Node; ticket: string }) | undefined

  const display = (marks: DecorationSet) => view.dispatch(view.state.tr.setMeta(key, marks).setMeta('addToHistory', false))

  async function refresh() {
    const doc = view.state.doc
    const current = revision
    if (!active || view.composing) return
    const language = supported ?? scripts(await desktop.getSpellingDictionaries!())
    if (current !== revision) return
    supported = language
    const words: Word[] = []
    doc.descendants((block, position) => {
      if (!block.isTextblock) return
      let contents = blocks.get(block)
      if (!contents) {
        contents = wordsIn(block, segmenter)
        blocks.set(block, contents)
      }
      for (const { word, from, to } of contents) {
        if (language.test(word)) words.push({ word, from: position + 1 + from, to: position + 1 + to })
      }
      return false
    })
    const unknown = [...new Set(words.map(({ word }) => word))].filter((word) => !cache.has(word))
    for (let offset = 0; offset < unknown.length; offset += 1024) {
      const group = unknown.slice(offset, offset + 1024)
      const missing = new Set(await desktop.checkSpellingWords!(group))
      if (current !== revision) return
      for (const word of group) cache.set(word, missing.has(word))
    }
    if (view.composing) return
    display(DecorationSet.create(doc, words.filter(({ word }) => cache.get(word)).map(({ word, from, to }) =>
      Decoration.inline(from, to, { class: 'misspelled-word' }, { word }))))
    if (cache.size > 24_000) cache.clear()
  }

  function schedule() {
    window.clearTimeout(timer)
    revision++
    if (active) timer = window.setTimeout(() => { void refresh().catch(console.error) }, 250)
  }

  function context(event: MouseEvent) {
    if (!active || !view.editable || view.composing) return
    if (!(event.target instanceof Element) || !event.target.closest('.misspelled-word')) return
    const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
    if (position === undefined) return
    const mark = key.getState(view.state)?.find(position, position).find(({ from, to, spec }) =>
      view.state.doc.textBetween(from, to) === spec.word)
    if (!mark) return
    const ticket = crypto.randomUUID()
    selected = { word: mark.spec.word, from: mark.from, to: mark.to, doc: view.state.doc, ticket }
    event.preventDefault()
    void desktop.chooseSpellingSuggestion!(mark.spec.word, ticket, event.clientX, event.clientY).catch(console.error)
  }

  const stopChoice = desktop.onSpellingChoice!(({ ticket, suggestion }) => {
    const word = selected
    if (!active || !word || word.ticket !== ticket) return
    selected = undefined
    if (suggestion === undefined) {
      void desktop.learnSpellingWord!(word.word).catch(console.error)
    } else if (word.doc === view.state.doc && view.editable) {
      view.dispatch(view.state.tr.insertText(suggestion, word.from, word.to))
      view.focus()
    }
  })
  const stopDictionaries = desktop.onSpellingChanged!(() => {
    supported = undefined
    cache.clear()
    schedule()
  })
  const stopAppearance = onAppearanceChange(({ spellcheck }) => {
    if (active === spellcheck) return
    active = spellcheck
    schedule()
    if (!active) display(DecorationSet.empty)
  })
  view.dom.addEventListener('contextmenu', context)
  view.dom.addEventListener('compositionend', schedule)
  schedule()
  return {
    update(next: EditorView, previous: EditorView['state']) {
      if (next.state.doc !== previous.doc) schedule()
    },
    destroy() {
      active = false
      schedule()
      stopAppearance()
      stopDictionaries()
      stopChoice()
      view.dom.removeEventListener('contextmenu', context)
      view.dom.removeEventListener('compositionend', schedule)
    },
  }
}

export const DesktopSpelling = Extension.create({
  name: 'desktopSpelling',
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key,
      state: {
        init: () => DecorationSet.empty,
        apply(transaction, previous) {
          return transaction.getMeta(key) ?? previous.map(transaction.mapping, transaction.doc)
        },
      },
      props: { decorations: (state) => key.getState(state) },
      view: check,
    })]
  },
})
