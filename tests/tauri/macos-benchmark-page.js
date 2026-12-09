async function measureDesktop(report, printPdf) {
  function until(predicate) {
    const limit = performance.now() + 20_000
    return new Promise((resolve, reject) => {
      function check() {
        const value = predicate()
        if (value) resolve(value)
        else if (performance.now() > limit) reject(new Error('Timed out waiting for the benchmark view'))
        else requestAnimationFrame(check)
      }
      check()
    })
  }

  try {
    await until(() => document.querySelector('#main')?.textContent?.includes('最近项目') && window.newWorldDesktop)
    await report({ stage: 'ready', rendererMs: performance.now(), focused: document.hasFocus() })
    await new Promise((resolve) => setTimeout(resolve, 4000))
    let start = performance.now()
    document.querySelector('#writing-link').click()
    const work = await until(() => document.querySelector('a[aria-label="查看 旧库手稿"]'))
    const shelfMs = performance.now() - start
    start = performance.now()
    work.click()
    const source = await until(() => document.querySelector('a[aria-label="查看原文 旧库手稿"]'))
    const linkReady = performance.now()
    const manuscript = () => document.querySelector('.reading-text')?.textContent
    let decoded
    const observer = new MutationObserver(() => {
      if (decoded === undefined && manuscript()?.length === 300_007) decoded = performance.now()
    })
    observer.observe(document.querySelector('#main'), { childList: true, subtree: true })
    try {
      source.click()
      await until(() => {
        const text = manuscript()
        return text?.length === 300_007 && text.startsWith('跨引擎的正文') && text.endsWith('尾')
      })
      const ready = performance.now()
      await printPdf()
      await report({ stage: 'measured', shelfMs, manuscriptMs: ready - start,
        overviewMs: linkReady - start, decodedMs: (decoded ?? ready) - linkReady, frameMs: ready - (decoded ?? ready),
        pdfMs: performance.now() - ready })
    } finally {
      observer.disconnect()
    }
    window.newWorldDesktop.closeWindow()
  } catch (error) {
    await report({ stage: 'failed', error: String(error) })
    window.newWorldDesktop?.closeWindow()
  }
}
