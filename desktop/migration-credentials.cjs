const { spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { open, readFile, rename, unlink } = require('node:fs/promises')
const { join } = require('node:path')

const limit = 512 * 1024
const protection = 'NewWorld Windows credential migration v1'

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

async function exportWindowsCredentials(directory, profile, appData, safeStorage) {
  if (process.platform !== 'win32' || !safeStorage.isEncryptionAvailable()) return
  const providers = await readJson(join(profile, 'NewWorld-ai-providers.json'))
  const backup = await readJson(join(appData, 'NewWorld-backup.json'))
  const models = Array.isArray(providers?.profiles)
    ? providers.profiles.flatMap((item) => typeof item?.credentialEntry?.encrypted === 'string' ? [item.credentialEntry.encrypted] : [])
    : []
  const backupPassword = backup?.encrypt === true && typeof backup.password === 'string' ? backup.password : null
  if (!models.length && !backupPassword) return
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
  const protectedBytes = Buffer.from(JSON.stringify({ models: sources, backup: password ?? null }))
  if (protectedBytes.length > limit) {
    protectedBytes.fill(0)
    throw new Error('The Windows credential transfer is too large.')
  }
  let encrypted
  try { encrypted = await protectForWindows(protectedBytes) } finally { protectedBytes.fill(0) }
  const path = join(directory, 'windows-credentials.json')
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    const file = await open(temp, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify({ version: 1, encrypted }))
      await file.sync()
    } finally { await file.close() }
    await rename(temp, path)
  } finally { await unlink(temp).catch(() => {}) }
}

module.exports = { exportWindowsCredentials }
