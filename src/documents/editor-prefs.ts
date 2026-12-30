// How the editor was left on this device: which panels were open, the find options, and where
// each chapter was being read or written. Kept in localStorage like the appearance settings, and
// shared by every work, so a new work opens the way the last one was left.

import type { Edition, EditionKey } from './model'

export type FindScope = 'chapter' | 'book'

export interface EditorPreferences {
  /** null until chosen: then the chapter list opens where there is room for it. */
  navOpen: boolean | null
  /** null until chosen: then the side panel opens where there is room for it. */
  sideOpen: boolean | null
  sideTab: string
  /** Which half of the 灵感与待办 tab shows. */
  ideasPart: 'ideas' | 'tasks'
  /** Whether that tab's tasks are this work's or every task. */
  taskScope: 'work' | 'all'
  sideWidth: number
  formatCollapsed: boolean
  find: { scope: FindScope; matchCase: boolean; wholeWord: boolean; replaceOpen: boolean }
}

export interface ChapterPlace {
  /** Document position at the top of the visible text, and how far above the pane's top it starts. */
  top: number
  offset: number
  scroll: number
  /** The text pane's scroll height then; when it differs the top position is used instead. */
  height?: number
  from: number
  to: number
  /** Only restore a range when it still belongs to the same manuscript text. */
  selectionHash?: string
  at: number
}

const preferencesKey = 'new-world:editor-ui'
const placesKey = 'new-world:editor-places'
const legacyIdeasKey = 'new-world:ideas-open'
const maxPlaces = 400

export const defaultSideWidth = 320

function readJson(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null }
}
function writeJson(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Only a convenience; the page keeps working. */ }
}

function legacySideOpen() {
  try {
    const stored = localStorage.getItem(legacyIdeasKey)
    if (stored) return stored === '1'
  } catch { /* Falls back to the default. */ }
  return null
}

export function readEditorPreferences(): EditorPreferences {
  const raw = readJson(preferencesKey)
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const find = record.find && typeof record.find === 'object' ? record.find as Record<string, unknown> : {}
  const width = typeof record.sideWidth === 'number' && Number.isFinite(record.sideWidth) ? record.sideWidth : defaultSideWidth
  return {
    navOpen: typeof record.navOpen === 'boolean' ? record.navOpen : null,
    sideOpen: typeof record.sideOpen === 'boolean' ? record.sideOpen : legacySideOpen(),
    sideTab: typeof record.sideTab === 'string' ? record.sideTab : 'ideas',
    ideasPart: record.ideasPart === 'tasks' ? 'tasks' : 'ideas',
    taskScope: record.taskScope === 'all' ? 'all' : 'work',
    sideWidth: Math.round(Math.max(240, Math.min(640, width))),
    formatCollapsed: record.formatCollapsed === true,
    find: {
      scope: find.scope === 'book' ? 'book' : 'chapter',
      matchCase: find.matchCase === true,
      wholeWord: find.wholeWord === true,
      replaceOpen: find.replaceOpen !== false,
    },
  }
}

export function updateEditorPreferences(change: Partial<Omit<EditorPreferences, 'find'>> & { find?: Partial<EditorPreferences['find']> }) {
  const current = readEditorPreferences()
  const next = { ...current, ...change, find: { ...current.find, ...change.find } }
  writeJson(preferencesKey, next)
  return next
}

interface PlaceBook {
  chapters: Record<string, ChapterPlace>
  last: Record<string, string>
  writing: Record<string, { editionId: string; chapterId: string }>
}

function readPlaces(): PlaceBook {
  const raw = readJson(placesKey)
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  function entries<K extends keyof PlaceBook>(key: K): PlaceBook[K] {
    const value = record[key]
    return value && typeof value === 'object' && !Array.isArray(value) ? value as PlaceBook[K] : {}
  }
  return { chapters: entries('chapters'), last: entries('last'), writing: entries('writing') }
}

const bookKey = (edition: EditionKey) => `${edition.library}/${edition.bookId}`
const editionKey = (edition: EditionKey) => `${bookKey(edition)}/${edition.id}`

/** Reading alongside a manuscript or opening the source file must not take over the writing link. */
export function rememberWriting(edition: EditionKey, chapterId: string) {
  const places = readPlaces()
  const key = bookKey(edition)
  const previous = places.writing[key]
  if (previous?.editionId === edition.id && previous.chapterId === chapterId) return
  places.writing[key] = { editionId: edition.id, chapterId }
  places.last[editionKey(edition)] = chapterId
  writeJson(placesKey, places)
}

/** Read preferences once for a list of works. Only return targets found in the current catalogue. */
export function writingResolver() {
  const places = readPlaces()
  return (editions: Edition[]) => {
    if (!editions.length) return
    const saved = places.writing[bookKey(editions[0])]
    const edition = editions.length === 1 ? editions[0] : editions.find((item) => item.id === saved?.editionId)
    if (!edition?.chapters.length) return
    const id = edition.id === saved?.editionId ? saved.chapterId : places.last[editionKey(edition)]
    const chapter = edition.chapters.find((item) => item.id === id) ?? edition.chapters[0]
    return { edition, chapter }
  }
}

function valid(place: unknown): place is ChapterPlace {
  if (!place || typeof place !== 'object') return false
  const value = place as Record<string, unknown>
  return ['top', 'offset', 'scroll', 'from', 'to'].every((key) => typeof value[key] === 'number' && Number.isFinite(value[key]))
}

export function readChapterPlace(edition: EditionKey, chapterId: string): ChapterPlace | undefined {
  const place = readPlaces().chapters[`${editionKey(edition)}/${chapterId}`]
  return valid(place) ? place : undefined
}

/** `opened` is false for a chapter only read beside another: the version still reopens where it was written. */
export function saveChapterPlace(edition: EditionKey, chapterId: string, place: Omit<ChapterPlace, 'at'>, opened = true) {
  const book = readPlaces()
  const key = `${editionKey(edition)}/${chapterId}`
  const previous = book.chapters[key]
  // Reading mode and reference panes share scrolling, not the writer's selection.
  // Do not let their default cursor replace the passage used by Continue writing.
  const { from, to, selectionHash } = opened ? place : valid(previous) ? previous : { from: 1, to: 1 }
  book.chapters[key] = { ...place, from, to, selectionHash, at: Date.now() }
  if (opened) book.last[editionKey(edition)] = chapterId
  const entries = Object.entries(book.chapters)
  if (entries.length > maxPlaces) {
    entries.sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0))
    book.chapters = Object.fromEntries(entries.slice(0, maxPlaces))
  }
  writeJson(placesKey, book)
}

export function lastChapter(edition: EditionKey) {
  const places = readPlaces()
  const saved = places.writing[bookKey(edition)]
  return saved?.editionId === edition.id ? saved.chapterId : places.last[editionKey(edition)]
}
