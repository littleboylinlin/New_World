import { call } from './tauri'

interface IncomingFile {
  id: string
  name: string
  size: number
}

const chunkSize = 256 * 1024

export async function readFile(descriptor: IncomingFile | null) {
  if (!descriptor) return null
  const { id, name, size } = descriptor
  try {
    const bytes = new Uint8Array(size)
    for (let offset = 0; offset < size;) {
      const chunk = atob(await call<string>('fileRead', id))
      if (!chunk.length || chunk.length > size - offset) throw new Error('Invalid file transfer length')
      for (let index = 0; index < chunk.length; index += 1) bytes[offset++] = chunk.charCodeAt(index)
    }
    return { name, bytes }
  } finally {
    await call('fileCancel', id).catch(() => {})
  }
}

export async function writeFile<T>(id: string, contents: Uint8Array | Blob, finish: string, ...args: unknown[]): Promise<T> {
  try {
    const size = contents instanceof Blob ? contents.size : contents.length
    for (let offset = 0; offset < size; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, size)
      const bytes = contents instanceof Blob
        ? new Uint8Array(await contents.slice(offset, end).arrayBuffer()) : contents.subarray(offset, end)
      const blocks: string[] = []
      for (let start = 0; start < bytes.length; start += 8192) {
        blocks.push(String.fromCharCode(...bytes.subarray(start, start + 8192)))
      }
      await call('fileWrite', id, btoa(blocks.join('')))
    }
    return await call<T>(finish, id, ...args)
  } finally {
    await call('fileCancel', id).catch(() => {})
  }
}
