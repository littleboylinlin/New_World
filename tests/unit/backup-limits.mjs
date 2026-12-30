import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  BackupBudget, encodeManifest, exceedsJsonBudget, maxBackupManifestBytes, maxBackupEntryBytes,
  maxBackupZipEntries, maxBackupTotalUncompressedBytes,
} from '../../src/backup-limits.ts'

test('备份写入与解压共用精确字节、数量和路径上限', () => {
  for (const diff of [-1, 0, 1]) {
    const expected = diff > 0 ? 'tooLarge' : undefined
    assert.equal(new BackupBudget().add('manifest', maxBackupManifestBytes + diff, maxBackupManifestBytes), expected)
    assert.equal(new BackupBudget().add('blob', maxBackupEntryBytes + diff), expected)
    const total = new BackupBudget()
    for (let i = 0; i < maxBackupTotalUncompressedBytes / maxBackupEntryBytes - 1; i++)
      assert.equal(total.add(String(i), maxBackupEntryBytes), undefined)
    assert.equal(total.add('a', 1), undefined)
    assert.equal(total.add('b', maxBackupEntryBytes - 1 + diff), expected)
  }
  const many = new BackupBudget()
  for (let i = 0; i < maxBackupZipEntries; i++) assert.equal(many.add(String(i), 0), undefined)
  assert.equal(many.add('extra', 0), 'tooLarge')
  for (const path of ['', '../id', 'a/../b', '/absolute', 'a\\b', 'a\0b', 'a//b']) {
    assert.equal(new BackupBudget().add(path, 1), 'format')
  }
  assert.equal(new BackupBudget().add('files/', 0, 256, true), undefined)
  assert.equal(new BackupBudget().add('files/', 1, 256, true), 'format')
  assert.equal(new BackupBudget().add('../files/', 0, 256, true), 'format')
  const duplicate = new BackupBudget()
  assert.equal(duplicate.add('valid', 12), undefined)
  assert.equal(duplicate.add('valid', 12), 'format')
})

test('清单按 UTF-8 字节限制，分批序列化与旧 JSON 逐字节相同', async () => {
  const obj = { a: 1, ignored: undefined, books: ['a"b', undefined, { title: '岸🚤'.repeat(400000) }, null], other: [], last: true }
  const json = JSON.stringify(obj), bytes = Buffer.byteLength(json)
  assert.equal(encodeManifest(obj, bytes - 1), undefined)
  for (const n of [bytes, bytes + 1]) assert.equal(await encodeManifest(obj, n).text(), json)
})

test('清单的引号、转义、长段落和外层空白不误占嵌套预算，深度仍止于 128', () => {
  const wrap = (text, depth) => '['.repeat(depth) + text + ']'.repeat(depth)
  const prose = '正文🗺️,{}[]'.repeat(1_500)
  const padding = ' \t\r\n'.repeat(4096)
  for (const prefix of ['', 'a'.repeat(31), 'a'.repeat(32), 'a'.repeat(33), prose]) {
    for (const suffix of ['"', '\\', '\\"', '\\\\"', ']]]]', '\\\\', '']) {
      const title = JSON.stringify(prefix + suffix + prose + suffix)
      const ok = padding + wrap(title, 128) + padding
      assert.equal(exceedsJsonBudget(ok), false)
      assert.equal(exceedsJsonBudget(wrap(title, 129)), true)
      assert.equal(exceedsJsonBudget('{"title":' + title + ',"a":' + padding + wrap('0', 128) + '}'), true)
    }
  }
})

test('清单在正文、标量和结构之间跳转仍拒绝超过四百万个结构项', () => {
  const quoted = JSON.stringify('x'.repeat(500) + '",,,[[[]')
  // One opening bracket plus 3,999,999 commas. Another comma is over budget.
  const items = '[0,false,null,1e10,' + quoted + ',' + '0,'.repeat(3_999_994)
  assert.equal(exceedsJsonBudget(items + '0]'), false)
  assert.equal(exceedsJsonBudget(items + '0,1]'), true)
  assert.equal(exceedsJsonBudget(items + '[]]'), true)
})
