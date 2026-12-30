import { t } from '../i18n'
import { bookPath, button, element } from '../ui'
import { listBooks, readBook, storageError } from '../library'
import { listEditions, readChapter } from '../documents/store'
import type { Edition } from '../documents/model'
import { showNotice } from '../undo'
import { choices } from './forms'
import type { TaskWorkLink, Task } from './model'

const key = (name: string) => t('tasks.' + name)
export const workTaskPath = (library: string, id: string) => `#/notes/tasks/work/${library}/${id}`
type TaskEditor = { edition: Edition; show: (link: TaskWorkLink) => Promise<void> }
let active: TaskEditor | undefined
let pending: { target: string; position: TaskWorkLink['position'] } | undefined
let request = 0

/** A same-edition link must go through the mounted editor's save and selection guards. */
export function bindTaskEditor(edition: Edition, signal: AbortSignal, show: TaskEditor['show']) {
  if (signal.aborted) return
  const editor = { edition, show }
  active = editor
  signal.addEventListener('abort', () => { if (active === editor) active = undefined }, { once: true })
}

/** Consume on the first navigation, even if its leave guard later refuses it.
 * Only the chapter ID is in the route. Never put a task's quoted text in history. */
export function takeTaskPosition(target: string) {
  request++
  const jump = pending
  pending = undefined
  return jump?.target === target ? jump.position : undefined
}

export async function openTaskLink(value: TaskWorkLink) {
  const turn = ++request
  const from = location.hash
  const { library, bookId, editionId, chapterId } = value
  try {
    if (value.unconfirmed) throw new Error(key('unconfirmedLink'))
    const stored = await readBook(library, bookId)
    if (!stored || stored.book.workId) throw new Error(key('missingWork'))
    if (editionId) {
      const edition = (await listEditions(library, bookId)).find(e => e.id === editionId)
      if (!edition || (chapterId && !edition.chapters.some(chapter => chapter.id === chapterId))) {
        throw new Error(key('missingTarget'))
      }
      if (chapterId) await readChapter(edition, chapterId)
    }
    if (turn !== request || from !== location.hash) return
    if (chapterId && active && active.edition.library === library && active.edition.bookId === bookId && active.edition.id === editionId) {
      return await active.show(value)
    }
    const path = bookPath(library, bookId, editionId)
    const target = editionId && chapterId ? path + '/chapter/' + chapterId : path
    if (target === from) return
    pending = value.position && chapterId && editionId ? { target, position: structuredClone(value.position) } : undefined
    location.hash = target
  } catch (cause) {
    if (turn === request && from === location.hash) showNotice(storageError(cause))
  }
}
export function taskLinkButton(value: TaskWorkLink) {
  const open = button(t('tasks.openWork', [value.title]), 'button button-quiet button-small')
  open.onclick = () => void openTaskLink(value)
  return open
}
export async function taskLinkFields(initial: Task['link']) {
  const books = (await Promise.all([listBooks('original'), listBooks('reference')]))
    .flat()
    .filter((b) => !b.workId)
  const identity = (value: { library: string; id: string }) => value.library + ':' + value.id,
    initialId = initial ? initial.library + ':' + initial.bookId : ''
  const options: [string, string][] = [
    ['', key('personal')],
    ...books.map(
      (b) =>
        [identity(b), b.title + (b.archivedAt ? ' · ' + key('archived') : '')] as [string, string],
    ),
  ]
  if (initial && !books.some((b) => identity(b) === initialId))
    options.push([initialId, initial.title + ' · ' + key('missingWork')])
  const work = choices(key('linkedWork'), options, initialId),
    edition = choices(key('linkedEdition'), []),
    chapter = choices(key('linkedChapter'), []),
    hint = element('p', 'dialog-help')
  let editions: Edition[] = [],
    changed = false,
    loading = false,
    generation = 0,
    loadError: unknown
  const set = (select: HTMLSelectElement, rows: [string, string][], value = '') => {
    select.replaceChildren(
      ...rows.map(([id, text]) => {
        const option = element('option', '', text)
        option.value = id
        return option
      }),
    )
    select.value = value
  }
  function chapters(value = '') {
    set(
      chapter.input,
      [
        ['', key('none')],
        ...(editions
          .find((e) => e.id === edition.input.value)
          ?.chapters.map((c) => [c.id, c.title] as [string, string]) ?? []),
      ],
      value,
    )
  }
  async function versions(first = false) {
    const turn = ++generation
    loading = true
    loadError = undefined
    try {
      const book = books.find((b) => identity(b) === work.input.value)
      editions = book ? await listEditions(book.library, book.id) : []
      if (turn !== generation) return
      set(
        edition.input,
        [['', key('none')], ...editions.map((e) => [e.id, e.name] as [string, string])],
        first ? (initial?.editionId ?? '') : '',
      )
      if (first && initial?.editionId && !editions.some((e) => e.id === initial.editionId))
        set(
          edition.input,
          [
            ['', key('none')],
            [initial.editionId, key('missingTarget')],
          ],
          initial.editionId,
        )
      chapters(first ? (initial?.chapterId ?? '') : '')
      if (first && initial?.chapterId && !chapter.input.value)
        set(
          chapter.input,
          [
            ['', key('none')],
            [initial.chapterId, key('missingTarget')],
          ],
          initial.chapterId,
        )
    } catch (error) {
      if (turn === generation) loadError = error
      throw error
    } finally {
      if (turn === generation) loading = false
    }
  }
  work.input.onchange = () => {
    changed = true
    void versions().catch((e) => {
      hint.textContent = storageError(e)
    })
  }
  edition.input.onchange = () => {
    changed = true
    chapters()
  }
  chapter.input.onchange = () => {
    changed = true
  }
  const confirm = button(key('confirmLink'), 'button button-quiet button-small')
  confirm.hidden = !initial?.unconfirmed
  confirm.onclick = () => {
    if (books.some((b) => identity(b) === work.input.value)) {
      changed = true
      confirm.hidden = true
      hint.textContent = key('linkConfirmed')
    }
  }
  await versions(true)
  return {
    fields: [
      work.wrapper,
      edition.wrapper,
      chapter.wrapper,
      confirm,
      hint,
      ...(initial ? [taskLinkButton(initial)] : []),
    ],
    read(): TaskWorkLink | undefined {
      if (loading) throw new Error(key('loadingLink'))
      if (loadError) throw loadError
      if (!work.input.value) return undefined
      if (!changed && initial) return structuredClone(initial)
      const book = books.find((b) => identity(b) === work.input.value)
      if (!book) throw new Error(key('missingWork'))
      return {
        library: book.library,
        bookId: book.id,
        title: book.title,
        ...(edition.input.value ? { editionId: edition.input.value } : {}),
        ...(chapter.input.value ? { chapterId: chapter.input.value } : {}),
        ...(initial?.position &&
        initial.bookId === book.id &&
        initial.editionId === edition.input.value &&
        initial.chapterId === chapter.input.value
          ? { position: initial.position }
          : {}),
      }
    },
  }
}
