const { spawn } = require('node:child_process')
const { createCipheriv, createHash, randomBytes, randomUUID } = require('node:crypto')
const { open, readFile, rename, unlink } = require('node:fs/promises')
const { join } = require('node:path')

const limit = 512 * 1024
const protection = 'NewWorld Windows credential migration v1'
const macService = 'com.littleboylinlin.newworld.migration'
const macProtection = 'NewWorld macOS credential migration v1'
const keyIdPattern = /^[0-9a-f-]{36}$/

function protectForWindows(bytes) {
  return new Promise((resolve, reject) => {
    const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.Security',
      '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
      `$context = [Text.Encoding]::UTF8.GetBytes('${protection}')`,
      'try {',
      '  $sealed = [Security.Cryptography.ProtectedData]::Protect($bytes, $context, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
      '  [Console]::Out.Write([Convert]::ToBase64String($sealed))',
      '} finally { [Array]::Clear($bytes, 0, $bytes.Length) }',
    ].join('\n')
    const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    })
    let encrypted = ''
    const timer = setTimeout(() => child.kill(), 15_000)
    child.stdout.on('data', (chunk) => {
      encrypted += chunk.toString('ascii')
      if (encrypted.length > limit * 2) child.kill()
    })
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('close', (code) => {
      clearTimeout(timer)
      const data = encrypted.trim()
      if (code === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data)) resolve(data)
      else reject(new Error('Windows credential protection failed.'))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(bytes.toString('base64'))
  })
}

const readJson = (path) => readFile(path, 'utf8').then(JSON.parse).catch(() => null)
const fingerprint = (ciphertext) => createHash('sha256').update(ciphertext).digest('hex')

async function savedCredentials(profile, appData, safeStorage) {
  const providers = await readJson(join(profile, 'NewWorld-ai-providers.json'))
  const backup = await readJson(join(appData, 'NewWorld-backup.json'))
  const models = Array.isArray(providers?.profiles)
    ? providers.profiles.flatMap((item) => typeof item?.credentialEntry?.encrypted === 'string' ? [item.credentialEntry.encrypted] : [])
    : []
  const backupPassword = backup?.encrypt === true && typeof backup.password === 'string' ? backup.password : null
  if ((!models.length && !backupPassword) || !safeStorage.isEncryptionAvailable()) return
  const input = (ciphertext) => {
    if (!ciphertext || ciphertext.length > limit) return
    try {
      const secret = safeStorage.decryptString(Buffer.from(ciphertext, 'base64'))
      if (secret) return { fingerprint: fingerprint(ciphertext), secret }
    } catch { /* The application can still export the library while its key store is locked. */ }
  }
  const sources = [...new Set(models)].slice(0, 128).map(input).filter(Boolean)
  const password = input(backupPassword)
  if (!sources.length && !password) return
  return { models: sources, backup: password ?? null }
}

async function writeProtected(path, envelope) {
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    const file = await open(temp, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify(envelope))
      await file.sync()
    } finally { await file.close() }
    await rename(temp, path)
  } finally { await unlink(temp).catch(() => {}) }
}

function keychain(args, input) {
  return new Promise((resolve) => {
    const child = spawn('/usr/bin/security', args, { stdio: [input ? 'pipe' : 'ignore', 'ignore', 'ignore'] })
    const timer = setTimeout(() => child.kill(), 15_000)
    child.once('error', () => { clearTimeout(timer); resolve(false) })
    child.once('close', (code) => { clearTimeout(timer); resolve(code === 0) })
    if (input) {
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    }
  })
}

async function exportMacCredentials(directory, credentials, bytes) {
  const source = fingerprint(JSON.stringify({
    models: credentials.models.map(({ fingerprint }) => fingerprint).sort(),
    backup: credentials.backup?.fingerprint,
  }))
  const target = join(directory, 'macos-credentials.json')
  const pending = join(directory, '.macos-credentials.pending.json')
  async function hasMatchingKey(envelope) {
    return envelope?.version === 1 && envelope.source === source && keyIdPattern.test(envelope.keyId)
      && typeof envelope.encrypted === 'string'
      && envelope.checksum === fingerprint(`${envelope.iv}:${envelope.encrypted}`)
      && await keychain(['find-generic-password', '-s', macService, '-a', envelope.keyId])
  }
  if (await hasMatchingKey(await readJson(target))) return
  if (await hasMatchingKey(await readJson(pending))) {
    await rename(pending, target)
    return
  }

  const keyId = randomUUID()
  const key = randomBytes(32)
  const nonce = randomBytes(12)
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(`${macProtection}:${keyId}`))
    const encrypted = Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]).toString('base64')
    const iv = nonce.toString('base64')
    await writeProtected(pending, { version: 1, keyId, source, iv, encrypted, checksum: fingerprint(`${iv}:${encrypted}`) })
    // The empty trust list leaves access to the login Keychain's normal authorization dialog.
    const command = `add-generic-password -s ${macService} -a ${keyId} -T "" -X ${key.toString('hex')}\n`
    if (!await keychain(['-q', '-i'], command)) throw new Error('macOS credential protection failed.')
    await rename(pending, target)
  } finally { key.fill(0) }
}

async function exportCredentials(directory, profile, appData, safeStorage) {
  if (!['win32', 'darwin'].includes(process.platform)) return
  const credentials = await savedCredentials(profile, appData, safeStorage)
  if (!credentials) return
  const bytes = Buffer.from(JSON.stringify(credentials))
  try {
    if (bytes.length > limit) throw new Error('The credential transfer is too large.')
    if (process.platform === 'darwin') await exportMacCredentials(directory, credentials, bytes)
    else await writeProtected(join(directory, 'windows-credentials.json'), { version: 1, encrypted: await protectForWindows(bytes) })
  } finally { bytes.fill(0) }
}

module.exports = { exportCredentials }
