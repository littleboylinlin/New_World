export type TextLayout = 'lines' | 'paragraphs'
export const maxTextLines = 250_000

export function sourceLines(text: string) {
  return text.replace(/\r\n?/g, '\n').split('\n', maxTextLines + 1)
}

export function sceneBreak(text: string) {
  return text.length <= 80 && /^(?:[*＊·•#※=_~—-]\s*){3,}$|^(?:——|◇|◆|§)$/u.test(text)
}

/** Only one empty line inside each gap is structural in paragraph mode.
 * Keep leading/trailing whitespace, spaces and any additional empty lines. */
export function textSpacing(lines: string[]) {
  const separators = new Set<number>()
  let blank = 0
  let scene: string | undefined
  let seenText = false
  let gap = -1
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    if (!line) {
      blank++
      if (seenText && gap < 0 && !lines[index]) gap = index
      continue
    }
    if (!scene && sceneBreak(line)) scene = line
    if (gap >= 0) separators.add(gap)
    gap = -1
    seenText = true
  }
  return { blank, separators, scene }
}

export const chapterCharacters = 160_000

/** Keep a UTF-16 length budget without cutting through a surrogate pair. */
export function textPrefix(text: string, limit: number) {
  const last = text.charCodeAt(limit - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit)
}

/** Split before a supplementary character when the limit falls inside it. */
export function splitLongLine(line: string) {
  const parts: string[] = []
  let start = 0
  while (line.length - start > chapterCharacters) {
    const part = textPrefix(line.slice(start), chapterCharacters)
    parts.push(part)
    start += part.length
  }
  parts.push(line.slice(start))
  return parts
}

/** Older editions have no split markers. The original is evidence for line
 * breaks only. Never copy text from it or infer a join from length or title. */
export function restoreTxtLines(body: string, source: string) {
  const lines = sourceLines(source)
  if (lines.length > maxTextLines) return body
  let cursor = 0
  const breaks: number[] = []
  for (const [index, line] of lines.entries()) {
    if (index && body[cursor++] !== '\n') return body
    if (line.length <= chapterCharacters) {
      if (!body.startsWith(line, cursor)) return body
      cursor += line.length
      continue
    }
    for (const [i, part] of splitLongLine(line).entries()) {
      if (i) {
        if (body[cursor] !== '\n') return body
        breaks.push(cursor++)
      }
      if (!body.startsWith(part, cursor)) return body
      cursor += part.length
    }
  }
  if (cursor !== body.length || !breaks.length) return body
  let start = 0
  const output = breaks.map(index => {
    const part = body.slice(start, index)
    start = index + 1
    return part
  })
  return output.join('') + body.slice(start)
}
