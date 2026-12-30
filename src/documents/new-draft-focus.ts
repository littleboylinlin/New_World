import { bookPath } from '../ui'
import type { EditionKey } from './model'

// A one-use, in-memory request. Reloading an empty manuscript must not look like creating it.
let opening: string | undefined

export function openNewDraft(edition: EditionKey) {
  opening = edition.id
  location.hash = bookPath(edition.library, edition.bookId, edition.id)
}

export function canStartTyping() {
  return !document.hidden && document.hasFocus() && !navigator.maxTouchPoints
    && !matchMedia('(pointer: coarse)').matches && !document.querySelector('dialog[open]')
}

/** Begin watching before the first database read or module import on the new route. */
export function takeDraftFocus(id: string | undefined, root: HTMLElement, signal: AbortSignal) {
  const requested = opening
  opening = undefined
  if (!id || id !== requested || !canStartTyping()) return
  const watch = new AbortController()
  const cancel = () => watch.abort()
  const options = { signal: watch.signal, capture: true }
  signal.addEventListener('abort', cancel, { once: true, signal: watch.signal })
  window.addEventListener('blur', cancel, options)
  document.addEventListener('pointerdown', cancel, options)
  document.addEventListener('keydown', cancel, options)
  document.addEventListener('focusin', (event) => {
    // The router itself focuses the main landmark once as the page opens.
    if (event.target !== root) cancel()
  }, options)
  return () => {
    const allowed = !watch.signal.aborted && document.activeElement === root && canStartTyping()
    cancel()
    return allowed
  }
}
