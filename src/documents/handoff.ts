/** This is an in-memory comparison of two saved drafts. Chapter IDs are local
 * to an edition and copiedFrom is not a chapter map. Never pair by position,
 * resemblance, or title alone. */
export interface HandoffChapter {
  id: string
  position: number
  title: string
  words: number
  key: number // local equivalence class for identical serialized document trees
  readable: boolean
  digest: string
  revision: number
  annotationRevision?: number
  anchorDigest?: string
  valid: number
  stale: number
  damaged: boolean
}
export type Pairs = Map<string, { id: string; manual: boolean }>
export interface HandoffRow {
  before?: HandoffChapter
  after?: HandoffChapter
  manual: boolean
  duplicate: boolean
  changed: boolean
  renamed: boolean
  moved: boolean
  annotationIssue: boolean
}

function duplicates<T>(values: T[]) {
  const seen = new Set<T>()
  const repeated = new Set<T>()
  for (const value of values) {
    if (seen.has(value)) repeated.add(value)
    seen.add(value)
  }
  return repeated
}

const name = ({ title }: HandoffChapter) => title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

function eligible(chapters: HandoffChapter[]) {
  const repeatedNames = duplicates(chapters.map(name))
  const repeatedContent = duplicates(chapters.map(chapter => chapter.key))
  return chapters.filter(chapter => chapter.readable && !repeatedNames.has(name(chapter)) && !repeatedContent.has(chapter.key))
}

export function exactPairs(before: HandoffChapter[], after: HandoffChapter[]): Pairs {
  const candidates = new Map(eligible(after).map(chapter => [chapter.key, chapter.id]))
  const pairs: Pairs = new Map()
  for (const chapter of eligible(before)) {
    const id = candidates.get(chapter.key)
    if (id) pairs.set(chapter.id, { id, manual: false })
  }
  return pairs
}

export function pair(pairs: Pairs, before: HandoffChapter[], after: HandoffChapter[], left: string, right: string) {
  if (!before.some(chapter => chapter.id === left) || !after.some(chapter => chapter.id === right)
    || pairs.has(left) || [...pairs.values()].some(match => match.id === right)) return false
  pairs.set(left, { id: right, manual: true })
  return true
}

export function handoffRows(before: HandoffChapter[], after: HandoffChapter[], pairs: Pairs) {
  const leftDuplicates = duplicates(before.map(name))
  const rightDuplicates = duplicates(after.map(name))
  const right = new Map(after.map(chapter => [chapter.id, chapter]))
  const used = new Set([...pairs.values()].map(match => match.id))
  // Rank among pairs only. Inserting a prologue must not flag every following
  // chapter as moved. A changed rank proves order differs, not who moved it.
  const rank = new Map(after.filter(chapter => used.has(chapter.id)).map((chapter, index) => [chapter.id, index]))
  const rows: HandoffRow[] = []
  let position = 0
  function row(left?: HandoffChapter, right?: HandoffChapter, manual = false) {
    const moved = Boolean(left && right && position !== rank.get(right.id))
    if (left && right) position++
    rows.push({
      before: left, after: right, manual, moved,
      duplicate: Boolean((left && leftDuplicates.has(name(left))) || (right && rightDuplicates.has(name(right)))),
      changed: Boolean(left && right && left.key !== right.key),
      renamed: Boolean(left && right && left.title !== right.title),
      annotationIssue: Boolean(left?.damaged || left?.stale || right?.damaged || right?.stale),
    })
  }
  for (const chapter of before) {
    const match = pairs.get(chapter.id)
    row(chapter, match && right.get(match.id), match?.manual)
  }
  for (const chapter of after) if (!used.has(chapter.id)) row(undefined, chapter)
  return rows
}

export interface ChangedRange { before: [number, number]; after: [number, number] }

/** Anchor on complete lines that occur just once on both sides and remain
 * in order. Return half-open ranges between anchors, trimming equal ends.
 * A range may include repeated unchanged lines. It is not a minimal edit
 * script and never becomes an instruction to edit the manuscript. */
export function lineChanges(before: string[], after: string[]): ChangedRange[] {
  function unique(lines: string[]) {
    const positions = new Map<string, number>()
    lines.forEach((line, i) => positions.set(line, positions.has(line) ? -1 : i))
    return positions
  }
  const left = unique(before), right = unique(after)
  const tails: number[] = []
  const links = new Int32Array(before.length)
  // Longest increasing subsequence of matching right-hand line indices.
  const targets = new Int32Array(before.length)
  for (const [line, a] of left) {
    const b = right.get(line)
    if (a < 0 || b === undefined || b < 0) continue
    let low = 0, high = tails.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (targets[tails[middle]] < b) low = middle + 1
      else high = middle
    }
    links[a] = low ? tails[low - 1] : -1
    targets[a] = b
    tails[low] = a
  }
  const anchors = [before.length]
  for (let i = tails.at(-1) ?? -1; i >= 0; i = links[i]) anchors.push(i)
  const ranges: ChangedRange[] = []
  let a = 0, b = 0
  for (const x of anchors.reverse()) {
    const y = x === before.length ? after.length : targets[x]
    let endA = x, endB = y
    while (a < endA && b < endB && before[a] === after[b]) { a++; b++ }
    while (a < endA && b < endB && before[endA - 1] === after[endB - 1]) { endA--; endB-- }
    if (a !== endA || b !== endB) ranges.push({ before: [a, endA], after: [b, endB] })
    a = x + 1
    b = y + 1
  }
  return ranges
}
