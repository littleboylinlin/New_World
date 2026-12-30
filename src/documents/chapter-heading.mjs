/** A manuscript may start with whitespace or a scene break. Keep those blocks
 * in the file. Never look past actual prose or an illustration for a title. */
export function openingHeading({ title, content }) {
  for (const [index, block] of (content.content ?? []).entries()) {
    if (block.type === 'horizontalRule') continue
    if (block.type === 'paragraph') {
      if (block.content?.some(node => node.type !== 'hardBreak' && (node.type !== 'text' || node.text?.trim()))) return
      continue
    }
    if (block.type !== 'heading') return
    const text = (block.content ?? []).map(node => node.type === 'hardBreak' ? '\n' : node.text ?? '').join('')
    if (!text.trim()) continue
    return { index, text, matchesTitle: text.replace(/\s+/g, ' ').trim() === title }
  }
}

export function hasChapterHeading(chapter) {
  return openingHeading(chapter)?.matchesTitle ?? false
}
