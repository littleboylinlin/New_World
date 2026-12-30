import { test, expect } from './app-test.mjs'
import { seedBrief } from './brief-fixture.mjs'

test.use({ locale: 'en-US', viewport: { width: 1600, height: 900 } })

test('英文写作热力图与卡片徽章的可见提示和读屏文字均使用实际单复数 @webkit', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.heat-cell.today')).toHaveAttribute('aria-label', 'Today · No writing')
  const data = await page.evaluate(seedBrief, { english: true })
  const key = await page.locator('.heat-cell.today').getAttribute('data-date')
  await page.evaluate(async date => {
    const db = await new Promise(resolve => {
      const open = indexedDB.open('new-world-library')
      open.onsuccess = () => resolve(open.result)
    })
    const tx = db.transaction(['writingDays', 'storyBoards'], 'readwrite')
    tx.objectStore('writingDays').put({ date, words: 1 })
    const boards = tx.objectStore('storyBoards')
    const request = boards.getAll()
    request.onsuccess = () => {
      const [board] = request.result
      const second = board.scene.nodes[1]
      second.wholeBook = false
      second.chapters = second.states.map(({ chapterId, editionId }) => ({ chapterId, editionId }))
      second.name = 'Owen'
      boards.put(board)
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  }, key)
  await page.reload()
  const today = page.locator('.heat-cell.today')
  await expect(today).toHaveAttribute('aria-label', 'Today · 1 word written')
  await today.focus()
  await expect(page.locator('.heat-tooltip')).toHaveText('Today · 1 word written')
  await page.goto('/' + data.middle)
  const story = page.getByRole('button', { name: 'Story settings 1', exact: true })
  await expect(story).toHaveAttribute('aria-description', '1 card linked to this chapter')
  await expect(story).toHaveAttribute('title', '1 card linked to this chapter · Imogen')
  await page.goto('/' + data.latest)
  const pair = page.getByRole('button', { name: 'Story settings 2', exact: true })
  await expect(pair).toHaveAttribute('aria-description', '2 cards linked to this chapter')
  await expect(pair).toHaveAttribute('title', '2 cards linked to this chapter · Imogen, Owen')
})
