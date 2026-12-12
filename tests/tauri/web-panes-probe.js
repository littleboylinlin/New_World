async function webPanesProbe({ http, https, attachment }) {
  const desktop = window.newWorldDesktop
  const first = 'test-web-1', second = 'test-web-2'
  const web = (id, action, ...args) => desktop.web(action, id, ...args)
  async function state(id, matches) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const page = await web(id, 'state')
      if (matches(page)) return page
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error('Web pane did not reach the expected state')
  }
  function parse(value) {
    try { return JSON.parse(value) } catch { return null }
  }
  try {
    await web(first, 'create')
    await web(first, 'place', { x: 80, y: 120, width: 320, height: 240 }, true)
    await web(first, 'navigate', `${http}/set`)
    await state(first, ({ title, loading }) => title === 'set' && !loading)
    await web(first, 'navigate', `${http}/read`)
    const kept = parse((await state(first, ({ title }) => parse(title)?.idb === 1)).title)
    await web(second, 'create')
    await web(second, 'navigate', `${http}/read`)
    const separate = parse((await state(second, ({ title }) => parse(title)?.idb === 0)).title)
    await web(first, 'close')
    await web(first, 'create')
    await web(first, 'navigate', `${http}/read`)
    const reopened = parse((await state(first, ({ title }) => parse(title)?.idb === 0)).title)
    const blockedFile = await web(first, 'navigate', 'file:///etc/hosts')
    const blockedScript = await web(first, 'navigate', 'javascript:document.title="ran"')
    await web(first, 'navigate', `${http}/isolation`)
    await web(first, 'place', { x: 80, y: 120, width: 320, height: 240 }, true)
    const isolation = parse((await state(first, ({ title }) => parse(title)?.app !== undefined)).title)
    const picture = (await web(first, 'capture')).split(',')[0]
    const text = (await web(first, 'pageText')).text
    const canGoBack = await state(first, ({ canGoBack, loading }) => canGoBack && !loading)
    await web(first, 'back')
    const back = await state(first, ({ url, canGoForward, loading }) => url === `${http}/read` && canGoForward && !loading)
    await web(first, 'forward')
    const forward = await state(first, ({ url, loading }) => url === `${http}/isolation` && !loading)
    await web(first, 'reload')
    const reloaded = await state(first, ({ url, loading }) => url === `${http}/isolation` && !loading)
    await web(first, 'stop')
    await web(first, 'navigate', `${http}/permissions`)
    const permissions = parse((await state(first, ({ title }) => parse(title)?.geolocation !== undefined)).title)
    await web(first, 'navigate', `${https}/page?title=unsafe`)
    const certificate = (await state(first, ({ error }) => !!error)).error.kind
    if (!await web(first, 'navigate', `${http}/attachment`)) throw new Error('The webpage attachment could not be opened')
    const { invoke } = window.__TAURI_INTERNALS__
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const saved = await invoke('desktop_call', { method: 'nativeSmokeDownloadedText', args: [] })
      if (saved === attachment) return { kept, separate, reopened, blockedFile, blockedScript, isolation, picture, text,
        history: [canGoBack.url, back.url, forward.url, reloaded.url], permissions, certificate, attachment: saved }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error('WebKit did not replace the previous download with the completed attachment')
  } finally {
    await Promise.all([web(first, 'close'), web(second, 'close')])
  }
}
