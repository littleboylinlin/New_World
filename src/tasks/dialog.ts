import { locale, t } from '../i18n'
import { button, element, downloadFile, link } from '../ui'
import { storageError, type Book } from '../library'
import { showNotice } from '../undo'
import { field, taskForm } from './forms'
import { taskLinkFields, workTaskPath } from './links'
import type { Task, TaskAttachment, TaskData, TaskWorkLink } from './model'
import { taskScheduleControls } from './schedule-fields'
import { addTask, editTask } from './store'

const labelKey = (name: string) => t('tasks.' + name)

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Read-only display for legacy data (description, comments, attachments) so old user data is never hidden. */
export function buildLegacyExtras(task: Partial<Task>, attachments: TaskAttachment[]): HTMLElement | null {
  const description = (task.description ?? '').trim()
  const comments = (task.comments ?? []).filter((c) => c.deletedAt === null)
  if (!description && !comments.length && !attachments.length) return null

  const box = element('div', 'task-legacy-box')
  if (description) {
    const sec = element('div', 'task-legacy-section')
    sec.append(
      element('span', 'task-legacy-title', labelKey('legacyDescription')),
      element('p', 'task-legacy-text', description),
    )
    box.append(sec)
  }
  if (comments.length) {
    const sec = element('div', 'task-legacy-section')
    sec.append(element('span', 'task-legacy-title', labelKey('legacyComments')))
    const list = element('ul', 'task-legacy-list')
    for (const comment of comments) {
      const li = element('li', 'task-legacy-comment')
      li.append(
        element('p', 'task-legacy-text', comment.text),
        element('span', 'task-legacy-meta', new Date(comment.createdAt).toLocaleString(locale)),
      )
      list.append(li)
    }
    sec.append(list)
    box.append(sec)
  }
  if (attachments.length) {
    const sec = element('div', 'task-legacy-section')
    sec.append(element('span', 'task-legacy-title', labelKey('legacyAttachments')))
    const list = element('ul', 'task-legacy-list')
    for (const att of attachments) {
      const li = element('li', 'task-legacy-attachment')
      const info = element('span', 'task-legacy-att-name', `${att.name} · ${formatBytes(att.bytes)}`)
      const dl = button(labelKey('downloadAttachment'), 'button button-quiet button-small', 'download')
      dl.addEventListener('click', () => downloadFile(att.content, att.name))
      li.append(info, dl)
      list.append(li)
    }
    sec.append(list)
    box.append(sec)
  }
  return box
}

/** Streamlined dialog used by Home, Ideas-to-Task, Editor chapter-task creation, and Reader work controls. */
export function newTaskDialog(patch: Partial<Task>, onCreated?: (task: Task) => void) {
  return taskDialog({ patch, onCreated })
}

export function editTaskDialog(data: TaskData, task: Task) {
  return taskDialog({ task, attachments: data.taskAttachments.filter(a => a.taskId === task.id) })
}

type DialogSource = { task: Task; attachments: TaskAttachment[] }
  | { patch: Partial<Task>; onCreated?: (task: Task) => void }

async function taskDialog(source: DialogSource) {
  const task = 'task' in source ? source.task : undefined
  const patch = 'patch' in source ? source.patch : {}
  const initial: Partial<Task> = task ?? {
    title: '',
    description: '',
    notes: '',
    priority: 4,
    labelIds: [],
    projectId: null,
    sectionId: null,
    parentId: null,
    planDate: null,
    ...patch,
  }
  const title = field(labelKey('title'), 'text', initial.title ?? '')
  title.input.required = true
  title.input.maxLength = 500

  const notes = field(labelKey('notes'), 'textarea', initial.notes ?? '')
  notes.input.maxLength = 20000
  notes.input.placeholder = labelKey('notesPlaceholder')

  const schedule = taskScheduleControls(initial)
  const association = await taskLinkFields(initial.link)
  const attachments = 'attachments' in source ? source.attachments : []
  const legacyExtras = buildLegacyExtras(initial, attachments)

  const fields: HTMLElement[] = [
    title.wrapper,
    notes.wrapper,
    schedule.element,
    ...association.fields,
    ...(legacyExtras ? [legacyExtras] : []),
  ]

  taskForm(
    {
      title: labelKey(task ? 'edit' : 'add'),
      action: labelKey('save'),
      fields,
    },
    async () => {
      const { planDate, repeat } = schedule.read()
      const linkValue = association.read()
      const corePatch: Partial<Task> = {
        title: title.input.value.trim(),
        notes: notes.input.value,
        planDate,
        repeat,
        link: linkValue,
      }
      if (task) {
        // Only patch streamlined fields so all legacy/hidden fields stay 100% preserved.
        await editTask(task.id, task.revision, corePatch)
      } else {
        const created = await addTask(corePatch.title!, {
          ...patch,
          ...corePatch,
        })
        if ('onCreated' in source) source.onCreated?.(created)
      }
    },
  )
}

export function createLinkedTask(value: TaskWorkLink, onCreated?: (task: Task) => void) {
  return newTaskDialog({ link: value }, onCreated)
}

export function workTaskControls(book: Book) {
  const controls = element('div', 'task-actions'),
    add = button(labelKey('addLinked'), 'button button-quiet button-small')
  add.onclick = () =>
    void createLinkedTask({
      library: book.library,
      bookId: book.workId ?? book.id,
      title: book.title,
    }).catch((e) => showNotice(storageError(e)))
  controls.append(
    add,
    link(
      workTaskPath(book.library, book.workId ?? book.id),
      labelKey('workTasks'),
      'button button-quiet button-small',
    ),
  )
  return controls
}
