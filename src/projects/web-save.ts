export async function matchesProjectFile(
  handle: FileSystemFileHandle, selected: File, expected: string, bytesKey: (file: File) => Promise<string>,
) {
  const sameMetadata = async () => {
    const file = await handle.getFile().catch(() => null)
    return file && file.size === selected.size && file.lastModified === selected.lastModified ? file : null
  }
  const current = await sameMetadata()
  if (!current || await bytesKey(current).catch(() => null) !== expected) return false
  // Hashing a large snapshot can outlive a change made by another app. Reopen
  // the handle immediately after hashing to catch a new size, mtime or deletion.
  return (await sameMetadata()) !== null
}

export async function writeProjectFile(handle: FileSystemFileHandle, blob: Blob, checkDestination: () => Promise<void>) {
  const write = async () => {
    // Check the consented bytes before requesting a writer and again
    // before closing the staged stream. Never retry a write automatically.
    await checkDestination()
    const options = { keepExistingData: false, mode: 'exclusive' } as const
    const stream = await handle.createWritable(options)
    try {
      await stream.write(blob)
      await checkDestination()
      await stream.close()
    } catch (error) {
      await stream.abort().catch(() => {})
      throw error
    }
  }
  // Older browsers silently ignore createWritable's exclusive mode. Handles
  // have no portable path, so serialize the final checks and commit across
  // same-origin tabs. Picking, consent and archive generation stay outside.
  return navigator.locks ? navigator.locks.request('new-world-project-write', write) : write()
}
