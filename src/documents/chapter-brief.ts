import type { ChapterInfo, Edition } from './model'
import type { StoryCard, StoryChapter } from '../story-settings/model'
import type { Foreshadowing, ForeshadowingLocation } from '../foreshadowing/model'
import type { Task, TaskWorkLink } from '../tasks/model'

export type BriefInput = {
  cards: StoryCard[]
  clues: Foreshadowing[]
  tasks: Task[]
}

export type OrderedChapter = ChapterInfo & { index: number }
export type ChapterState = { id: string; name: string; text: string; chapter: OrderedChapter }
export type ChapterClue = {
  id: string
  setup?: OrderedChapter
  payoff?: OrderedChapter
  open: boolean
}
export type ChapterTask = { id: string; title: string; chapter: OrderedChapter; position?: TaskWorkLink['position'] }

/** A cutoff is a prefix of *this* edition. Never follow copiedFrom or fall back to a
 * chapter's name, index, the record's modification time or a whole-work status. */
export function chapterScope(edition: Edition, currentId: string) {
  const order = new Map<string, OrderedChapter>()
  const chapters = edition.chapters.map(({ id, title }, index) => ({ id, title, index }))
  for (const chapter of chapters) order.set(chapter.id, chapter)
  const current = order.get(currentId)
  if (!current || order.size !== chapters.length) return
  const visible = chapters.slice(0, current.index + 1)
  let missing = false
  function at(ref: StoryChapter | undefined) {
    if (!ref || ref.editionId !== edition.id) return
    const chapter = order.get(ref.chapterId)
    if (!chapter) missing = true
    if (chapter && chapter.index < visible.length) return chapter
  }
  function owns(ref: { library: string; bookId: string }) {
    return edition.library === ref.library && edition.bookId === ref.bookId
  }
  return { at, owns, visible, current, missing: () => missing }
}

/** Project only chapter-scoped evidence. A whole-work card with no visible state
 * may describe a character who has yet to appear. Clue names and free text are
 * intentionally excluded, along with the global "resolved" flag. */
export function chapterBrief(edition: Edition, currentId: string, input: BriefInput) {
  const scope = chapterScope(edition, currentId)
  if (!scope) return
  const { at, owns, current, visible } = scope
  const states: ChapterState[] = []
  for (const card of input.cards) {
    if (!card.wholeBook && !card.chapters.some(ref => at(ref) === current)) continue
    let latest: ChapterState | undefined
    for (const state of card.states) {
      const chapter = at(state)
      if (chapter && (!latest || chapter.index > latest.chapter.index)) {
        latest = { id: card.id, name: card.name, chapter, text: state.text }
      }
    }
    if (latest?.text.trim()) states.push(latest)
  }
  states.sort((a, b) => b.chapter.index - a.chapter.index || a.name.localeCompare(b.name))

  function lastLocation(locations: ForeshadowingLocation[]) {
    let latest: OrderedChapter | undefined
    for (const { chapter } of locations) {
      const found = at(chapter)
      if (found && (!latest || found.index > latest.index)) latest = found
    }
    return latest
  }
  const clues: ChapterClue[] = []
  for (const row of input.clues) {
    if (!owns(row)) continue
    const setup = lastLocation(row.setups)
    const payoff = lastLocation(row.payoffs)
    if (!setup && !payoff) continue
    const open = !!setup && (!payoff || payoff.index < setup.index)
    clues.push({ id: row.id, setup, payoff, open })
  }
  const end = ({ setup, payoff }: ChapterClue) => Math.max(setup?.index ?? -1, payoff?.index ?? -1)
  clues.sort((a, b) => Number(b.open) - Number(a.open) || end(b) - end(a) || a.id.localeCompare(b.id))

  let task: ChapterTask | undefined
  let lastUpdate = -Infinity
  for (const item of input.tasks) {
    const { link } = item
    if (item.completedAt != null || item.deletedAt != null || !link || link.unconfirmed || !owns(link)
      || !link.chapterId || !link.editionId) continue
    const chapter = at({ chapterId: link.chapterId, editionId: link.editionId })
    if (!chapter || item.updatedAt <= lastUpdate) continue
    task = { id: item.id, title: item.title, chapter, position: link.position }
    lastUpdate = item.updatedAt
  }
  return { current, previous: visible[current.index - 1], states: states.slice(0, 3), clues, task, missing: scope.missing() }
}
export type ChapterBrief = NonNullable<ReturnType<typeof chapterBrief>>

export interface EvidenceCell {
  chapter: OrderedChapter
  state?: string
  link?: true
  setup?: true
  payoff?: true
}
export type EvidenceRow = {
  cells: Map<number, EvidenceCell>
  id: string
  first: number
  last: number
} & ({ kind: 'card'; name: string } | { kind: 'clue'; open: boolean; ordinal: number })

export type MapFilter = 'all' | 'cards' | 'clues' | 'open'

/** Sparse matrix of actual links and state changes only. "Whole book" is not
 * evidence that a character or object appears in every single chapter. */
export function chapterMap(edition: Edition, currentId: string, data: Pick<BriefInput, 'cards' | 'clues'>) {
  const scope = chapterScope(edition, currentId)
  if (!scope) return
  const { owns, visible, at } = scope
  const rows: EvidenceRow[] = []
  function sparse(id: string) {
    const row = { cells: new Map<number, EvidenceCell>(), id, first: Infinity, last: -1 }
    function record(ref: StoryChapter | undefined, evidence: Partial<Omit<EvidenceCell, 'chapter'>>) {
      const chapter = at(ref)
      if (!chapter) return -1
      const { index } = chapter
      row.first = Math.min(row.first, index)
      row.last = Math.max(row.last, index)
      row.cells.set(index, { chapter, ...row.cells.get(index), ...evidence })
      return index
    }
    return { row, record }
  }
  for (const card of data.cards) {
    const { row, record } = sparse(card.id)
    if (!card.wholeBook) {
      for (const ref of card.chapters) record(ref, { link: true })
      // Links and state history are edited independently. Old states must not
      // reveal a card now linked only to another edition or a later chapter.
      if (!row.cells.size) continue
    }
    for (const ref of card.states) record(ref, { state: ref.text })
    if (row.cells.size) rows.push({ ...row, kind: 'card', name: card.name })
  }
  for (const clue of data.clues) {
    if (!owns(clue)) continue
    const { row, record } = sparse(clue.id)
    let setup = -1, payoff = -1
    for (const ref of clue.setups) setup = Math.max(setup, record(ref.chapter, { setup: true }))
    for (const ref of clue.payoffs) payoff = Math.max(payoff, record(ref.chapter, { payoff: true }))
    if (row.cells.size) rows.push({ ...row, kind: 'clue', open: setup > payoff, ordinal: 0 })
  }
  rows.sort((a, b) => a.kind !== b.kind ? a.kind === 'card' ? -1 : 1
    : a.first - b.first || a.id.localeCompare(b.id))
  let ordinal = 0
  for (const row of rows) if (row.kind === 'clue') row.ordinal = ++ordinal
  return { rows, chapters: visible, missing: scope.missing() }
}

export function visibleRows(rows: EvidenceRow[], filter: MapFilter, search: string, titles?: Map<string, string>) {
  const query = search.trim().normalize('NFKC').toLowerCase()
  return rows.filter(row => {
    if (filter === 'open' && (row.kind !== 'clue' || !row.open)) return false
    if (filter === 'cards' && row.kind !== 'card' || filter === 'clues' && row.kind !== 'clue') return false
    const name = row.kind === 'card' ? row.name : titles?.get(row.id) ?? ''
    return !query || name.normalize('NFKC').toLowerCase().includes(query)
  })
}
