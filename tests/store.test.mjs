import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryDb } from '../src/db.mjs'
import { prepareDream } from '../src/dream.mjs'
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

test('sweepIdleWorkspaceDbs releases handles for rename, rejects missing wsRoot, and prepareDream filters active rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-idle-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  const wsRenamed = join(root, 'repo-renamed')
  const ghostWs = join(root, 'ghost-repo')
  mkdirSync(ws, { recursive: true })

  const store = new HakimemStore({ home })
  try {
    const { db: wsDb } = store.getWorkspaceDbForWrite(ws)
    const activeRow = wsDb.insert({
      level: 'fact',
      content: 'active dream item',
      project: 'hakimem',
      keywords: ['active'],
      source_session: 'sess-dream-1',
    })
    const archivedRow = wsDb.insert({
      level: 'fact',
      content: 'archived dream item',
      project: 'hakimem',
      status: 'archived',
      keywords: ['archived'],
      source_session: 'sess-dream-1',
    })
    const staleRow = wsDb.insert({
      level: 'project',
      subcategory: 'todo',
      content: 'stale todo item',
      project: 'hakimem',
      status: 'stale',
      keywords: ['stale'],
      source_session: 'sess-dream-1',
    })

    const prep = prepareDream(store, ws, 'sess-dream-1')
    assert.equal(prep.atomicCount, 1)
    assert.match(prep.text, new RegExp(activeRow.id))
    assert.doesNotMatch(prep.text, new RegExp(archivedRow.id))
    assert.doesNotMatch(prep.text, new RegExp(staleRow.id))

    const future = Date.now() + 6 * 60_000
    assert.equal(store.sweepIdleWorkspaceDbs(5 * 60_000, future), 1)
    assert.equal(store.wsDbs.size, 0)

    // Handle released: workspace folder can be renamed on Windows and reopened seamlessly
    renameSync(ws, wsRenamed)
    renameSync(wsRenamed, ws)
    const reopened = store.getWorkspaceDbForRead(ws)
    assert.ok(reopened)
    assert.equal(reopened.findById(activeRow.id)?.row.content, 'active dream item')

    // Ghost / deleted workspace folder cannot be resurrected on write
    assert.throws(() => store.getWorkspaceDbForWrite(ghostWs), /工作区目录不存在/)
    assert.equal(existsSync(ghostWs), false)
  } finally {
    store.closeAll()
    rmSync(root, { recursive: true, force: true })
  }
})
