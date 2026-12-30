export type HeadingRule = 'chinese' | 'section' | 'number' | 'roman' | 'words'

const chineseNumber = '[零〇一二两兩三四五六七八九十百千万萬0-9]+'
const numberedChinese = '(?:第\\s*' + chineseNumber + '\\s*[章回卷节節篇部]|卷\\s*' + chineseNumber + ')'
const chinese = new RegExp('^(?:' + numberedChinese + '|序章|序言|楔子|尾声|尾聲|后记|後記)(?:$|[\\s:：、.．—–-]+\\S)')
// Traditional TXT titles often run straight into the subtitle (第一章风起).
// Leave punctuated sentences and longer ambiguous lines for manual review.
const compactChinese = new RegExp('^' + numberedChinese + '\\p{Script=Han}[\\p{L}\\p{N}·]{0,23}$', 'u')
const units = '(?:one|two|three|four|five|six|seven|eight|nine)'
const belowHundred = '(?:zero|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen'
  + '|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ]' + units + ')?|' + units + ')'
const numberWords = new RegExp('^(?:' + units + ' hundred(?: (?:and )?' + belowHundred + ')?|' + belowHundred + ')(?=$|[\\s:—–.-])', 'i')
const roman = /^(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i

// A bare number, an explicit subtitle separator or a short title-cased subtitle.
// "Chapter 4 was missing." stays in the paragraph, even at the start of a line.
function titleSuffix(rest: string) {
  return !rest || rest === '.' || /^\s*[:.—–-]\s*\S/.test(rest) || /^\s+[A-Z][^.!?。！？]*$/.test(rest)
}

export function headingRule(line: string): HeadingRule | undefined {
  if (!line || line.length > 120) return undefined
  const text = line.normalize('NFKC').trim().replace(/\s+/g, ' ')
  if (chinese.test(text) || compactChinese.test(text)) return 'chinese'
  const section = /^(?:prologue|epilogue|foreword|afterword)\b/i.exec(text)
  if (section && titleSuffix(text.slice(section[0].length))) return 'section'
  const source = /^(?:chapter|book|part|volume) (.+)$/i.exec(text)?.[1]
  if (!source) return undefined
  const word = numberWords.exec(source)?.[0]
  if (word && titleSuffix(source.slice(word.length))) return 'words'
  const token = /^(?:\d+|[ivxlcdm]+)(?=$|[\s:—–.-])/i.exec(source)?.[0]
  if (!token || !titleSuffix(source.slice(token.length))) return undefined
  if (/^\d+$/.test(token)) return 'number'
  if (roman.test(token)) return 'roman'
}

/** Ambiguous headings are review hints only. They never change the automatic split. */
export function possibleHeading(line: string) {
  const title = line.trim()
  if (!title || title.length > 120) return false
  // A full stop can end a title like “Chapter One.”
  const section = /^(?:chapter|book|part|volume|prologue|epilogue|foreword|afterword)\b/i.test(title)
  if (section && title.endsWith('.') && headingRule(title)) return true
  // Ordinary sentences stay searchable without crowding the suggestions.
  if (/[。！？…!?]$|\p{Ll}{2,}\.$/u.test(title)) return false
  return section
    || /^(?:第.{1,12}[章回卷节節篇部]|卷[零〇一二两三四五六七八九十百千万0-9]|序|尾声|后记|\d+[.、]|#{1,6}\s)/.test(title)
    || /^(?:\p{Lu}[\p{L}\p{M}’'’-]*|the|a|of|and|in|on)(?:\s+(?:\p{Lu}[\p{L}\p{M}’'’-]*|the|a|of|and|in|on)){0,8}$/u.test(title)
    || /^\p{Script=Han}{2,12}$/u.test(title)
}
