async function measureDesktop(report, printPdf, measureReader) {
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
    const timing = await measureReader(source)
    const printStart = performance.now()
    await printPdf()
    const overviewMs = linkReady - start
    await report({ stage: 'measured', shelfMs, manuscriptMs: overviewMs + timing.readerMs,
      overviewMs, ...timing, pdfMs: performance.now() - printStart })
    window.newWorldDesktop.closeWindow()
  } catch (error) {
    await report({ stage: 'failed', error: String(error) })
    window.newWorldDesktop?.closeWindow()
  }
}
