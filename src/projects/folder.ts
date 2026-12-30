import { openDatabase, resultOf } from '../library'
import { projectManifest, readProject } from './archive'
import { limits, ProjectError } from './model'
import type { ProjectManifest, ProjectRoot } from './model'
import { collectProject } from './store'
import { fileIdentity, sha256 } from '../file-check'

export interface FolderProject {
  name: string
  bytesKey: string
  recordsKey: string
  root: ProjectRoot
  title: string
  createdAt: number
  chapters: number
  revisionRange: [number, number] | null
  local: 'absent' | 'same' | 'different' | 'unknown'
  duplicates: boolean
  variants: boolean
  changed?: boolean
}
export type FolderEntry = FolderProject | { name: string; error: ProjectError | null }

const workKey = (root: ProjectRoot) => root.library + '/' + root.id

// Identity of the complete file (including ZIP metadata). Hash in bounded slices
// to avoid materializing a second, potentially 512 MiB, copy in the JS heap.
export async function folderBytesKey(file: File) {
  if (file.size > limits.archive) throw new ProjectError('limit')
  return fileIdentity(file)
}

// Separately compare validated data. Two exports may have different timestamps,
// compression and ZIP ordering even when every record and asset is identical.
async function recordsKey(manifest: ProjectManifest) {
  const rows = [...manifest.resources].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .map(({ path, bytes, sha256, kind, mediaType }) => [path, bytes, sha256, kind, mediaType])
  return sha256(new Blob([JSON.stringify([manifest.schemaVersion, workKey(manifest.root), rows])]))
}

async function describe(file: File) {
  const { data, manifest } = await readProject(file)
  const { root, createdAt } = manifest
  const title = data.books.find((book) => book.id === root.id)!.title
  const range: [number, number] = [Infinity, -Infinity]
  for (const chapter of data.chapters) {
    range[0] = Math.min(range[0], chapter.revision)
    range[1] = Math.max(range[1], chapter.revision)
  }
  return {
    title, root, createdAt, recordsKey: await recordsKey(manifest), chapters: data.chapters.length,
    revisionRange: data.chapters.length ? range : null,
  }
}

/** No automatic adoption, regardless of enumeration order or whether the library is empty. */
export async function inspectDirectory(
  handle: FileSystemDirectoryHandle,
  signal: AbortSignal,
  progress: (checked: number) => void,
): Promise<FolderEntry[]> {
  const db = await openDatabase()
  const books = await resultOf(db.transaction('books').objectStore('books').getAllKeys())
  const known = new Set(books.map((key) => (key as IDBValidKey[]).join('/')))
  const local = new Map<string, string | null>()
  const groups = new Map<string, Map<string, number>>()
  const entries: FolderEntry[] = []
  // Process one archive at a time and keep only small summaries in the results.
  for await (const entry of handle.values()) {
    signal.throwIfAborted()
    if (entry.kind !== 'file' || !/\.newworld$/i.test(entry.name)) continue
    try {
      const file = await entry.getFile()
      const info = await describe(file)
      signal.throwIfAborted()
      const bytesKey = await folderBytesKey(file)
      const key = workKey(info.root)
      if (known.has(key) && !local.has(key)) {
        try {
          const manifest = await projectManifest(await collectProject(info.root), info.root)
          local.set(key, await recordsKey(manifest))
        } catch {
          // A local read or export failure cannot invalidate the external project.
          local.set(key, null)
        }
      }
      const current = local.get(key)
      const revisions = groups.get(key) ?? new Map<string, number>()
      revisions.set(info.recordsKey, (revisions.get(info.recordsKey) ?? 0) + 1)
      groups.set(key, revisions)
      entries.push({
        name: entry.name, ...info, bytesKey,
        local: current === undefined ? 'absent' : current === null ? 'unknown' : current === info.recordsKey ? 'same' : 'different',
        duplicates: false, variants: false,
      })
    } catch (error) {
      signal.throwIfAborted()
      entries.push({ name: entry.name, error: error instanceof ProjectError ? error : null })
    }
    progress(entries.length)
  }
  // Mark every copy symmetrically. Filenames, revision numbers and dates cannot
  // determine ownership or a winning branch.
  for (const entry of entries) {
    if ('error' in entry) continue
    const revisions = groups.get(workKey(entry.root))!
    entry.duplicates = revisions.get(entry.recordsKey)! > 1
    entry.variants = revisions.size > 1
  }
  const group = (item: FolderEntry) => 'root' in item ? workKey(item.root) : '~'
  return entries.sort((a, b) => group(a).localeCompare(group(b)) || a.name.localeCompare(b.name))
}
