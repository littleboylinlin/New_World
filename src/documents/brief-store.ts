import { t } from '../i18n'
import { openDatabase, resultOf } from '../library'
import { storyCards, type StoryBoard } from '../story-settings/model'
import { chapterBrief, type BriefInput, type ChapterTask } from './chapter-brief'
import { sameChapterText, sameContent } from './store'
import { chapterText, type ChapterRecord, type Edition } from './model'

const editionKey = (edition: Edition) => [edition.library, edition.bookId, edition.id]
const changed = () => new Error(t('brief.changed'))

function sameOrder(expected: Edition, stored?: Edition) {
  return stored && stored.id === expected.id && stored.bookId === expected.bookId && stored.library === expected.library
    && stored.name === expected.name && stored.createdAt === expected.createdAt && stored.revision === expected.revision && stored.chapters.length === expected.chapters.length
    && stored.chapters.every(({ id, title }, i) => expected.chapters[i].id === id && expected.chapters[i].title === title)
}

type SavedChapter = () => ChapterRecord
export type BriefLinks = Pick<BriefInput, 'cards' | 'clues'> & { boardRevision?: string }
export type BriefEvidence = { links?: BriefLinks; task?: ChapterTask; previous?: ChapterRecord }

async function readLinks(tx: IDBTransaction, edition: Edition) {
  const work = [edition.library, edition.bookId]
  const [board, clues] = await Promise.all([
    resultOf<StoryBoard | undefined>(tx.objectStore('storyBoards').get(work)),
    resultOf<BriefInput['clues']>(tx.objectStore('foreshadowing').index('byBook').getAll(work)),
  ])
  return { boardRevision: board?.revision, cards: board ? storyCards(board.scene) : [], clues }
}

// A local autosave may have committed while the read waited for its transaction.
// Compare the stored text with saved records, never with the writer's unsaved text.
function matchesBase(stored: ChapterRecord | undefined, before: ChapterRecord, saved: SavedChapter) {
  if (sameChapterText(before, stored)) return true
  const latest = saved()
  return latest !== before && latest.id === before.id && sameChapterText(latest, stored)
}

/** Check the source and the already-read destination together, after any save or
 * long-chapter layout wait. A card link needs no destination text, only its key. */
export async function checkBriefSource(edition: Edition, saved: SavedChapter, target: ChapterRecord | string, { links, task, previous }: BriefEvidence = {}) {
  // The old ending can be stale even if both the outline and revision match.
  if (previous && (typeof target === 'string' || !sameChapterText(previous, target))) throw changed()
  const before = saved()
  const id = typeof target === 'string' ? target : target.id
  const db = await openDatabase()
  const stores = ['editions', 'chapters']
  if (links) stores.push('storyBoards', 'foreshadowing')
  if (task) stores.push('tasks')
  const tx = db.transaction(stores)
  const key = editionKey(edition)
  const chapters = tx.objectStore('chapters')
  const [stored, base, destination, latest, linkedTask] = await Promise.all([
    resultOf<Edition | undefined>(tx.objectStore('editions').get(key)),
    resultOf<ChapterRecord | undefined>(chapters.get([...key, before.id])),
    id === before.id ? true : typeof target === 'string'
      ? resultOf(chapters.getKey([...key, id])).then(Boolean)
      : resultOf<ChapterRecord | undefined>(chapters.get([...key, id])).then(record => sameChapterText(target, record)),
    links ? readLinks(tx, edition) : undefined,
    task ? resultOf<BriefInput['tasks'][number] | undefined>(tx.objectStore('tasks').get(task.id)) : undefined,
  ])
  if (!destination || !sameOrder(edition, stored) || !edition.chapters.some(row => row.id === id)
    || !matchesBase(base, before, saved)) throw changed()
  if (task) {
    // Only the still-active task and its confirmed link can authorize a jump.
    const current = linkedTask && chapterBrief(edition, before.id, { cards: [], clues: [], tasks: [linkedTask] })?.task
    if (!current || current.chapter.id !== id || current.title !== task.title
      || JSON.stringify(current.position) !== JSON.stringify(task.position)) throw new Error(t('tasks.conflict'))
  }
  if (links && latest) {
    if (links.boardRevision !== latest.boardRevision || !sameContent(links.cards, latest.cards)) throw new Error(t('story.conflict'))
    // getAll on the same byBook key always walks the primary keys in order.
    if (!sameContent(links.clues, latest.clues)) {
      throw new Error(t('foreshadowing.changedElsewhere'))
    }
  }
}

/** All associations come from one read-only snapshot. Check the saved chapter
 * and load the previous one only. The live editor supplies the current passage. */
export async function readBrief(edition: Edition, saved: SavedChapter) {
  const before = saved()
  const chapterId = before.id
  const index = edition.chapters.findIndex(chapter => chapter.id === chapterId)
  if (index < 0) throw changed()
  const previousId = edition.chapters[index - 1]?.id
  const key = editionKey(edition)
  const db = await openDatabase()
  const tx = db.transaction(['editions', 'chapters', 'tasks', 'storyBoards', 'foreshadowing'])
  const [stored, base, previous, links, tasks] = await Promise.all([
    resultOf<Edition | undefined>(tx.objectStore('editions').get(key)),
    resultOf<ChapterRecord | undefined>(tx.objectStore('chapters').get([...key, chapterId])),
    previousId ? resultOf<ChapterRecord | undefined>(tx.objectStore('chapters').get([...key, previousId])) : undefined,
    readLinks(tx, edition),
    resultOf<BriefInput['tasks']>(tx.objectStore('tasks').getAll()),
  ])
  if (!sameOrder(edition, stored) || !matchesBase(base, before, saved)) throw changed()
  const brief = chapterBrief(edition, chapterId, { ...links, tasks })
  if (!brief) throw changed()
  if (previousId && !previous) brief.missing = true
  const tail = previous && chapterText(previous.content, '\n', t('docxExport.image46')).trim().slice(-120).replace(/^[\uDC00-\uDFFF]/u, '')
  return { brief, tail, previous, ...links }
}
