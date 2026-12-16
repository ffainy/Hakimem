import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { backupDbFile, formatIsoSafe, formatLocalTime, LEVELS, MemoryDb, newId, normalizeTimestamp, relativeTime } from '../src/db.mjs'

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

test('MemoryDb upgrades legacy text/float timestamps, separates updated_at from last_verified_at, and stamps active targets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hakimem-db-upg-'))
  const dbPath = join(dir, 'legacy.db')
  const raw = new DatabaseSync(dbPath)
  for (const lv of LEVELS) {
    const extra =
      lv === 'project'
        ? ', project TEXT NOT NULL, subcategory TEXT'
        : lv === 'lesson'
          ? ', corrected INTEGER NOT NULL DEFAULT 0, project TEXT'
          : lv === 'topic'
            ? ', goal TEXT, project TEXT'
            : lv === 'fact' || lv === 'rules'
              ? ', project TEXT'
              : ''
    raw.exec(`CREATE TABLE ${lv} (
      id TEXT PRIMARY KEY,
      title TEXT,
      content TEXT NOT NULL,
      importance INTEGER NOT NULL DEFAULT 1,
      keywords TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active',
      source_session TEXT,
      hit_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_accessed_at INTEGER
      ${extra}
    )`)
  }
  const legacyId = '000001000-' + 'c'.repeat(26)
  raw
    .prepare(
      `INSERT INTO fact (id, content, importance, keywords, status, created_at, updated_at, last_accessed_at, project)
       VALUES (?, ?, 1, '["legacy"]', 'active', ?, ?, ?, 'hakimem')`,
    )
    .run(legacyId, 'legacy text timestamp fact', '2026-11-13 14:31:55', 1763044315000.75, '2026-11-14T00:00:00Z')
  raw.close()

  const db = new MemoryDb(dbPath)
  try {
    const row = db.findById(legacyId)?.row
    assert.ok(row)
    assert.equal(row.created_at, Date.parse('2026-11-13T14:31:55Z'))
    assert.equal(row.updated_at, 1763044315000)
    assert.equal(row.last_accessed_at, Date.parse('2026-11-14T00:00:00Z'))
    assert.equal(row.last_verified_at, 1763044315000)
    assert.equal(row.refuted_by, null)

    // Safe formatting helpers never throw on invalid inputs
    assert.equal(normalizeTimestamp('not-a-date', 42), 42)
    assert.equal(formatIsoSafe(Number.NaN), '—')
    assert.equal(formatLocalTime(Number.NaN), '')
    assert.equal(relativeTime(Number.NaN), '无时间戳')

    // Updating metadata or unchanged status does NOT advance updated_at
    const prevUpdated = row.updated_at
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(db.update('fact', legacyId, { keywords: ['legacy', 'v2'], importance: 2, status: 'active' }), true)
    assert.equal(db.findById(legacyId)?.row.updated_at, prevUpdated)

    // stampVerified updates last_verified_at only on active targets without touching updated_at
    const archivedRow = db.insert({ level: 'fact', content: 'archived row', status: 'archived', project: 'hakimem' })
    const stampTime = prevUpdated + 999_999
    assert.equal(db.stampVerified([{ level: 'fact', id: legacyId }, { level: 'fact', id: archivedRow.id }], stampTime), 1)
    assert.equal(db.findById(legacyId)?.row.last_verified_at, stampTime)
    assert.equal(db.findById(legacyId)?.row.updated_at, prevUpdated)
    assert.equal(db.findById(archivedRow.id)?.row.last_verified_at, null)

    // Updating content DOES advance updated_at
    assert.equal(db.update('fact', legacyId, { content: 'legacy updated content' }), true)
    assert.ok(db.findById(legacyId)?.row.updated_at > prevUpdated)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
