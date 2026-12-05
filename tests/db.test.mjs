import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupDbFile, LEVELS, MemoryDb, newId } from '../src/db.mjs'

test('MemoryDb creates 7 tables, generates sortable 36-char IDs, and guards ambiguous prefix', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hakimem-db-'))
  const dbPath = join(dir, 'memory.db')
  const db = new MemoryDb(dbPath)
  try {
    for (const lv of LEVELS) assert.equal(db.count(lv), 0)

    const id1 = newId(1700000000000)
    const id2 = newId(1700000005000)
    assert.equal(id1.length, 36)
    assert.equal(id2.length, 36)
    assert.ok(id1 < id2)

    const sharedPrefix = '000001000-'
    const a = db.insert({ id: `${sharedPrefix}${'a'.repeat(26)}`, level: 'fact', content: 'fact alpha', keywords: ['alpha'] })
    const b = db.insert({ id: `${sharedPrefix}${'b'.repeat(26)}`, level: 'fact', content: 'fact beta', keywords: ['beta'] })

    assert.equal(db.findByIdAll(sharedPrefix).length, 2)
    assert.equal(db.update('fact', sharedPrefix, { content: 'ambiguous' }), false)
    assert.equal(db.update('fact', a.id, { content: 'fact alpha updated' }), true)
    assert.equal(db.findById(a.id)?.row.content, 'fact alpha updated')
    assert.equal(db.findById(b.id)?.row.content, 'fact beta')

    assert.equal(backupDbFile(dbPath, db), true)
    assert.equal(existsSync(`${dbPath}.bak`), true)
    assert.equal(backupDbFile(dbPath, db), false)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
