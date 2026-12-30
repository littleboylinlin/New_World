import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const { mkdtemp, readFile, readdir, rm, writeFile } = fs
const approve = async () => true
const require = createRequire(import.meta.url)
const { projectPaths, readProjectFile, saveProjectFile, maxBytes } = require('../../desktop/project-files.cjs')

test('project CLI paths preserve Unicode, relative paths and spaces, ignore switches', () => {
  assert.deepEqual(projectPaths(['app', '--quick-note', '--evil.newworld', '中文 空格.NEWWorld', '/tmp/readme.txt'], '/tmp'), [resolve('/tmp/中文 空格.NEWWorld')])
})

test('project writes are atomic, verified, Unicode-safe; failures leave the old file intact and no partial', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nw-project-'))
  const path = join(directory, '中文 ✦ 稿件.newworld')
  try {
    await saveProjectFile(path, Buffer.from('PK first'))
    assert.equal((await readProjectFile(path)).name, '中文 ✦ 稿件.newworld')
    assert.equal((await readProjectFile(path)).bytes.toString(), 'PK first')
    await assert.rejects(saveProjectFile(path, Buffer.from('PK replacement'), { ...fs, rename: async () => { throw new Error('disk failure') } }, approve), /disk failure/)
    assert.equal((await readFile(path)).toString(), 'PK first')
    assert.deepEqual(await readdir(directory), ['中文 ✦ 稿件.newworld'])
    const corrupt = { ...fs, open: async (...args) => {
      const handle = await fs.open(...args)
      if (args[1] === 'wx') handle.writeFile = () => handle.write(Buffer.from('corrupt write'))
      return handle
    } }
    await assert.rejects(saveProjectFile(path, Buffer.from('PK bad'), corrupt, approve), /verification/)
    assert.equal((await readFile(path)).toString(), 'PK first')
    assert.equal(await saveProjectFile(path, Buffer.from('PK complete'), fs, approve), true)
    assert.equal((await readFile(path)).toString(), 'PK complete')
    const big = join(directory, 'huge.newworld')
    const handle = await fs.open(big, 'w'); await handle.truncate(maxBytes + 1); await handle.close()
    await assert.rejects(readProjectFile(big), /size/)
    await assert.rejects(readProjectFile(directory), /filename/)
    await assert.rejects(readProjectFile('relative.newworld'), /filename/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('no implicit destination changes, no replace without explicit consent or after cancellation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nw-project-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'unsaved.newworld')
  const original = Buffer.from([0, 0xff, 0x81])
  const next = Buffer.from('PK new')
  await writeFile(path, original)
  await assert.rejects(saveProjectFile(join(directory, 'unsaved'), next, fs, approve), /Invalid project/)
  await assert.rejects(saveProjectFile(path, next), /confirmation/)
  const result = await saveProjectFile(path, next, fs, async chosen => {
    assert.equal(chosen, path)
    assert.deepEqual(await readFile(path), original)
    return false
  })
  assert.equal(result, false)
  assert.deepEqual(await readFile(path), original)
  assert.deepEqual(await readdir(directory), ['unsaved.newworld'])
})

test('project export does not replace files that appear during staging, including exclusive copy fallback', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nw-project-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const original = Buffer.from([0xde, 0xad, 0xfe, 0xff])
  const next = Buffer.from('PK new')
  for (const fallback of [false, true]) {
    const path = join(directory, String(fallback) + '.newworld')
    const ops = { ...fs, link: async (from, destination) => {
      assert.equal(destination, path)
      await writeFile(path, original)
      if (fallback) throw Object.assign(new Error('no links'), { code: 'ENOTSUP' })
      return fs.link(from, destination)
    } }
    await assert.rejects(saveProjectFile(path, next, ops), { code: 'PROJECT_CHANGED' })
    assert.deepEqual(await readFile(path), original)
  }
  assert.deepEqual((await readdir(directory)).sort(), ['false.newworld', 'true.newworld'])
})

test('recheck selected bytes after consent and refuse stale or simultaneous replacements', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nw-project-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'fork.newworld')
  await writeFile(path, 'before')
  await assert.rejects(saveProjectFile(path, Buffer.from('export'), fs, async chosen => {
    await writeFile(chosen, 'edited')
    return true
  }), { code: 'PROJECT_CHANGED' })
  assert.equal(await readFile(path, 'utf8'), 'edited')
  // Both writers consent to the identical starting revision. Only one can publish it.
  const gate = Promise.withResolvers()
  let readers = 0
  const together = async () => {
    if (++readers === 2) gate.resolve()
    await gate.promise
    return true
  }
  const result = await Promise.allSettled(['first', 'second'].map(text => saveProjectFile(path, Buffer.from(text), fs, together)))
  assert.equal(result.filter(item => item.status === 'fulfilled' && item.value === true).length, 1)
  assert.equal(result.filter(item => item.status === 'rejected' && item.reason.code === 'PROJECT_CHANGED').length, 1)
  assert.equal(await readFile(path, 'utf8'), result[0].status === 'fulfilled' ? 'first' : 'second')
  assert.deepEqual(await readdir(directory), ['fork.newworld'])
})

test('new files on a volume without hard links use verified, exclusive copy and leave no temporary file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nw-project-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, '写作.newworld')
  const ops = { ...fs, link: async () => { throw Object.assign(new Error('links unavailable'), { code: 'EPERM' }) } }
  assert.equal(await saveProjectFile(path, Buffer.from('PK complete'), ops), true)
  assert.equal(await readFile(path, 'utf8'), 'PK complete')
  assert.deepEqual(await readdir(directory), ['写作.newworld'])
})

test('a colliding temporary filename and an existing symlink are not ours to remove', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nw-project-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'target.newworld')
  let foreign
  const ops = { ...fs, open: async (...args) => {
    if (args[1] === 'wx') {
      foreign = args[0]
      await writeFile(foreign, 'keep')
    }
    return fs.open(...args)
  } }
  await assert.rejects(saveProjectFile(path, Buffer.from('PK'), ops), { code: 'PROJECT_CHANGED' })
  assert.equal(await readFile(foreign, 'utf8'), 'keep')
  if (process.platform !== 'win32') {
    await fs.symlink(foreign, path)
    await assert.rejects(saveProjectFile(path, Buffer.from('PK'), fs, approve), { code: 'PROJECT_CHANGED' })
    assert.equal((await fs.lstat(path)).isSymbolicLink(), true)
    assert.equal(await readFile(path, 'utf8'), 'keep')
  }
})

test('same-size replacements are rejected even on media with unchanged file timestamps', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nw-project-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'untouched.newworld')
  await writeFile(path, 'before')
  const original = await fs.lstat(path, { bigint: true })
  const ops = {
    ...fs,
    lstat: async (name, ...args) => name === path ? original : fs.lstat(name, ...args),
    open: async (name, ...args) => {
      const handle = await fs.open(name, ...args)
      if (name === path) handle.stat = async () => original
      return handle
    },
  }
  await assert.rejects(saveProjectFile(path, Buffer.from('new'), ops, async selected => {
    await writeFile(selected, 'edited')
    return true
  }), { code: 'PROJECT_CHANGED' })
  assert.equal(await readFile(path, 'utf8'), 'edited')
  assert.deepEqual(await readdir(directory), ['untouched.newworld'])
})
