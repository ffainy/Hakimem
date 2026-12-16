import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordLatestContext } from '../src/session.mjs'
import { HakimemStore } from '../src/store.mjs'
import { createMemoryTools } from '../src/tools.mjs'

function setupTools(root) {
  const home = join(root, 'home')
  const ws = join(root, 'ws')
  mkdirSync(join(ws, '.git'), { recursive: true })
  recordLatestContext(home, { conversationId: 'conv-replaces-1', wsRoot: ws, cwd: ws, workspacePaths: [ws] })
  const store = new HakimemStore({ home })
  const tools = new Map(createMemoryTools(store, { getRoots: () => [ws] }).map((t) => [t.name, t]))
  return { home, ws, store, tools }
}

function extractId(text) {
  const m = text.match(/id=([0-9a-z-]+)/)
  assert.ok(m, `Expected id=... in: ${text}`)
  return m[1]
}

test('memory_remember(replaces) archives old row, writes refuted_by, and guards missing/self-merge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-rep-'))
  const { ws, store, tools } = setupTools(root)
  try {
    const remember = tools.get('memory_remember')
    const search = tools.get('memory_search')
    const read = tools.get('memory_read')

    const r1 = await remember.execute({
      level: 'fact',
      project: 'hakimem',
      content: '旧结论：服务固定监听 3000 端口',
      keywords: ['端口', '3000', '监听'],
      importance: 1,
    })
    const oldId = extractId(r1)

    const r2 = await remember.execute({
      level: 'fact',
      project: 'hakimem',
      content: '新决定：服务改用随机可用端口 4096 启动',
      keywords: ['端口', '4096', '启动'],
      importance: 2,
      replaces: [oldId, 'nonexistent-id-xyz'],
    })
    const newId = extractId(r2)
    assert.match(r2, new RegExp(`已自动归档被取代的旧条目：${oldId}`))
    assert.match(r2, /nonexistent-id-xyz/)

    // Default search excludes archived oldId
    const sActive = await search.execute({ query: '端口 监听 启动' })
    assert.doesNotMatch(sActive, new RegExp(oldId))
    assert.match(sActive, new RegExp(newId))

    // History search (status=all) shows refuted_by marker
    const sAll = await search.execute({ query: '端口 3000', status: 'all' })
    assert.match(sAll, new RegExp(`${oldId}.*（已被 ${newId} 取代）`))

    // memory_read shows refuted_by line
    const readOld = await read.execute({ id: oldId })
    assert.match(readOld, new RegExp(`已被取代：${newId}`))

    // Dedup merge (>= 0.8) referencing self in replaces does NOT self-archive
    const rMerge = await remember.execute({
      level: 'fact',
      project: 'hakimem',
      content: '新决定：服务改用随机可用端口 4096 启动',
      keywords: ['端口', '4096', '启动'],
      importance: 2,
      replaces: [newId],
    })
    assert.match(rMerge, /已合并到已有条目/)
    const rowNew = store.getWorkspaceDbForRead(ws).findById(newId)?.row
    assert.equal(rowNew?.status, 'active')
    assert.equal(rowNew?.refuted_by, null)
  } finally {
    store.closeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('replaces and refuted_by enforce dual-DB cross-boundary guards and unique prefix validation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-rep-xdb-'))
  const { ws, store, tools } = setupTools(root)
  try {
    const remember = tools.get('memory_remember')
    const update = tools.get('memory_update')
    const read = tools.get('memory_read')

    // Insert global row + two colliding prefix rows in workspace
    const gRes = await remember.execute({
      level: 'fact',
      project: '全局',
      content: '全局旧习惯：默认打开自动保存',
      keywords: ['自动保存', '全局习惯'],
      importance: 1,
    })
    const globalOldId = extractId(gRes)

    const wsOldRes = await remember.execute({
      level: 'fact',
      project: 'hakimem',
      content: '工作区旧构建命令使用 npm run build-old',
      keywords: ['构建命令', 'build-old'],
      importance: 1,
    })
    const wsOldId = extractId(wsOldRes)

    // 1. Workspace write must NOT archive a global memory
    const wsNewRes = await remember.execute({
      level: 'fact',
      project: 'hakimem',
      content: '工作区改用 vite build 构建前端',
      keywords: ['vite', '构建前端'],
      importance: 1,
      replaces: [globalOldId],
    })
    const wsNewId = extractId(wsNewRes)
    assert.match(wsNewRes, /跨库保护/)
    assert.equal(store.getGlobalDb().findById(globalOldId)?.row.status, 'active')
    assert.equal(store.getGlobalDb().findById(globalOldId)?.row.refuted_by, null)

    // 2. Global write CAN supersede a workspace memory
    const gNewRes = await remember.execute({
      level: 'fact',
      project: '全局',
      content: '全局统一规定所有仓库改用 pnpm build',
      keywords: ['pnpm', '构建'],
      importance: 2,
      replaces: [wsOldId],
    })
    const gNewId = extractId(gNewRes)
    assert.match(gNewRes, new RegExp(`已自动归档被取代的旧条目：${wsOldId}`))
    const wsOldAfter = store.getWorkspaceDbForRead(ws).findById(wsOldId)?.row
    assert.equal(wsOldAfter?.status, 'archived')
    assert.equal(wsOldAfter?.refuted_by, gNewId)

    // 3. memory_update(refuted_by): unique short prefix stores full ID without bumping updated_at
    const wsDb = store.getWorkspaceDbForRead(ws)
    const ambA = wsDb.insert({ id: `000009999-${'a'.repeat(26)}`, level: 'fact', project: 'hakimem', content: 'ambiguous A', keywords: ['ambA'] })
    const ambB = wsDb.insert({ id: `000009999-${'b'.repeat(26)}`, level: 'fact', project: 'hakimem', content: 'ambiguous B', keywords: ['ambB'] })

    await assert.rejects(
      () => update.execute({ id: wsOldId, refuted_by: '000009999-' }),
      /歧义/,
    )
    await assert.rejects(
      () => update.execute({ id: wsOldId, refuted_by: wsOldId }),
      /不能指向自己/,
    )
    await assert.rejects(
      () => update.execute({ id: globalOldId, refuted_by: wsNewId }),
      /全局记忆的 refuted_by 不能指向工作区记忆/,
    )

    const beforeUpdatedAt = wsDb.findById(ambA.id).row.updated_at
    await new Promise((r) => setTimeout(r, 15))
    await update.execute({ id: ambA.id, status: 'archived', refuted_by: wsNewId.slice(0, 14) })
    const afterSet = wsDb.findById(ambA.id).row
    assert.equal(afterSet.refuted_by, wsNewId)
    assert.ok(afterSet.updated_at > beforeUpdatedAt)

    // Clear refuted_by with "" without bumping updated_at
    const beforeClearUpdated = afterSet.updated_at
    await new Promise((r) => setTimeout(r, 15))
    await update.execute({ id: ambA.id, refuted_by: '' })
    const afterClear = wsDb.findById(ambA.id).row
    assert.equal(afterClear.refuted_by, null)
    assert.equal(afterClear.updated_at, beforeClearUpdated)

    const readCleared = await read.execute({ id: ambB.id })
    assert.doesNotMatch(readCleared, /已被取代/)
  } finally {
    store.closeAll()
    rmSync(root, { recursive: true, force: true })
  }
})
