import { createRequire } from 'node:module'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

const require = createRequire(import.meta.url)
const backups = require('../desktop/backup.cjs')

const dirs = []
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'nw-backup-'))
  dirs.push(dir)
  return dir
}

test.afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('备份设置默认每天自动备份到「文稿」下的文件夹，损坏的设置回到默认', () => {
  const appData = sandbox()
  const config = backups.readConfig(appData)
  expect(config).toEqual({
    frequency: 'daily', folder: null, encrypt: false, password: null, lastAutomatic: null,
    retention: { 'auto-backup': 10, 'before-restore': 10 },
  })
  expect(backups.folderOf(config, 'C:/Users/Elah/Documents')).toBe(join('C:/Users/Elah/Documents', 'New World Backups'))
  backups.writeConfig(appData, { ...config, frequency: 'weekly', folder: '/books/backups', lastAutomatic: 5 })
  expect(backups.readConfig(appData)).toMatchObject({ frequency: 'weekly', folder: '/books/backups', lastAutomatic: 5 })
  // Encryption without a saved password is treated as off.
  writeFileSync(backups.configFile(appData), '{"frequency":"hourly","encrypt":true,"retention":{"auto-backup":0,"before-restore":null}}')
  expect(backups.readConfig(appData)).toMatchObject({ frequency: 'daily', encrypt: false, retention: { 'auto-backup': 10, 'before-restore': null } })
  writeFileSync(backups.configFile(appData), 'not json')
  expect(backups.readConfig(appData).frequency).toBe('daily')
})

test('按频率判断是否该自动备份', () => {
  const day = 24 * 60 * 60 * 1000
  const now = 100 * day
  expect(backups.due({ frequency: 'off', lastAutomatic: null }, now)).toBe(false)
  expect(backups.due({ frequency: 'daily', lastAutomatic: null }, now)).toBe(true)
  expect(backups.due({ frequency: 'daily', lastAutomatic: now - day + 1 }, now)).toBe(false)
  expect(backups.due({ frequency: 'daily', lastAutomatic: now - day }, now)).toBe(true)
  expect(backups.due({ frequency: 'weekly', lastAutomatic: now - 6 * day }, now)).toBe(false)
  expect(backups.due({ frequency: 'weekly', lastAutomatic: now - 7 * day }, now)).toBe(true)
})

const backupFile = (kind, day) => `New-World-${kind}-2026-11-${String(day).padStart(2, '0')}-090000.zip`

test('只写入规范命名的备份，确认清理只删除同类且最旧的普通备份文件', () => {
  const folder = join(sandbox(), 'nested', 'backups')
  expect(() => backups.saveBackup(folder, '../evil.zip', Buffer.from('x'))).toThrow()
  expect(() => backups.saveBackup(folder, 'notes.txt', Buffer.from('x'))).toThrow()
  const manual = backups.saveBackup(folder, 'New-World-backup-2026-11-13-114000.zip', Buffer.from('PK'))
  expect(readFileSync(manual, 'utf8')).toBe('PK')
  backups.saveBackup(folder, 'New-World-before-restore-2026-11-13-114500.zip', Buffer.from('PK'))
  for (let day = 1; day <= 12; day++) {
    backups.saveBackup(folder, backupFile('auto-backup', day), Buffer.from('PK'))
  }
  mkdirSync(join(folder, backupFile('auto-backup', 14)))
  writeFileSync(join(folder, 'notes.zip'), 'notes')
  writeFileSync(join(folder, 'New-World-auto-backup-2026-99-99-999999.zip'), 'notes')
  const plan = backups.retentionPlan(folder, 'auto-backup', 10)
  expect(plan.files).toEqual([1, 2].map((day) => backupFile('auto-backup', day)))
  expect(backups.pruneConfirmed(folder, 'auto-backup', 10, 'invalid')).toBe(false)
  expect(readdirSync(folder)).toContain(backupFile('auto-backup', 1))
  expect(backups.pruneConfirmed(folder, 'auto-backup', 10, plan.token)).toBe(true)
  const left = readdirSync(folder)
  expect(backups.excessBackups(folder, 'auto-backup', 10)).toEqual([])
  expect(left).toContain('New-World-backup-2026-11-13-114000.zip')
  expect(left).toContain('New-World-before-restore-2026-11-13-114500.zip')
  expect(left).toContain(backupFile('auto-backup', 14))
  expect(left).toContain('notes.zip')
  expect(left).toContain('New-World-auto-backup-2026-99-99-999999.zip')
  expect(left.some((name) => name.endsWith('.partial'))).toBe(false)
})

for (const limit of [5, 10, 20, null]) test(`自动备份和恢复前备份各自保留最新的 ${limit ?? '全部'} 份`, () => {
  const appData = sandbox(), folder = join(appData, 'backups')
  const retention = { 'auto-backup': limit, 'before-restore': limit }
  for (let day = 1; day <= 22; day++) {
    for (const kind of ['auto-backup', 'before-restore', 'backup']) {
      const name = backupFile(kind, day)
      backups.saveBackup(folder, name, Buffer.from('PK'), retention, (oldest, digest) =>
        backups.recordCheckedBackup(appData, folder, name, oldest, digest))
    }
  }
  const files = readdirSync(folder).sort()
  for (const kind of ['auto-backup', 'before-restore', 'backup']) {
    const keep = kind === 'backup' ? 22 : limit ?? 22
    expect(files.filter((name) => backups.backupKind(name) === kind))
      .toEqual(Array.from({ length: keep }, (_, index) => backupFile(kind, 23 - keep + index)))
  }
})

test('升级遗留的超额备份等手动确认，过期清单不能删除新文件', () => {
  const folder = sandbox()
  const kind = 'before-restore'
  for (let day = 1; day <= 11; day++) backups.saveBackup(folder, backupFile(kind, day), Buffer.from('PK'))
  const old = backups.retentionPlan(folder, kind, 10)
  expect(old.files).toEqual([backupFile(kind, 1)])
  backups.saveBackup(folder, backupFile(kind, 12), Buffer.from('PK'), { [kind]: 10 })
  expect(readdirSync(folder)).toHaveLength(12)
  expect(backups.pruneConfirmed(folder, kind, 10, old.token)).toBe(false)
  const now = backups.retentionPlan(folder, kind, 10)
  expect(now.files).toEqual([1, 2].map((day) => backupFile(kind, day)))
  expect(backups.pruneConfirmed(folder, kind, 10, now.token)).toBe(true)
  expect(readdirSync(folder)).toHaveLength(10)
})

test('同一秒内的备份、残留临时文件及外部同名文件均不会被覆盖', () => {
  const folder = sandbox()
  const name = backupFile('auto-backup', 10)
  const path = join(folder, name)
  writeFileSync(path, 'external-archive')
  writeFileSync(path + '.partial', 'external-partial')
  expect(() => backups.saveBackup(folder, name, Buffer.from('other'))).toThrow()
  expect(readFileSync(path, 'utf8')).toBe('external-archive')
  expect(readFileSync(path + '.partial', 'utf8')).toBe('external-partial')
})

test('回拨时钟不会清理刚写入的恢复前备份，记录状态失败不会轮换旧包', () => {
  const folder = sandbox()
  const kind = 'before-restore'
  const retention = { [kind]: 5 }
  for (let day = 5; day < 10; day++) backups.saveBackup(folder, backupFile(kind, day), Buffer.from('older-' + day))
  const saved = backups.saveBackup(folder, backupFile(kind, 1), Buffer.from('safety'), retention)
  expect(readFileSync(saved, 'utf8')).toBe('safety')
  expect(readdirSync(folder)).toHaveLength(6)
  rmSync(saved)
  expect(() => backups.saveBackup(folder, backupFile(kind, 10), Buffer.from('new'), retention, () => {
    throw new Error('settings-write-failed')
  })).toThrow('settings-write-failed')
  expect(readFileSync(join(folder, backupFile(kind, 5)), 'utf8')).toBe('older-5')
  expect(readdirSync(folder).filter(name => name.endsWith('.partial'))).toEqual([])
})

for (const mode of ['verified', 'unknown', 'modified', 'missing-journal', 'only-good']) {
  test(`自动轮换只认当前配置验证过且未被外部修改的副本 · ${mode}`, () => {
    const root = sandbox(), folder = join(root, 'backups')
    const kind = 'auto-backup'
    const retention = { [kind]: 5 }
    for (let day = 1; day <= 6; day++) {
      const name = backupFile(kind, day)
      const acknowledged = !(mode === 'unknown' && day === 1 || mode === 'only-good' && day > 1 && day < 6)
      backups.saveBackup(folder, name, Buffer.from('checked ' + day), retention, (oldest, digest) =>
        acknowledged && backups.recordCheckedBackup(root, folder, name, oldest, digest))
      if (day === 5 && mode === 'modified') writeFileSync(join(folder, backupFile(kind, 1)), 'external-replacement')
      if (day === 5 && mode === 'missing-journal') rmSync(join(root, 'NewWorld-electron-backup-receipts.json'))
    }
    const contents = readdirSync(folder)
    expect(contents.includes(backupFile(kind, 1))).toBe(mode !== 'verified')
    expect(readFileSync(join(folder, backupFile(kind, 6)), 'utf8')).toBe('checked 6')
    if (mode === 'modified') expect(readFileSync(join(folder, backupFile(kind, 1)), 'utf8')).toBe('external-replacement')
  })
}

for (const mode of ['changed-oldest', 'changed-other', 'stamp-only', 'raw']) {
  test(`自动清理前必须能按字节确认待删除和留存的两份旧备份 · ${mode}`, () => {
    const root = sandbox(), folder = join(root, 'backups'), kind = 'auto-backup'
    const journal = join(root, 'NewWorld-electron-backup-receipts.json')
    writeFileSync(journal + '.partial', 'pre-existing temporary file')
    const retention = { [kind]: 5 }
    const write = day => {
      const name = backupFile(kind, day)
      const checked = mode === 'raw' ? undefined
        : (oldest, digest) => backups.recordCheckedBackup(root, folder, name, oldest, digest)
      backups.saveBackup(folder, name, Buffer.from('checked ' + day), retention, checked)
    }
    for (let i = 1; i <= 5; i++) write(i)
    if (mode !== 'raw') {
      const receipts = JSON.parse(readFileSync(journal, 'utf8'))
      for (const [i, row] of receipts.entries.entries()) {
        if (mode === 'stamp-only') { row.length = 2; continue }
        if ((i === 0) !== (mode === 'changed-oldest')) continue
        // Simulate a volume on which an in-place replacement is indistinguishable
        // by file identity, timestamp and size. The verified bytes stay on record.
        const file = join(folder, row[0])
        writeFileSync(file, 'CHANGED ' + (i + 1))
        const stat = lstatSync(file)
        row[1] = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]
      }
      writeFileSync(journal, JSON.stringify(receipts))
    }
    const before = readdirSync(folder).map(name => [name, readFileSync(join(folder, name))])
    write(6)
    for (const [name, bytes] of before) expect(readFileSync(join(folder, name))).toEqual(bytes)
    expect(readFileSync(journal + '.partial', 'utf8')).toBe('pre-existing temporary file')
    expect(readFileSync(join(folder, backupFile(kind, 6)), 'utf8')).toBe('checked 6')
  })
}

test('桌面备份执行前区分全新配置与不可读、加密凭据缺失或内容异常的设置', () => {
  const root = sandbox()
  const checked = () => backups.readConfig(root, { requireValid: true })
  expect(checked()).toEqual(backups.readConfig(root))
  const path = backups.configFile(root)
  for (const raw of ['{', 'null', '[]', '{"encrypt":true}', '{"encrypt":true,"password":""}',
    '{"encrypt":"yes","password":"stored"}', '{"encrypt":false,"password":"ciphertext"}',
    '{"frequency":"unknown"}', '{"folder":123}']) {
    writeFileSync(path, raw)
    expect(checked).toThrow()
    expect(readFileSync(path, 'utf8')).toBe(raw)
  }
  for (const value of [{ frequency: 'off' }, { encrypt: false, password: null }, { encrypt: true, password: 'sealed' }]) {
    writeFileSync(path, JSON.stringify(value))
    expect(checked()).toMatchObject(value)
  }
})

for (const kind of ['auto-backup', 'before-restore']) {
  test('保留中的副本被替换后不能继续按旧确认删除最后一份好稿 · ' + kind, () => {
    const folder = sandbox()
    const oldest = backupFile(kind, 1)
    for (let day = 1; day <= 6; day++) writeFileSync(join(folder, backupFile(kind, day)), 'good-' + day)
    const plan = backups.retentionPlan(folder, kind, 5)
    expect(plan.files).toEqual([oldest])
    for (let day = 2; day <= 6; day++) writeFileSync(join(folder, backupFile(kind, day)), 'truncated')
    expect(backups.retentionPlan(folder, kind, 5).files).toEqual([oldest])
    expect(backups.pruneConfirmed(folder, kind, 5, plan.token)).toBe(false)
    expect(readFileSync(join(folder, oldest), 'utf8')).toBe('good-1')
    expect(readdirSync(folder)).toHaveLength(6)
  })
}

test('桌面写入校验绑定目标目录、保护状态、密码引用和保留上限，不暴露密码引用', () => {
  const folder = sandbox()
  const original = { frequency: 'daily', encrypt: true, password: 'sealed-synthetic', retention: { 'auto-backup': 5 }, lastAutomatic: null }
  const token = backups.writeToken(folder, original)
  expect(token).toMatch(/^[a-f0-9]{64}$/)
  expect(token).not.toContain('synthetic')
  expect(backups.writeToken(folder, { ...original })).toBe(token)
  expect(backups.writeToken(join(folder, 'other'), original)).not.toBe(token)
  for (const patch of [{ password: 'another-sealed-value' }, { encrypt: false, password: null }, { frequency: 'off' },
    { retention: { 'auto-backup': 10 } }, { lastAutomatic: 1 }]) {
    expect(backups.writeToken(folder, { ...original, ...patch })).not.toBe(token)
  }
})

for (const kind of ['auto-backup', 'before-restore']) {
  test(`选为恢复输入的 ${kind} 不参与进程内轮换，即使换库随后中止`, () => {
    const root = sandbox(), folder = join(root, 'backups')
    const save = day => {
      const name = backupFile(kind, day)
      backups.saveBackup(folder, name, Buffer.from('edition-' + day), { [kind]: 5 },
        (oldest, digest) => backups.recordCheckedBackup(root, folder, name, oldest, digest))
    }
    for (let day = 1; day <= 5; day++) save(day)
    const source = join(folder, backupFile(kind, 1))
    const selected = readFileSync(source)
    backups.protectRestoreSource(lstatSync(source))
    // A second choice must not remove the protection for the earlier file.
    backups.protectRestoreSource(lstatSync(join(folder, backupFile(kind, 2))))
    save(6)
    expect(readFileSync(source)).toEqual(selected)
    expect(readdirSync(folder)).toHaveLength(6)
    const review = backups.retentionPlan(folder, kind, 5)
    expect(review.files).toEqual([backupFile(kind, 1)])
    expect(backups.pruneConfirmed(folder, kind, 5, review.token)).toBe(true)
  })
}

test('确认用过的备份设置消失后，不能以全新库的每日明文计划继续', () => {
  for (const config of [{ frequency: 'off' }, { encrypt: true, password: 'test-sealed-reference' }]) {
    const root = sandbox()
    const path = backups.configFile(root)
    const checked = () => backups.readConfig(root, { requireValid: true })
    expect(checked().frequency).toBe('daily')
    writeFileSync(path, JSON.stringify(config))
    expect(checked()).toMatchObject(config)
    rmSync(path)
    expect(checked).toThrow()
    for (const file of readdirSync(root)) expect(readFileSync(join(root, file), 'utf8')).not.toContain('test-sealed-reference')
    writeFileSync(path, JSON.stringify(config))
    expect(checked()).toMatchObject(config)
  }
})
