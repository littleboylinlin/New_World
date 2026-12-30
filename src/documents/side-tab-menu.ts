import { t } from '../i18n'
import { menuButton } from '../shell/popover'
import type { createTabs } from '../shell/workbench'
import { button, element } from '../ui'

/** Include every panel in the menu when counts, a large font or a narrow drawer require more than one row. */
export function sideTabMenu(tabs: ReturnType<typeof createTabs>, signal: AbortSignal) {
  const { element: root, list } = tabs
  const entries = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const hint = element('span', 'visually-hidden', t('editor.sideTabKeys'))
  hint.id = 'side-tab-keys'
  list.setAttribute('aria-describedby', hint.id)
  const more = button('', 'side-tab-menu', 'more')
  more.title = t('editor.allSidePanels')
  more.setAttribute('aria-label', more.title)
  more.hidden = true
  list.after(more, hint)

  const menu = menuButton(more, more.title, () => entries.map((tab) => ({
    label: tab.querySelector('.shell-tab-label')!.textContent!,
    hint: tab.querySelector('.shell-tab-count')?.textContent || undefined,
    checked: tab.dataset.tab === tabs.selected(), radio: true, disabled: tab.disabled,
    action: () => { tabs.select(tab.dataset.tab!, true) },
  })))

  function layout() {
    if (!entries.length || !root.clientWidth) return
    // Include badges and gaps, even after wrapping. A last-tab offset would
    // count only the final row and repeatedly toggle the menu on and off.
    const style = getComputedStyle(list)
    const width = entries.reduce((sum, tab) => sum + tab.getBoundingClientRect().width, 0)
      + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      + (entries.length - 1) * parseFloat(style.columnGap)
    const overflow = width > root.clientWidth
    if (!overflow && !more.hidden) {
      if (menu.isOpen()) menu.close(true)
      if (document.activeElement === more) list.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
    }
    more.hidden = !overflow
    root.classList.toggle('with-tab-menu', overflow)
    tabs.refresh()
  }

  const observer = new ResizeObserver(layout)
  observer.observe(root)
  for (const tab of entries) observer.observe(tab)
  signal.addEventListener('abort', () => { observer.disconnect(); menu.close(false) }, { once: true })
}
