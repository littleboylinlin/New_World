import { sha256 as backupChecksum } from './file-check'
import type { FileEntry } from '@zip.js/zip.js'
import { t } from './i18n'
import {
  BackupBudget, exceedsJsonBudget, backupIndexBytes, backupManifestName, backupPartBytes, maxBackupEntryBytes,
  maxBackupManifestBytes, maxBackupTotalUncompressedBytes, maxSegmentedManifestBytes,
} from './backup-limits'

export const formatName = 'new-world-backup'
export const formatVersion = 6
const containerVersion = 7
const layout = 'utf8-parts-v1'
const partPath = (index: number) => 'manifest/' + String(index).padStart(3, '0') + '.bin'

export type BackupProblem = 'password' | 'format' | 'identity' | 'story' | 'newer' | 'tooLarge'

export class BackupError extends Error {
  constructor(readonly problem: BackupProblem) {
    super(t({
      password: 'backup.wrongPassword', format: 'backup.notABackup', identity: 'backup.invalidIdentity',
      story: 'backup.invalidStory', newer: 'backup.newerBackup', tooLarge: 'backup.tooLarge',
    }[problem]))
  }
}

export { backupChecksum }

export async function writeArchive(json: Blob, resources: Iterable<[string, Blob]>, password?: string) {
  if (json.size > maxSegmentedManifestBytes) throw new BackupError('tooLarge')
  const entries: [string, Blob][] = []
  if (json.size > maxBackupManifestBytes) {
    const parts: string[] = []
    for (let start = 0; start < json.size; start += backupPartBytes) {
      const part = json.slice(start, start + backupPartBytes)
      entries.push([partPath(parts.length), part])
      parts.push(await backupChecksum(part))
    }
    const header = { format: formatName, version: containerVersion, layout, bytes: json.size, parts }
    entries.unshift([backupManifestName, new Blob([JSON.stringify(header)], { type: 'application/json' })])
  } else entries.push([backupManifestName, json])
  for (const item of resources) entries.push(item)

  const budget = new BackupBudget()
  for (const [path, blob] of entries) {
    const limit = path === backupManifestName ? maxBackupManifestBytes
      : path.startsWith('manifest/') ? backupPartBytes
      : path.startsWith('tasks/assets/') ? 16 * 1024 * 1024 : maxBackupEntryBytes
    const problem = budget.add(path, blob.size, limit)
    if (problem) throw new BackupError(problem)
  }
  const options = password ? { password, encryptionStrength: 3 as const } : {}
  const { BlobReader, BlobWriter, ZipWriter } = await import('@zip.js/zip.js')
  const zip = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false, ...options })
  for (const [path, blob] of entries) await zip.add(path, new BlobReader(blob))
  const blob = await zip.close()
  if (blob.size > maxBackupTotalUncompressedBytes) throw new BackupError('tooLarge')
  return blob
}

async function openZip(file: Blob) {
  if (file.size > maxBackupTotalUncompressedBytes) throw new BackupError('tooLarge')
  const { BlobReader, ZipReader } = await import('@zip.js/zip.js')
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false })
  try {
    const entries = new Map<string, FileEntry>()
    const budget = new BackupBudget()
    for await (const entry of zip.getEntriesGenerator()) {
      const problem = budget.add(entry.filename, entry.uncompressedSize, maxBackupEntryBytes, entry.directory)
      if (problem) throw new BackupError(problem)
      if (!entry.directory) entries.set(entry.filename, entry)
    }
    const header = entries.get(backupManifestName)
    if (!header) throw new BackupError('format')
    for (const entry of entries.values()) {
      if (entry.encrypted !== header.encrypted) throw new BackupError('format')
    }
    return { zip, entries, encrypted: header.encrypted }
  } catch (error) {
    await zip.close()
    if (error instanceof BackupError) throw error
    throw new BackupError('format')
  }
}

export async function isEncrypted(file: Blob) {
  const { zip, encrypted } = await openZip(file)
  await zip.close()
  return encrypted
}

export async function parseBackupJson(data: Blob, verify?: (text: string) => boolean) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await data.arrayBuffer())
  if (exceedsJsonBudget(text)) throw new BackupError('tooLarge')
  if (verify && !verify(text)) throw new BackupError('format')
  return JSON.parse(text)
}

export interface ArchiveDetails {
  version: number
  encrypted: boolean
  manifestBytes: number
  parts: number
  needsMigration: boolean
  resources: number
  resourceBytes: number
}
export type ArchiveResource = (path: string, type?: string, limit?: number) => Promise<Blob>

/** Never returns unvalidated objects to a caller. Rescue is opt-in and cannot replace a library. */
export async function readArchive<T>(file: Blob, password: string | undefined, inspect: boolean,
  decode: (data: unknown, resource: ArchiveResource) => Promise<T>) {
  const { zip, entries, encrypted } = await openZip(file)
  try {
    if (encrypted && !password) throw new BackupError('password')
    let total = 0
    const extract = async (path: string, limit: number): Promise<Blob> => {
      const entry = entries.get(path)
      if (!entry) throw new BackupError('format')
      if (entry.uncompressedSize > limit) throw new BackupError('tooLarge')
      const chunks: Uint8Array<ArrayBuffer>[] = []
      let received = 0
      const counter = new WritableStream<Uint8Array>({
        write(chunk) {
          received += chunk.byteLength
          total += chunk.byteLength
          if (received > limit || total > maxBackupTotalUncompressedBytes) throw new BackupError('tooLarge')
          if (received > entry.uncompressedSize) throw new BackupError('format')
          chunks.push(Uint8Array.from(chunk))
        },
      })
      try {
        await entry.getData(counter, { password, checkSignature: true })
        if (received !== entry.uncompressedSize) throw new BackupError('format')
        return new Blob(chunks)
      } catch (error) {
        if (error instanceof BackupError) throw error
        if (entry.encrypted && error instanceof Error && /password/i.test(error.message)) throw new BackupError('password')
        throw new BackupError('format')
      }
    }

    let json = await extract(backupManifestName, inspect ? maxSegmentedManifestBytes : maxBackupManifestBytes)
    let value = await parseBackupJson(json)
    if (value?.format !== formatName) throw new BackupError('format')
    const version = value.version
    const needsMigration = json.size > maxBackupManifestBytes
    let parts = 0
    if (version === containerVersion && value.layout === layout) {
      if (json.size > backupIndexBytes) throw new BackupError('tooLarge')
      const size = value.bytes
      if (!Number.isSafeInteger(size) || size <= maxBackupManifestBytes) throw new BackupError('format')
      if (size > maxSegmentedManifestBytes) throw new BackupError('tooLarge')
      parts = Math.ceil(size / backupPartBytes)
      if (!Array.isArray(value.parts) || value.parts.length !== parts) throw new BackupError('format')
      const blocks: Blob[] = []
      for (let index = 0; index < parts; index++) {
        const length = Math.min(backupPartBytes, size - index * backupPartBytes)
        const block = await extract(partPath(index), length)
        if (block.size !== length || value.parts[index] !== await backupChecksum(block)) throw new BackupError('format')
        blocks.push(block)
      }
      json = new Blob(blocks)
      value = await parseBackupJson(json)
    }

    const resources = new Map<string, Promise<Blob>>()
    const read: ArchiveResource = async (path, type = '', limit = maxBackupEntryBytes) => {
      if (path === backupManifestName || path.startsWith('manifest/')) throw new BackupError('format')
      // Several task templates may refer to the same asset. Extract and charge for it only once.
      if (!resources.has(path)) resources.set(path, extract(path, limit))
      const data = await resources.get(path)!
      if (data.size > limit) throw new BackupError('tooLarge')
      return type ? data.slice(0, data.size, type) : data
    }
    const contents = await decode(value, read)
    if (resources.size + 1 + parts !== entries.size) throw new BackupError('format')
    const details: ArchiveDetails = {
      version, encrypted, manifestBytes: json.size, needsMigration, parts, resources: resources.size,
      resourceBytes: total - entries.get(backupManifestName)!.uncompressedSize - (parts ? json.size : 0),
    }
    // Capture only verified bytes, never a path which another program could replace during review.
    const migration = needsMigration ? {
      json, resources: await Promise.all(Array.from(resources, async ([name, blob]): Promise<[string, Blob]> => [name, await blob])),
    } : undefined
    return { contents, details, migration }
  } catch (error) {
    if (error instanceof BackupError) throw error
    throw new BackupError('format')
  } finally {
    await zip.close()
  }
}
