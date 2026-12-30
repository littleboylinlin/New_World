/** Schedule the earlier of a short pause and the first outstanding edit's deadline.
 * Neither composing nor waiting for the previous write starts a fresh five seconds.
 * performance.now() avoids wall-clock adjustments moving a deadline into the future. */
export function chapterAutosave(write: () => void, blocked: () => boolean) {
  let timer: number | undefined
  let deadline: number | undefined
  let due = 0

  function pause() {
    window.clearTimeout(timer)
    timer = undefined
  }

  function resume() {
    if (deadline === undefined || blocked() || timer !== undefined) return
    timer = window.setTimeout(() => {
      timer = undefined
      if (!blocked()) write()
    }, Math.max(0, due - performance.now()))
  }

  function changed() {
    const now = performance.now()
    deadline ??= now + 5000
    const next = Math.min(now + 500, deadline)
    // Once the deadline wins, further keystrokes must not cancel its queued callback.
    if (next !== due) pause()
    due = next
    resume()
  }

  return {
    changed, pause, resume,
    // A leave or save request during IME composition waits for the committed text.
    expedite() {
      pause()
      deadline = due = 0
    },
    // The current snapshot covers every edit so far. A later edit starts its own clock.
    reset() {
      pause()
      deadline = undefined
    },
  }
}
