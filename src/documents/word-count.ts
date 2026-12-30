import type { JSONContent } from '@tiptap/core'

const ideographs = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}'
const fullWidth = '\\u3000-\\u303f\\uff01-\\uff60\\uffe0-\\uffee'
const letter = `(?:(?![${ideographs}])[\\p{L}\\p{N}\\p{M}])`
const sharedMarks = '“”‘’—…·'
// A word of letters or digits (joined by apostrophes, hyphens or dots), a Chinese/Japanese
// run, a full-width mark, or a run of quotes and dashes that both languages use.
const tokens = new RegExp(`${letter}+(?:['’.\\-]${letter}+)*|([${ideographs}]+)|[${fullWidth}]|([${sharedMarks}]+)`, 'gu')
const eastAsianEnd = new RegExp(`[${ideographs}${fullWidth}]$`, 'u')
const eastAsianStart = new RegExp(`^[${ideographs}${fullWidth}]`, 'u')

/**
 * Counts like a word processor's Chinese word count: each Chinese character and Chinese
 * punctuation mark is one, and each English (or other spaced-language) word is one.
 * Quotes and dashes count as Chinese punctuation only next to Chinese text.
 */
export function countText(text: string) {
  let total = 0
  // Match whole runs. A code point in an extension block can take two UTF-16
  // units. Do not group full-width letters with Han text: they form words.
  for (const match of text.matchAll(tokens)) {
    if (match[1]) {
      const run = match[1]
      for (let i = 0; i < run.length; i++) {
        if (run.codePointAt(i)! > 0xffff) i++
        total++
      }
    } else if (match[2]) {
      const at = match.index
      const end = at + match[0].length
      if (eastAsianEnd.test(text.slice(Math.max(0, at - 2), at)) || eastAsianStart.test(text.slice(end, end + 2))) {
        total += match[0].length
      }
    } else total++
  }
  return total
}

/** The text of a document with each block on its own line, so words never join across blocks. */
function plainText(node: JSONContent): string {
  if (node.text) return node.text
  if (node.type === 'hardBreak') return '\n'
  if (!node.content) return ''
  return node.content.map(plainText).join('') + '\n'
}

export function wordCount(content: JSONContent) {
  return countText(plainText(content))
}
