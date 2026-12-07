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

export async function writeFile<T>(id: string, bytes: Uint8Array, finish: string): Promise<T> {
  try {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, bytes.length)
      const blocks: string[] = []
      for (let start = offset; start < end; start += 8192) {
        blocks.push(String.fromCharCode(...bytes.subarray(start, Math.min(start + 8192, end))))
      }
      await call('fileWrite', id, btoa(blocks.join('')))
    }
    return await call<T>(finish, id)
  } finally {
    await call('fileCancel', id).catch(() => {})
  }
}
