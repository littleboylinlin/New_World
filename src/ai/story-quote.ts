export function storyQuoteOffsets(text: string, quote: string) {
  const offsets: number[] = []
  if (quote) {
    for (let start = text.indexOf(quote); start >= 0; start = text.indexOf(quote, start + 1)) offsets.push(start)
  }
  return offsets
}
