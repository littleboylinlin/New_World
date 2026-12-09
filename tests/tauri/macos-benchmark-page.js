async function measureDesktop(report) {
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
    await report({ stage: 'ready' })
    await new Promise((resolve) => setTimeout(resolve, 4000))
    let start = performance.now()
    document.querySelector('#writing-link').click()
    const work = await until(() => document.querySelector('a[aria-label="查看 旧库手稿"]'))
    const shelfMs = performance.now() - start
    start = performance.now()
    work.click()
    const source = await until(() => document.querySelector('a[aria-label="查看原文 旧库手稿"]'))
    source.click()
    await until(() => document.querySelector('.reading-text')?.textContent?.startsWith('跨引擎的正文'))
    const manuscriptMs = performance.now() - start
    await report({ stage: 'measured', shelfMs, manuscriptMs })
    window.newWorldDesktop.closeWindow()
  } catch (error) {
    await report({ stage: 'failed', error: String(error) })
    window.newWorldDesktop?.closeWindow()
  }
}
