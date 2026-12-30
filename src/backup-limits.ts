/** One budget for packing, directory inspection and streaming extraction. All sizes are bytes. */
const MiB = 1024 * 1024
export const maxBackupZipEntries = 10_000
export const maxBackupManifestBytes = 64 * MiB
export const maxBackupEntryBytes = 256 * MiB
export const maxBackupTotalUncompressedBytes = 2 * 1024 * MiB
// Only a v7 container or an explicit read-only rescue may use the larger JSON budget.
export const maxSegmentedManifestBytes = 128 * MiB
export const backupPartBytes = 8 * MiB
export const backupIndexBytes = 8 * 1024
export const backupManifestName = 'new-world-backup.json'

/** Bound the tree before JSON.parse allocates it. This is only a budget
 * check. Syntax validation and historical hashes still use the original text. */
export function exceedsJsonBudget(text: string) {
  const structural = /["[\]{},]/g
  const run = 32
  let depth = 0, items = 0, i = 0, searchAt = run
  while (i < text.length) {
    const c = text[i++]
    if (c === '"') {
      // Scan short keys directly. For long paragraphs, jump only if the
      // first quote is unambiguously unescaped. Otherwise resume the same
      // escape-aware loop, without retrying the search at every backslash.
      const long = i + run
      while (i < text.length) {
        const char = text[i++]
        if (char === '"') break
        if (char === '\\') i++
        else if (i === long) {
          const quote = text.indexOf('"', i)
          if (quote < 0) return false // Unterminated string, rejected by JSON.parse.
          if (text[quote - 1] !== '\\') {
            i = quote + 1
            break
          }
        }
      }
    } else if (c === '[' || c === '{') {
      if (++depth > 128 || ++items > 4_000_000) return true
    } else if (c === ',') {
      if (++items > 4_000_000) return true
    } else if (c === ']' || c === '}') depth--
    else {
      // Long runs without structure are scalars or layout whitespace.
      // Numbers and colons in compact manifests rarely need a search.
      if (i < searchAt) continue
      structural.lastIndex = i
      if (!structural.test(text)) break
      i = structural.lastIndex - 1
    }
    searchAt = i + run
  }
  return false
}

export class BackupBudget {
  private count = 0
  private bytes = 0
  private readonly paths = new Set<string>()

  add(path: string, size: number, limit = maxBackupEntryBytes, directory = false) {
    if (!Number.isSafeInteger(size) || size < 0) return 'format'
    if (++this.count > maxBackupZipEntries || size > limit
      || (this.bytes += size) > maxBackupTotalUncompressedBytes) return 'tooLarge'
    if (directory) {
      // Empty folder entries from older ZIP tools are harmless. Data disguised
      // as a folder must not be ignored by the inventory or integrity check.
      if (size !== 0) return 'format'
      path = path.replace(/\/$/, '')
    }
    if (!path || path.includes('\\') || path.includes('\0') || this.paths.has(path)
      || path.split('/').some(part => !part || part === '..' || part === '.')) return 'format'
    this.paths.add(path)
  }
}

/** Batch top-level rows. A large library never needs to be converted to one giant JS string
 * just to find out that it cannot be backed up. The wire representation stays ordinary JSON. */
export function encodeManifest(value: object, limit = maxSegmentedManifestBytes): Blob | undefined {
  const parts: Blob[] = []
  let pending = '{', bytes = 0
  const flush = () => {
    const part = new Blob([pending])
    bytes += part.size
    pending = ''
    if (bytes > limit) return false
    parts.push(part)
    return true
  }
  try {
    let comma = ''
    for (const [key, field] of Object.entries(value)) {
      if (field === undefined) continue
      pending += comma + JSON.stringify(key) + ':'
      comma = ','
      if (Array.isArray(field)) {
        pending += '['
        for (const [i, row] of field.entries()) {
          pending += (i ? ',' : '') + (JSON.stringify(row) ?? 'null')
          if (pending.length >= MiB && !flush()) return
        }
        pending += ']'
      } else pending += JSON.stringify(field)
      if (pending.length >= MiB && !flush()) return
    }
    pending += '}'
    if (flush()) return new Blob(parts, { type: 'application/json' })
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
  }
}
