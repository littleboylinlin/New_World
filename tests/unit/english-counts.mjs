import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { formatMessage } from '../../shared/language-packs.mjs'

const pack = locale => JSON.parse(readFileSync(new URL('../../locales/' + locale + '.json', import.meta.url)))
const en = pack('en'), zh = pack('zh-CN')

test('count forms apply only to opted-in messages and the first displayed count', () => {
  for (const one of [1, '1']) {
    assert.equal(formatMessage(en, 'writing.wroteWords', [one]), '1 word written')
    assert.equal(formatMessage(en, 'story.chapterCards', [one, 'Robin {2}']), '1 card linked to this chapter · Robin {2}')
    assert.equal(formatMessage(en, 'import.pageSHaveNoExtractableTextAndCan', [one]), '1 page has no extractable text. You can still view it in the original PDF.')
    assert.match(formatMessage(en, 'backup.cleanConfirm', [one]), /1 backup will be deleted/)
    assert.equal(formatMessage(zh, 'writing.wroteWords', [one]), '写了 1 字')
    assert.equal(formatMessage(en, 'map.oneColumn', [one, 2]), 'Chapter 1 of 2')
    assert.equal(formatMessage(en, 'editor.copy', [one]), '1 copy')
  }
  for (const other of [0, '0', 2, '1,000', 11, 101, 1.1]) {
    assert.equal(formatMessage(en, 'writing.wroteWords', [other]), other + ' words written')
    assert.equal(formatMessage(en, 'story.chapterCardsBadge', [other]), other + ' cards linked to this chapter')
  }
  assert.equal(formatMessage(en, 'does.not.exist', [1]), 'does.not.exist')
  assert.equal(formatMessage(en, 'story.chapterCards', [2, '1']), '2 cards linked to this chapter · 1')
})

test('language packs keep paired keys and placeholders for every singular variant', () => {
  const variants = Object.keys(en).filter(key => key.endsWith('.one'))
  assert.ok(variants.includes('story.chapterCardsBadge.one'))
  for (const key of variants) {
    const base = key.slice(0, -4)
    for (const messages of [zh, en]) {
      const tokens = text => text.match(/\{\d+\}/g)?.sort()
      assert.deepEqual(tokens(messages[key]), tokens(messages[base]), key)
      assert.equal(formatMessage(messages, base, [1]), formatMessage(messages, key, [1]))
    }
  }
})
