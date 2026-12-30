import type { TextEncoding } from './formats'

/** Windows punctuation can pair with the next ASCII letter to form a valid
 * GB18030 character (e.g. can't with a curly apostrophe). Prefer a Western
 * reading only in Latin prose with sparse punctuation or accented letters. */
function looksWestern(sample: string) {
  const ascii = sample.match(/[a-z]/gi)?.length ?? 0
  const high = sample.match(/[^\x00-\x7f]/g)?.length ?? 0
  if (!high || ascii < high * 2 || /[\x80-\x9f]|[^\x00-\x7f]{4}/.test(sample)) return false
  return /[a-z][‘’“”–—…\xc0-\xff]|[‘’“”–—…\xc0-\xff][a-z]/i.test(sample)
}

// A Big5 sample decoded as GBK often contains private-use characters, kana or
// symbols where a Chinese paragraph should be. Keep GBK first on a tie.
function chineseScore(sample: string) {
  const han = sample.match(/[\u3400-\u9fff，。！？、]/g)?.length ?? 0
  const suspect = sample.match(/[\ue000-\uf8ff\ufffd]/g)?.length ?? 0
  return han - suspect * 3
}

export function legacyCandidates(bytes: Uint8Array): TextEncoding[] {
  const first = bytes.findIndex((byte) => byte >= 0x80)
  if (first < 0) return []
  // Bound the work even for a very long original with an ASCII preface.
  const preview = bytes.subarray(Math.max(0, first - 128), first + 32_768)
  const read = (encoding: TextEncoding) => new TextDecoder(encoding).decode(preview, { stream: first + 32_768 < bytes.length })
  if (looksWestern(read('windows-1252'))) return ['windows-1252', 'gb18030', 'big5']
  return chineseScore(read('big5')) > chineseScore(read('gb18030')) ? ['big5', 'gb18030'] : ['gb18030', 'big5']
}
