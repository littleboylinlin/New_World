import test from 'node:test'
import assert from 'node:assert/strict'
import { headingRule, possibleHeading } from '../../src/documents/chapter-lines.ts'

test('short and titled chapter lines work across numeral systems', () => {
  for (const line of [
    'Prologue', 'Epilogue — Last Light', 'Chapter 1', 'Chapter 001: A Harbour', 'Chapter 24 Dawn',
    'CHAPTER XI', 'Chapter XCIX: Night', 'Chapter Ⅲ', 'Chapter One', 'Chapter nineteen',
    'Chapter Twenty-One', 'Chapter Forty Six — Fog', 'Chapter One Hundred and Two', 'Part Two', 'Book IV',
    '卷一：雾', '序章', '第一卷 星辰', '第８章　河岸', '楔子', '尾声', '后记',
  ]) assert.ok(headingRule(line), line)
})

test('ordinary sentences, invalid Roman numerals and incidental references are not titles', () => {
  for (const line of [
    'Chapter One was missing.', 'Chapter 4 begins here.', 'Chapter 8 is the one I prefer',
    'She opened Chapter II.', '“Chapter 12”', 'Chapter IIX', 'Chapter CIVIL', 'Chapter Oneish',
    'Chapter seven times', 'Chapter 4b', 'The end.', 'Epilogue is a word.', 'Prologue to an argument.',
    '第一章的灯塔下有两个人。', '她读了第一卷。', '序章提到了他。', 'Chapter 2: ' + 'A'.repeat(200),
  ]) assert.equal(headingRule(line), undefined, line)
})

test('compact numbered Chinese titles from older files retain their breaks without swallowing sentences', () => {
  for (const title of ['第一章风起', '卷一雾港', '第２章接班', '第十回歸途', '第十一章冬日·归航', '第一卷新世界'])
    assert.equal(headingRule(title), 'chinese', title)
  for (const text of ['第一章的灯塔下有两个人。', '第1章先说，后来再说。', '第一章从哪里开始？', '序章提到了他。', '第12章的故事……'])
    assert.equal(headingRule(text), undefined, text)
})

test('the candidate list skips finished sentences but keeps short missed headings', () => {
  for (const text of ['第一章的灯塔下有两个人。', '第1章先说，后来再说。', '第12章的故事……', 'Chapter One was missing.'])
    assert.equal(possibleHeading(text), false, text)
  for (const title of ['天亮之前', 'The Sea Wall', 'Chapter I.', '第五章 · 归途'])
    assert.equal(possibleHeading(title), true, title)
})
