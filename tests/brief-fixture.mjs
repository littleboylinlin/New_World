// Synthetic IndexedDB records, never copied from a manuscript or an existing library.
export async function seedBrief({ english = false, length = 3, stale = false, large = false } = {}) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('new-world-library')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const id = () => crypto.randomUUID()
  const work = { library: 'original', bookId: id() }
  const editionId = id(), copyId = id(), now = Date.now()
  const names = english ? ['The key', 'The night ferry', 'FUTURE hidden pier'] : ['窗台的钥匙', '过江夜船', 'FUTURE 对岸的来信']
  const chapters = Array.from({ length }, (_, index) => ({ id: id(), title: names[index] || 'FUTURE ' + index }))
  const ref = (index, version = editionId) => ({ chapterId: chapters[index].id, editionId: version })
  const firstLine = english ? 'A brass key lay on the sill.' : '一把黄铜钥匙落在窗台上。'
  const current = english ? 'She pulled her collar close as the ferry left the pier.' : '渡船驶离码头的时候，她把大衣的领子立了起来。'
  const doc = text => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
  const first = doc(firstLine)
  const digest = text => {
    let h1 = 0x811c9dc5, h2 = 0x811c9dc5 ^ 0x9e3779b9
    for (let i = 0; i < text.length; i++) {
      h1 = Math.imul(h1 ^ text.charCodeAt(i), 0x01000193) >>> 0
      h2 = Math.imul(h2 ^ (text.charCodeAt(i) + i), 0x85ebca6b) >>> 0
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
  }
  const card = {
    id: id(), kind: 'card', x: 0, y: 0, width: 180, height: 160,
    name: english ? 'Imogen' : '林岚', body: 'FUTURE body', aliases: ['FUTURE alias'],
    tagIds: [], fields: [], wholeBook: true, chapters: [],
    states: [
      { ...ref(0), text: english ? 'Carries a key in her coat pocket.' : '钥匙留在大衣口袋。' },
      { ...ref(2), text: 'FUTURE unlocked' }, { ...ref(1, copyId), text: 'other draft only' },
    ],
  }
  const location = index => ({ chapter: { ...ref(index), title: 'Old name' }, note: 'FUTURE plan' })
  const clue = {
    ...work, id: id(), revision: id(), title: english ? 'Locked room' : '门后的秘密', resolved: true,
    description: 'FUTURE description', setups: [location(0)], payoffs: [location(2)], notes: 'FUTURE note', updatedAt: now,
  }
  const currentTask = {
    id: id(), title: english ? 'Check the first sentence' : '核对黄铜钥匙的材质',
    description: 'FUTURE instructions', notes: '', projectId: null, sectionId: null, parentId: null, priority: 4,
    labelIds: [], order: 1024, expanded: true, planDate: null, completedAt: null, deletedAt: null,
    createdAt: now, updatedAt: now, revision: 0,
    link: { ...work, ...ref(0), title: 'Book', position: {
      from: 1, to: 6, quote: firstLine.slice(0, 5), contentHash: stale ? '0000000000000000' : digest(JSON.stringify(first)),
    } },
  }
  const tx = db.transaction(['books', 'chapters', 'editions', 'tasks', 'storyBoards', 'foreshadowing'], 'readwrite')
  tx.objectStore('books').add({ library: work.library, id: work.bookId, title: english ? 'Crossing' : '潮汐', format: 'draft', importedAt: now })
  for (const version of [editionId, copyId]) {
    const copy = version === copyId
    tx.objectStore('editions').add({ ...work, id: version, name: copy ? 'Copy' : english ? 'First draft' : '初稿',
      source: copy ? 'copy' : 'blank', ...(copy ? { copiedFrom: editionId } : {}), createdAt: now + Number(copy), revision: 1, chapters, notes: [] })
    for (const [index, { id }] of chapters.entries()) {
      const content = index === 0 ? first : doc(index === 1 ? current : 'FUTURE text')
      tx.objectStore('chapters').add({ ...work, editionId: version, id, revision: 1, content })
    }
  }
  const nodes = [card, { ...card, id: id(), name: 'FUTURE card', states: [{ ...ref(2), text: 'FUTURE state' }] }]
  if (large) for (let i = 1; i <= 40; i++) nodes.push({ ...card, id: id(), name: 'Person ' + i, states: [{ ...ref(i % 12), text: 'Label ' + i }] })
  tx.objectStore('storyBoards').add({ ...work, revision: id(), scene: { nodes, tags: [], edges: [] }, view: { x: 0, y: 0, zoom: 1 } })
  tx.objectStore('foreshadowing').add(clue)
  tx.objectStore('foreshadowing').add({ ...clue, id: id(), title: 'FUTURE clue', setups: [location(2)] })
  tx.objectStore('tasks').add(currentTask)
  tx.objectStore('tasks').add({ ...currentTask, id: id(), title: 'FUTURE task', updatedAt: now + 1, link: { ...work, ...ref(2), title: 'Book' } })
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
  db.close()
  const path = (version, index) => '#/original/' + work.bookId + '/' + version + '/chapter/' + chapters[index].id
  return {
    work, chapters, editionId, copyId, cardId: card.id, firstLine, current, task: currentTask.title,
    middle: path(editionId, 1), copied: path(copyId, 1), latest: path(editionId, chapters.length - 1),
  }
}
