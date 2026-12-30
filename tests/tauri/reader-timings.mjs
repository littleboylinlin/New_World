export async function measureReader(link) {
  // Self-contained: this function also runs inside each desktop benchmark
  // renderer. Instrument only the isolated fixture, and undo every hook.
  const read = IDBObjectStore.prototype.get
  const bytes = Blob.prototype.arrayBuffer
  const decode = TextDecoder.prototype.decode
  const now = () => performance.now()
  let fileRequestMs, blobMs, decodeMs, decoded
  let text
  const check = () => {
    if (text) return
    const article = document.querySelector('.reading-text')
    const value = article?.textContent
    if (value?.length === 300_007 && value.startsWith('跨引擎的正文') && value.endsWith('尾')) {
      decoded = now()
      text = article
    }
  }
  const observer = new MutationObserver(check)
  observer.observe(document.querySelector('#main'), { childList: true, subtree: true })
  try {
    IDBObjectStore.prototype.get = function (...args) {
      const start = now()
      const request = read.apply(this, args)
      if (this.name === 'files') {
        request.addEventListener('success', () => { fileRequestMs = now() - start }, { once: true })
      }
      return request
    }
    Blob.prototype.arrayBuffer = async function () {
      const start = now()
      const result = await bytes.call(this)
      if (this.size >= 300_000) blobMs = now() - start
      return result
    }
    TextDecoder.prototype.decode = function (...args) {
      const start = now()
      const result = decode.apply(this, args)
      if (result.length === 300_007) decodeMs = now() - start
      return result
    }
    const start = now()
    link.click()
    const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(now())))
    let ready
    do {
      ready = await frame()
      if (ready - start > 20_000) throw new Error('Timed out opening the original manuscript')
    } while (!text)

    // A frame callback can precede layout. Measure the first actual layout
    // separately, without interpreting it as time to screen presentation.
    const height = text.getBoundingClientRect().height
    const layout = now()
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT)
    const first = walker.nextNode()
    let last = first
    while (walker.nextNode()) last = walker.currentNode
    const selection = getSelection()
    const sample = (node, from, to, expected) => {
      const range = document.createRange()
      range.setStart(node, from)
      range.setEnd(node, to)
      selection.removeAllRanges()
      selection.addRange(range)
      const box = range.getBoundingClientRect()
      if (selection.toString() !== expected || box.width <= 0 || box.height <= 0) {
        throw new Error('Unable to select the complete manuscript at both ends')
      }
    }
    try {
      sample(first, 0, 6, '跨引擎的正文')
      sample(last, last.length - 1, last.length, '尾')
    } finally { selection.removeAllRanges() }
    const selectionMs = now() - layout
    return {
      fileRequestMs, blobMs, decodeMs, decodedMs: decoded - start, frameMs: ready - decoded,
      readerMs: ready - start, layoutMs: layout - start, selectionMs, height,
    }
  } finally {
    observer.disconnect()
    IDBObjectStore.prototype.get = read
    Blob.prototype.arrayBuffer = bytes
    TextDecoder.prototype.decode = decode
  }
}
