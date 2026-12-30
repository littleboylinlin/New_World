import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveDocumentLanguage } from '../../src/documents/epub-export.ts'
import { workLanguage, firstChapterTitle } from '../../src/work-language.ts'
import { validateWorkMetadata } from '../../src/work-metadata.ts'

test('recognize only valid language tags and keep legacy metadata untouched', () => {
  for (const language of [null, [], { note: 'opaque' }, 'en" other="attribute', 'bad tag', 'x'.repeat(200)]) {
    const metadata = { language }
    validateWorkMetadata(metadata)
    assert.equal(workLanguage(metadata), undefined)
    assert.equal(firstChapterTitle(metadata), undefined)
    assert.deepEqual(metadata, { language })
  }
  assert.equal(workLanguage({ language: 'zh-Hans' }), 'zh-Hans')
  assert.equal(firstChapterTitle({ language: 'zh-Hans' }), '第一章')
  assert.equal(firstChapterTitle({ language: 'en-GB' }), 'Chapter 1')
  assert.equal(firstChapterTitle(), undefined)
})

test('export detection follows selected prose before the title and honors an explicit tag', () => {
  const sample = text => [{ title: '第一章', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } }]
  assert.equal(resolveDocumentLanguage('夜航', sample('She waved.'), undefined, 'zh-CN'), 'en')
  assert.equal(resolveDocumentLanguage('Night', sample('潮来。'), undefined, 'en'), 'zh-CN')
  assert.equal(resolveDocumentLanguage('Night', sample('潮来。'), 'en-GB', 'zh-CN'), 'en-GB')
})
