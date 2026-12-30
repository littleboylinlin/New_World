/** Local, deterministic editorial hints only. No dictionaries, network queries,
 * automatic replacements, or comparison of a character's speech to a standard. */
export interface ReviewChapter { title: string; text: string; heading?: string }

interface Finding {
  title: string
  heading?: string
  duplicate?: number
  empty: boolean
  blanks?: { line: number; length: number; groups: number }
  unmatched?: number
  name?: number // 0 denotes the chapter title.
}

interface Occurrence { word: string; chapter: number; line: number }

export const variants = [
  ['colour', 'color'], ['harbour', 'harbor'], ['favourite', 'favorite'], ['neighbour', 'neighbor'],
  ['honour', 'honor'], ['flavour', 'flavor'], ['centre', 'center'], ['theatre', 'theater'],
  ['grey', 'gray'], ['travelling', 'traveling'], ['travelled', 'traveled'], ['labelled', 'labeled'],
  ['organise', 'organize'], ['realise', 'realize'], ['defence', 'defense'], ['metre', 'meter'],
] as const
const vocabulary = new Set<string>(variants.flat())
const normalize = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
const bylineKey = (s: string) => normalize(s).replace(/[‘’ʼ]/g, "'").replace(/[‐‑]/g, '-')
const token = /[\p{L}\p{N}\p{M}_]+(?:['’‐‑-][\p{L}\p{N}\p{M}_]+)*/gu

// A short pen name should not flag the inside of another word (ÉAnn,
// Année). Han names can appear without spaces in continuous Chinese prose.
function authorPattern(author?: string) {
  const name = author && bylineKey(author)
  if (!name) return undefined
  const edge = /[\p{Script=Latin}\p{M}\p{N}]/u
  const first = edge.test(name[0]) ? '(?:^|[^\\p{L}\\p{M}\\p{N}_])' : ''
  const last = edge.test(name.at(-1)!) ? '(?:$|[^\\p{L}\\p{M}\\p{N}_])' : ''
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(first + literal + last, 'u')
}

export function reviewManuscript(input: ReviewChapter[], exceptions: readonly string[] = [], author?: string) {
  const ignored = new Set(exceptions.map(normalize))
  const titles = new Map<string, number>()
  const first = new Map<string, Occurrence>()
  const byline = authorPattern(author)
  let curly = false, straight = false
  const chapters = input.map(({ title, text, heading }, index): Finding => {
    const key = normalize(title)
    const result: Finding = { title, empty: !text.trim() || Boolean(heading && text.trim() === heading.trim()) }
    if (heading && normalize(heading) !== key) result.heading = heading
    if (titles.has(key)) result.duplicate = titles.get(key)
    else titles.set(key, index + 1)
    if (byline?.test(bylineKey(title))) result.name = 0
    let blankRun = 0
    let double: number | undefined, single: number | undefined, plain: number | undefined
    for (const [row, line] of text.split(/\r\n?|\n/).entries()) {
      const n = row + 1
      if (!line.trim()) {
        blankRun++
        if (blankRun === 2) {
          if (!result.blanks) result.blanks = { line: n - 1, length: 2, groups: 1 }
          else result.blanks.groups++
        } else if (blankRun > 2 && result.blanks?.groups === 1) result.blanks.length++
        continue
      }
      blankRun = 0
      if (byline && result.name === undefined && byline.test(bylineKey(line))) result.name = n
      for (const match of line.matchAll(token)) {
        const word = match[0].toLowerCase()
        if (vocabulary.has(word) && !ignored.has(word) && !first.has(word)) first.set(word, { word, chapter: index + 1, line: n })
      }
      const firstCharacter = line.search(/\S/)
      for (const quote of line.matchAll(/[“”‘’"]/g)) {
        const char = quote[0]
        if (char === '"') {
          straight = true
          plain = plain ? undefined : n
        } else if (char === '“') {
          curly = true
          // A speech may open again at the start of a new paragraph.
          if (double && quote.index > firstCharacter) result.unmatched ??= double
          double ??= n
        } else if (char === '”') {
          curly = true
          if (!double) result.unmatched ??= n
          double = undefined
        } else if (char === '‘') single ??= n
        else if (single && !/^[\p{L}\p{N}\p{M}]/u.test(line.slice(quote.index + 1))) {
          // A right apostrophe also occurs in possessives and contractions.
          single = undefined
        }
      }
    }
    const open = [result.unmatched, double, single, plain].filter((line): line is number => line !== undefined)
    if (open.length) result.unmatched = Math.min(...open)
    return result
  })
  const pairs: [Occurrence, Occurrence][] = []
  for (const [uk, us] of variants) {
    const a = first.get(uk), b = first.get(us)
    if (a && b) pairs.push([a, b])
  }
  return { chapters, variants: pairs, mixedQuotes: curly && straight }
}
