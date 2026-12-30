import { t } from '../i18n'
import { element } from '../ui'
import { maxTextLines, sourceLines, textSpacing } from './text-layout'
import type { TextLayout } from './text-layout'

export function textLayoutControls() {
  const field = element('label', 'encoding-field txt-layout', t('reader.textLayout'))
  const select = element('select')
  for (const mode of ['lines', 'paragraphs'] as const) {
    const option = element('option', '', t('reader.textLayout.' + mode))
    option.value = mode
    select.append(option)
  }
  field.append(select)
  const mode = () => select.value as TextLayout
  const hint = element('p', 'txt-spacing-preview')
  hint.setAttribute('role', 'status')
  hint.id = 'spacing-' + crypto.randomUUID()
  select.setAttribute('aria-describedby', hint.id)
  let spacing: ReturnType<typeof textSpacing> | undefined
  function render() {
    hint.hidden = !spacing
    if (!spacing) return
    const { blank, separators, scene } = spacing
    const kept = blank - (mode() === 'paragraphs' ? separators.size : 0)
    hint.textContent = [
      t('reader.textLayout.' + mode() + 'Hint'),
      t('reader.textLayout.blank', [kept]),
      scene ? t('reader.textLayout.scene', [scene]) : '',
    ].filter(Boolean).join(' ')
  }
  select.addEventListener('change', render)
  function refresh(text?: string) {
    const lines = text ? sourceLines(text) : undefined
    spacing = lines && lines.length <= maxTextLines ? textSpacing(lines) : undefined
    render()
  }
  return { field, hint, mode, refresh }
}
