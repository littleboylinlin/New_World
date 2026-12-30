/** SHA-256 of one bounded resource or block, rendered in lower-case hex. */
export async function sha256(blob: Blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

/** Compare entire files (ZIP metadata included) without a second archive-size
 * allocation. NW1 uses the digest of the ordered 4 MiB block digests in hex.
 * This is a local file comparison code, not the single SHA-256 of the file. */
export async function fileIdentity(file: Blob) {
  const chunks: string[] = []
  const step = 4 * 1024 * 1024
  for (let offset = 0; offset < file.size; offset += step) {
    chunks.push(await sha256(file.slice(offset, offset + step)))
  }
  return sha256(new Blob(chunks))
}
