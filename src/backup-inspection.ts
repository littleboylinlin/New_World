import { fileIdentity } from './file-check'
import { inspectBackup } from './backup'
import { locale, t } from './i18n'
import { storageError } from './library'
import { projectMessage } from './projects/view'
import { button, downloadFile, element } from './ui'
import { recordLibraryInspection } from './web-storage'

type Inspection = Awaited<ReturnType<typeof inspectBackup>>
const mib = (bytes: number) => bytes > 0 && bytes < 0.01 * 1024 ** 2 ? '<0.01 MiB'
  : (bytes / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 2 }) + ' MiB'
const date = (value: number) => new Date(value).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })

export type SaveMigration = (encrypted: boolean, create: NonNullable<Inspection['migrate']>) => Promise<string | undefined>

export async function checkFile(file: File, password: string | undefined, saveCopy: SaveMigration) {
  const project = /\.newworld$/i.test(file.name)
  let result: Inspection
  if (project) {
    try {
      const { readProject } = await import('./projects/archive')
      const { data, manifest } = await readProject(file)
      const title = data.books.find(book => book.id === manifest.root.id)!.title
      const assets = manifest.resources.filter(item => item.kind !== 'json')
      result = {
        version: manifest.schemaVersion, app: manifest.appVersion, createdAt: manifest.createdAt,
        works: 1, chapters: data.chapters.length, trash: data.trash.length, editions: data.editions.length,
        files: data.files.length, titles: [title], tasks: data.tasks.length, encrypted: false,
        sections: data.editions.map(e => ({ book: title, name: e.name, count: e.chapters.length, last: e.chapters.at(-1)?.title })),
        resources: assets.length, resourceBytes: assets.reduce((size, asset) => size + asset.bytes, 0),
        parts: 0, needsMigration: false, manifestBytes: 0, migrate: undefined, tryRestore: undefined,
      }
    } catch (error) { throw new Error(projectMessage(error)) }
  } else {
    result = await inspectBackup(file, password)
  }
  const identity = await fileIdentity(file)
  if (!project && !result.needsMigration && !window.newWorldDesktop) recordLibraryInspection()
  return () => showInspection(file, result, project, saveCopy, identity)
}

/** The inspection dialog has no action that can touch the current library. */
function showInspection(file: File, info: Inspection, project: boolean, saveCopy: SaveMigration, identity: string) {
  const dialog = element('dialog', 'manage-dialog backup-report')
  const title = element('h2', '', t('check.title'))
  title.id = 'backup-report-' + crypto.randomUUID()
  dialog.setAttribute('aria-labelledby', title.id)
  const body = element('div', 'backup-report-body')
  body.tabIndex = 0
  body.setAttribute('role', 'region')
  body.setAttribute('aria-labelledby', title.id)
  const filename = element('p', 'dialog-help', file.name)
  const outcome = element('p', 'backup-check-result', t(project ? 'check.projectOK' : info.needsMigration ? 'check.requiresCopy' : 'check.readable'))
  const details = element('dl', 'backup-check-facts')
  // The legacy "app" field is free text. Never copy arbitrary notes or a
  // byline from it into a handover that explicitly promises to omit names.
  const version = /^v?\d{1,8}(?:\.\d{1,8}){1,2}(?:-(?:alpha|beta|rc|dev)(?:[.-]?\d{1,8})?)?$/i.test(info.app) ? ' ' + info.app : ''
  const code = 'NW1-' + identity
  const fields = [
    [t('check.type'), t(project ? 'check.project' : 'check.full') + ' · v' + info.version + ' · ' + t(info.encrypted ? 'check.encrypted' : 'backup.plain')],
    [t('check.produced'), date(info.createdAt) + ' · New World' + version],
    [t('check.coverage'), t('check.counts', [info.works, info.editions, info.chapters])],
    [t('check.resources'), t('check.files', [info.files, info.resources, mib(info.resourceBytes)])],
    [t('check.also'), t('check.extras', [info.trash, info.tasks ?? t('check.absent')])],
    [t('check.size'), project ? mib(file.size) : t('check.sizes', [mib(file.size),
      mib(info.manifestBytes) + t('check.exactBytes', [info.manifestBytes.toLocaleString(locale)]), info.parts || 1])],
    [t('check.time'), date(Date.now())],
    [t('check.code'), code],
  ]
  for (const [label, text] of fields) details.append(element('dt', '', label), element('dd', text === code ? 'check-code' : '', text))
  const works = element('details', 'backup-check-works')
  works.append(element('summary', '', t('check.list')))
  const list = element('ul')
  for (const title of info.titles) list.append(element('li', '', title))
  for (const edition of info.sections) {
    const label = t('check.edition', [edition.book, edition.name, edition.count, edition.last || '—'])
    list.append(element('li', '', label))
  }
  works.append(list)
  works.hidden = !info.titles.length
  const advice = element('p', 'dialog-help', t(project ? 'check.projectAdvice' : info.migrate ? 'check.migrationAdvice' : 'check.trialAdvice'))
  const verification = element('p', 'backup-check-verdict', t('check.noTrial'))
  verification.setAttribute('role', 'status')
  const error = element('p', 'field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const close = button(t('common.close'), 'button button-quiet')
  const handoff = button(t('check.handoff'), 'button button-quiet', 'download')
  const trial = button(t('check.trial'), 'button button-primary', 'check')
  const migrate = button(t('check.migrate'), 'button button-primary', 'download')
  const controls = element('div', 'dialog-controls')
  controls.append(close, handoff)
  if (info.tryRestore) controls.append(trial)
  if (info.migrate) controls.append(migrate)
  const note = element('p', 'dialog-help', t('check.private'))
  body.append(title, filename, outcome, details, works, advice, verification, error, note)
  dialog.append(body, controls)
  document.body.append(dialog)
  let busy = false
  const run = async (work: () => Promise<void>) => {
    if (busy) return
    error.hidden = true
    busy = true
    for (const button of [close, trial, migrate, handoff]) button.disabled = true
    try { await work() } catch (cause) {
      error.textContent = storageError(cause)
      error.hidden = false
    } finally {
      busy = false
      const feedback = error.hidden ? verification : error
      feedback.scrollIntoView({ block: 'nearest' })
      for (const button of [close, trial, migrate, handoff]) button.disabled = false
    }
  }
  trial.onclick = () => void run(async () => {
    verification.textContent = t('check.trying')
    if (await fileIdentity(file).catch(() => undefined) !== identity) {
      verification.textContent = t('check.noTrial')
      throw new Error(t('check.differentFile'))
    }
    try {
      await info.tryRestore!()
      verification.textContent = t('check.verified', [date(Date.now())])
    } catch (cause) {
      verification.textContent = t('check.failed')
      throw cause
    }
  })
  migrate.onclick = () => void run(async () => {
    verification.textContent = t('check.migrating')
    try {
      verification.textContent = await saveCopy(info.encrypted, info.migrate!) ?? t('check.noTrial')
    } catch (cause) {
      verification.textContent = t('check.copyFailed')
      throw cause
    }
  })
  handoff.onclick = () => {
    // A handover can travel separately. Keep names, titles, paths, passwords and manuscript text out.
    const lines = [title.textContent, outcome.textContent, ...fields.map(pair => pair.join('    ')),
      info.migrate ? t('check.noTrial') : verification.textContent, advice.textContent]
    downloadFile(new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }), 'New-World-check.txt')
  }
  close.onclick = () => dialog.close()
  dialog.oncancel = event => { if (busy) event.preventDefault() }
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
  dialog.showModal()
  close.focus({ preventScroll: true })
}
