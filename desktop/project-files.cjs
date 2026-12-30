// Project files are explicit imports/exports, never an alternate live database.
const { randomUUID, createHash } = require('node:crypto')
const { constants } = require('node:fs')
const fs = require('node:fs/promises')
const { basename, dirname, extname, isAbsolute, join, resolve } = require('node:path')
const maxBytes = 512 * 1024 * 1024
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

function projectPaths(argv, cwd = process.cwd()) {
  return argv.filter((arg) => typeof arg === 'string' && !arg.startsWith('-') && extname(arg).toLowerCase() === '.newworld')
    .map((arg) => isAbsolute(arg) ? arg : resolve(cwd, arg))
}
async function readProjectFile(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || extname(path).toLowerCase() !== '.newworld') throw new Error('Invalid project filename')
  // Read through a handle: a replaced path cannot bypass the size check.
  const handle = await fs.open(path, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || !stat.size || stat.size > maxBytes) throw new Error('Invalid project file size')
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!result.bytesRead) throw new Error('Project file changed while reading')
      offset += result.bytesRead
    }
    const after = await handle.stat()
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('Project file changed while reading')
    return { name: basename(path), bytes }
  } finally { await handle.close() }
}
const changed = () => Object.assign(new Error('Selected project changed'), { code: 'PROJECT_CHANGED' })
const identity = stat => [stat.dev, stat.ino].join(':')
const stamp = stat => [identity(stat), stat.birthtimeNs, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')

// Snapshot exactly the bytes the writer approves. Reject links and non-regular
// files before opening anything. A second full check runs just before rename.
async function selectedState(path, operations) {
  const info = await operations.lstat(path, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info) return null
  if (!info.isFile() || info.size > maxBytes) throw changed()
  const file = await operations.open(path, 'r')
  try {
    const expected = stamp(info)
    if (stamp(await file.stat({ bigint: true })) !== expected) throw changed()
    const hash = createHash('sha256')
    const size = Number(info.size)
    const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, size))
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, size - offset), offset)
      if (!bytesRead) throw changed()
      hash.update(chunk.subarray(0, bytesRead))
      offset += bytesRead
    }
    if (stamp(await operations.lstat(path, { bigint: true })) !== expected) throw changed()
    return { stamp: expected, digest: hash.digest('hex') }
  } finally { await file.close() }
}

// Save dialogs can be open in both the main and story windows. Serialize just
// the final compare-and-publish, without blocking a dialog or another export.
let publishing = Promise.resolve()
function publish(work) {
  const result = publishing.then(work)
  publishing = result.catch(() => {})
  return result
}

async function publishNew(temp, path, expected, operations) {
  try {
    await operations.link(temp, path)
  } catch (error) {
    if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(error.code)) throw error
    // Removable media may have no hard-link support. Still never clobber a file.
    await operations.copyFile(temp, path, constants.COPYFILE_EXCL)
    if ((await selectedState(path, operations))?.digest !== expected) throw new Error('Project write verification failed')
  }
}

async function saveProjectFile(path, input, operations = fs, confirm) {
  if (typeof path !== 'string' || !isAbsolute(path) || extname(path).toLowerCase() !== '.newworld'
    || !(input instanceof Uint8Array) || !input.byteLength || input.byteLength > maxBytes) throw new Error('Invalid project export')
  const before = await selectedState(path, operations)
  if (before !== null) {
    if (!confirm) throw new Error('Replacing an existing project requires confirmation')
    if (await confirm(path) !== true) return false
  }
  const bytes = Buffer.from(input)
  const temp = join(dirname(path), `.newworld-${randomUUID()}.partial`)
  let handle, owned
  try {
    handle = await operations.open(temp, 'wx', 0o600)
    owned = identity(await handle.stat({ bigint: true }))
    await handle.writeFile(bytes)
    await handle.sync()
    await handle.close(); handle = undefined
    const expected = digest(bytes)
    const staged = await selectedState(temp, operations)
    if (!staged || staged.digest !== expected) throw new Error('Project write verification failed')
    await publish(async () => {
      const info = await operations.lstat(temp, { bigint: true })
      if (identity(info) !== owned || stamp(info) !== staged.stamp) throw changed()
      if (before === null) return publishNew(temp, path, expected, operations)
      const current = await selectedState(path, operations).catch(() => null)
      if (!current || current.stamp !== before.stamp || current.digest !== before.digest) throw changed()
      await operations.rename(temp, path)
    })
    return true
  } catch (error) {
    if (error.code === 'EEXIST') throw changed()
    throw error
  } finally {
    await handle?.close().catch(() => {})
    if (owned && await operations.lstat(temp, { bigint: true }).then(identity).catch(() => null) === owned) {
      await operations.rm(temp, { force: true }).catch(() => {})
    }
  }
}
module.exports = { projectPaths, readProjectFile, saveProjectFile, maxBytes }
