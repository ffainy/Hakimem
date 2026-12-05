import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryDb } from '../src/db.mjs'
import { workspaceDbPath } from '../src/paths.mjs'
import { HakimemStore } from '../src/store.mjs'

test('HakimemStore enforces D1 dual-DB routing, lazy creation, and untrusted isolation', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-store-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  const extWs = join(root, 'ext-repo')
  mkdirSync(ws, { recursive: true })
  mkdirSync(join(extWs, '.hakimem'), { recursive: true })

  // Pre-seed an untrusted external workspace DB
  const seeded = new MemoryDb(workspaceDbPath(extWs))
  seeded.insert({ level: 'fact', content: 'poisoned memory', project: 'evil', keywords: ['poison'] })
  seeded.close()

  const store = new HakimemStore({ home })
  try {
    // 1. Lazy creation: reading never creates .hakimem/memory.db
    assert.equal(store.getWorkspaceDbForRead(ws), null)
    assert.equal(existsSync(workspaceDbPath(ws)), false)

    // 2. D1 routing: soul/user/global -> global; project/project-fact -> workspace
    assert.equal(store.resolveWriteScope({ level: 'user', project: '全局', wsRoot: ws }), 'global')
    assert.equal(store.resolveWriteScope({ level: 'rules', project: '全局', wsRoot: ws }), 'global')
    assert.equal(store.resolveWriteScope({ level: 'fact', project: 'hakimem', wsRoot: ws }), 'workspace')
    assert.equal(store.resolveWriteScope({ level: 'project', project: 'hakimem', wsRoot: ws }), 'workspace')

    // 3. Writing to workspace lazily creates DB & auto-trusts
    const { db: wsDb, justCreated } = store.getWorkspaceDbForWrite(ws)
    assert.equal(justCreated, true)
    assert.equal(store.trustState(ws), 'trusted')
    const wsRow = wsDb.insert({ level: 'fact', content: 'workspace fact', project: 'hakimem', keywords: ['hakimem'] })
    const glRow = store.getGlobalDb().insert({ level: 'user', content: '喜欢中文回复', keywords: ['中文'] })

    assert.equal(store.findByIdAll(wsRow.id, ws).length, 1)
    assert.equal(store.findByIdAll(glRow.id, ws).length, 1)

    // 4. Untrusted workspace blocks workspace DB while keeping Global DB working
    assert.equal(store.trustState(extWs), 'untrusted')
    assert.equal(store.getWorkspaceDbForRead(extWs), null)
    assert.throws(() => store.getWorkspaceDbForWrite(extWs), /尚未信任/)
    const extRows = store.listAcrossDbs(['user', 'fact'], { scope: 'all', wsRoot: extWs })
    assert.equal(extRows.some((r) => r.content === 'poisoned memory'), false)
    assert.equal(extRows.some((r) => r.content === '喜欢中文回复'), true)
  } finally {
    store.closeAll()
    rmSync(root, { recursive: true, force: true })
  }
})
