import test from 'node:test'
import assert from 'node:assert/strict'
import { anonymousChapter, anonymousLanguage } from '../../src/documents/anonymous-copy.ts'

test('an anonymous projection keeps the author’s words, strips image data at all depths and leaves the work untouched', () => {
  const secret = 'Never include me'
  const photo = { type: 'image', attrs: { alt: secret, src: 'data:image/png;base64,' + secret, title: secret } }
  const source = {
    title: 'By Marina',
    content: { type: 'doc', content: [
      { type: 'heading', attrs: { level: 2, title: secret }, content: [{ type: 'text', text: 'By Marina' }] },
      { type: 'paragraph', content: [{ type: 'text', marks: [{ type: 'italic', attrs: { name: secret } }], text: 'Written by Marina.' }] },
      { type: 'blockquote', content: [photo] },
      { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs: { colwidth: [120], rowspan: 1, colspan: 2 }, content: [photo] }] }] },
      { type: 'codeBlock', attrs: { language: secret }, content: [{ type: 'text', text: 'code' }] },
    ] },
  }
  const before = structuredClone(source)
  const copy = anonymousChapter(source, '[Omitted]')
  const json = JSON.stringify(copy)
  assert.doesNotMatch(json, /Never include me|data:image/)
  assert.equal(json.match(/\[Omitted\]/g).length, 2)
  assert.equal(copy.title, source.title)
  assert.equal(copy.content.content[0].attrs.level, 2)
  assert.equal(copy.content.content[1].content[0].text, 'Written by Marina.')
  assert.deepEqual(copy.content.content[1].content[0].marks, [{ type: 'italic' }])
  assert.deepEqual(copy.content.content[3], { type: 'table', content: [{ type: 'tableRow', content: [{
    type: 'tableCell', attrs: { colwidth: [120], rowspan: 1, colspan: 2 },
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '[Omitted]' }] }],
  }] }] })
  assert.deepEqual(source, before)
})

test('language metadata drops user-defined extensions but preserves a public script and region', () => {
  assert.equal(anonymousLanguage('en-GB-x-private'), 'en-GB')
  assert.equal(anonymousLanguage('zh-Hant-TW-x-name'), 'zh-Hant-TW')
  assert.equal(anonymousLanguage(), undefined)
})

test('legacy language metadata never forwards unregistered author-like strings to anonymous copies', () => {
  for (const value of ['Alice-Bell', 'Tolkien', 'Not-A-Tag', 'x-locals', 'und-Lily', 'λ', '', 'en-Lily-GB-x-identifying']) {
    assert.equal(anonymousLanguage(value), undefined, value)
  }
  assert.equal(anonymousLanguage('en-Lily-GB-x-person'), 'en-GB')
  assert.equal(anonymousLanguage('en-ZZ-x-name'), 'en')
  assert.equal(anonymousLanguage('zh-Hans-CN-x-pen'), 'zh-Hans-CN')
  assert.equal(anonymousLanguage('en-Latn-US'), 'en-Latn-US')
})

test('a legacy block’s unused text field and malformed numeric formatting never enter an anonymous copy', () => {
  const secret = 'Private synthetic note'
  const source = { title: 'A', content: { type: 'doc', content: [
    { type: 'paragraph', text: secret, content: [{ type: 'text', text: 'On the page.' }] },
    { type: 'orderedList', attrs: { start: secret }, content: [] },
    { type: 'tableCell', attrs: { colspan: secret, rowspan: 1, colwidth: [secret] }, content: [] },
    { type: 'heading', attrs: { level: secret }, content: [] },
  ] } }
  const copy = anonymousChapter(source, '[Omitted]')
  assert.doesNotMatch(JSON.stringify(copy), /Private synthetic note/)
  assert.equal(copy.content.content[0].content[0].text, 'On the page.')
  assert.equal(source.content.content[0].text, secret)
})
