import test from 'node:test'
import assert from 'node:assert/strict'
import { legacyCandidates } from '../../src/legacy-encoding.ts'

test('ambiguous Windows punctuation and accents in Latin prose take precedence over multibyte interpretations', () => {
  for (const text of ['I can\x92t write today.', 'It was caf\xe9 au lait.', '\x93Read it,\x94 she said.', 'Lina\x97wait!']) {
    const bytes = Buffer.from('Plain ASCII preface. '.repeat(3000) + text, 'latin1')
    assert.equal(legacyCandidates(bytes)[0], 'windows-1252')
  }
})

test('legacy Chinese text, including Chinese punctuation within English prose, stays multibyte', () => {
  assert.equal(legacyCandidates(Buffer.from('d6d0cec4cec4b1be', 'hex'))[0], 'gb18030')
  assert.equal(legacyCandidates(Buffer.from('a4a4a4e5', 'hex'))[0], 'big5')
  assert.equal(legacyCandidates(Buffer.from('I can\xa1\xaft write today.', 'latin1'))[0], 'gb18030')
  assert.deepEqual(legacyCandidates(Buffer.from('only ASCII')), [])
})
