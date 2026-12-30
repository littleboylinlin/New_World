import { t } from '../i18n'
import { button, element } from '../ui'
import { lineChanges } from './handoff'
import type { HandoffChapter } from './handoff'
import type { Handoff, readHandoffText } from './handoff-reader'

export const smallButton = 'button button-small button-quiet'
export const numbered = (chapter: HandoffChapter) => String(chapter.position).padStart(2, '0') + ' · ' + chapter.title

/** A nested native dialog retains keyboard navigation and returns focus to the
 * chosen row. Both this and the summary disappear if the editor is unmounted. */
export function handoffDialog(title: string, signal: AbortSignal, opener?: HTMLElement) {
  const dialog = element('dialog', 'manage-dialog handoff')
  const form = element('div', 'manage-form')
  const heading = element('h2', '', title)
  heading.id = 'handoff-' + crypto.randomUUID()
  dialog.setAttribute('aria-labelledby', heading.id)
  const controls = element('div', 'dialog-controls')
  const back = button(t('common.close'), 'button button-quiet')
  controls.append(back)
  form.append(heading)
  dialog.append(form)
  const controller = new AbortController()
  const close = () => { controller.abort(); dialog.close() }
  back.onclick = close
  signal.addEventListener('abort', close, { once: true, signal: controller.signal })
  dialog.onclose = () => {
    controller.abort()
    dialog.remove()
    if (!signal.aborted && opener?.isConnected) opener.focus({ preventScroll: true })
  }
  function open() {
    if (signal.aborted) return
    form.append(controls)
    document.body.append(dialog)
    dialog.showModal()
  }
  return { form, controls, open, signal: controller.signal }
}

type Texts = Awaited<ReturnType<typeof readHandoffText>>

function textPane(label: string, edition: string, chapter: HandoffChapter, lines: string[], range?: [number, number], full = false) {
  const section = element('section')
  const title = label + ' · ' + edition
  const text = element('pre', 'handoff-prose')
  text.tabIndex = 0
  text.setAttribute('aria-label', title)
  section.append(element('h3', '', title), element('p', 'handoff-caption', numbered(chapter)))
  if (!range) text.textContent = lines.join('\n') || t('handoff.empty')
  else {
    const [from, to] = range
    if (full) {
      // Keep the full text copyable verbatim, including blank lines. For an
      // insertion, a zero-length span points at the gap in the other draft.
      if (from) text.append(lines.slice(0, from).join('\n') + (from < lines.length ? '\n' : ''))
      text.append(element('span', 'handoff-anchor', lines.slice(from, to).join('\n')))
      if (to < lines.length) text.append((to > from ? '\n' : '') + lines.slice(to).join('\n'))
    } else {
      const prior = lines.slice(Math.max(0, from - 2), from)
      const next = lines.slice(to, to + 2)
      if (prior.length) text.append(prior.join('\n') + '\n')
      if (to > from) {
        const changed = lines.slice(from, to).map(line => line || t('handoff.blank')).join('\n')
        text.append(element('mark', '', changed))
      } else text.append(element('em', '', t('handoff.gap')))
      if (next.length) text.append('\n' + next.join('\n'))
    }
    const location = to === from ? (from ? t('handoff.between', [from]) : t('handoff.start'))
      : to === from + 1 ? t('handoff.line', [to]) : t('handoff.lines', [from + 1, to])
    section.append(element('p', 'handoff-location', location))
  }
  section.append(text)
  return section
}

export function showHandoffText(summary: Handoff, texts: Texts, signal: AbortSignal, opener: HTMLButtonElement,
  before?: HandoffChapter, after?: HandoffChapter) {
  const { form, open } = handoffDialog(t('handoff.text'), signal, opener)
  const panels = element('div', 'handoff-panes')
  const changes = texts.before && texts.after ? lineChanges(texts.before, texts.after) : []
  const help = element('p', 'dialog-help', t('handoff.textScope'))
  form.append(help)
  let showAll = !changes.length
  let index = 0
  const toolbar = element('div', 'handoff-text-tools')
  const previous = button(t('handoff.previous'), smallButton)
  const next = button(t('handoff.next'), smallButton)
  const toggle = button(t('handoff.whole'), smallButton)
  const status = element('span')
  status.setAttribute('role', 'status')
  if (changes.length) {
    toolbar.append(previous, status, next, toggle)
    form.append(toolbar)
  } else if (before && after) {
    form.append(element('p', 'handoff-caption', t(before.key === after.key ? 'handoff.same' : 'handoff.formatting')))
  }
  function render() {
    toggle.textContent = t(showAll ? 'handoff.focusChange' : 'handoff.whole')
    previous.disabled = index === 0
    next.disabled = index + 1 === changes.length
    status.textContent = t('handoff.part', [index + 1, changes.length])
    const range = changes[index]
    panels.replaceChildren()
    if (before && texts.before) panels.append(textPane(t('handoff.before'), summary.before.label, before, texts.before, range?.before, showAll))
    if (after && texts.after) panels.append(textPane(t('handoff.after'), summary.after.label, after, texts.after, range?.after, showAll))
    // Scroll each reading pane independently. Moving the dialog itself can hide
    // the other draft and the keyboard control for returning to this change.
    for (const anchor of panels.querySelectorAll('.handoff-anchor')) {
      const pane = anchor.parentElement!
      pane.scrollTop = anchor.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 3
    }
  }
  previous.onclick = () => { index--; render() }
  next.onclick = () => { index++; render() }
  toggle.onclick = () => { showAll = !showAll; render() }
  form.append(panels)
  render()
  open()
}
