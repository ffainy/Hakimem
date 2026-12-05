import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryDb } from '../src/db.mjs'
import { HakimemStore } from '../src/store.mjs'
import { migrateFromDsh } from '../scripts/migrate-cli.mjs'

test('migrateFromDsh performs read-only split import and is idempotent', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-mig-test-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  const dshDbPath = join(ws, '.dsh-meow', 'memory.db')

  const src = new MemoryDb(dshDbPath)
  src.insert({ level: 'user', content: '来自 DSH 的用户偏好', keywords: ['DSH', '偏好'], importance: 3 })
  src.insert({ level: 'rules', project: '全局', content: '全局红线规则', keywords: ['红线'], importance: 4 })
  src.insert({ level: 'project', project: 'demo', subcategory: 'overview', content: 'demo 项目总览', keywords: ['demo', '总览'], importance: 2 })
  src.insert({ level: 'fact', project: 'demo', content: 'demo 使用 port 8080', keywords: ['port', '8080'], importance: 1 })
  src.close()

  const beforeMtime = statSync(dshDbPath).mtimeMs

  try {
    const dry = migrateFromDsh({ workspace: ws, dryRun: true, home })
    assert.equal(dry.scanned, 4)
    assert.equal(dry.toGlobal, 2)
    assert.equal(dry.toWorkspace, 2)
    assert.equal(dry.insertedGlobal, 0)
    assert.equal(dry.insertedWorkspace, 0)

    const res1 = migrateFromDsh({ workspace: ws, dryRun: false, home })
    assert.equal(res1.insertedGlobal, 2)
    assert.equal(res1.insertedWorkspace, 2)

    // Idempotent second run
    const res2 = migrateFromDsh({ workspace: ws, dryRun: false, home })
    assert.equal(res2.insertedGlobal, 0)
    assert.equal(res2.insertedWorkspace, 0)
    assert.equal(res2.skippedExisting, 4)

    // Cross-repo global semantic duplicate dedup (>= 0.85 Jaccard)
    const ws2 = join(root, 'repo2')
    mkdirSync(join(ws2, '.git'), { recursive: true })
    const dshDb2 = join(ws2, '.dsh-meow', 'memory.db')
    const src2 = new MemoryDb(dshDb2)
    src2.insert({ level: 'user', content: '来自 DSH 的用户偏好', keywords: ['DSH', '偏好'], importance: 3 })
    src2.insert({ level: 'fact', project: 'repo2', content: 'repo2 专属事实', keywords: ['repo2'], importance: 1 })
    src2.close()

    const res3 = migrateFromDsh({ workspace: ws2, dryRun: false, home })
    assert.equal(res3.skippedDuplicateGlobal, 1)
    assert.equal(res3.insertedGlobal, 0)
    assert.equal(res3.insertedWorkspace, 1)

    assert.equal(statSync(dshDbPath).mtimeMs, beforeMtime)

    const store = new HakimemStore({ home })
    assert.equal(store.getGlobalDb().count('user'), 1)
    assert.equal(store.getGlobalDb().count('rules'), 1)
    assert.equal(store.getWorkspaceDbForRead(ws).count('project'), 1)
    assert.equal(store.getWorkspaceDbForRead(ws).count('fact'), 1)
    store.closeAll()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
