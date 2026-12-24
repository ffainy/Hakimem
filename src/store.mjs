/**
 * 双库路由器（Global DB + 懒创建 Workspace DB）与跨库合并视图。
 */

import { existsSync } from 'node:fs'
import {
  backupDbFile,
  isGlobalScope,
  LEVELS,
  MemoryDb,
} from './db.mjs'
import {
  getHakimemHome,
  globalDbPath,
  loadConfig,
  normalizePathKey,
  workspaceDbPath,
} from './paths.mjs'
import { fillTemplate, keyedValue } from './prompts.mjs'
import {
  getWorkspaceTrustState,
  registerCreatedWorkspace,
} from './trust.mjs'

export class HakimemStore {
  constructor({ home = getHakimemHome(), config } = {}) {
    this.home = home
    this.config = config ?? loadConfig(home)
    this.globalDb = null
    this.wsDbs = new Map()
    this.wsDbLastUsed = new Map()
    this._idleTimer = null
  }

  getGlobalDbPath() {
    return globalDbPath(this.home)
  }

  msg(key, params = {}) {
    return fillTemplate(keyedValue('labels', key, this.config.promptLang), params)
  }

  getGlobalDb() {
    if (!this.globalDb) {
      this.globalDb = new MemoryDb(this.getGlobalDbPath())
    }
    return this.globalDb
  }

  trustState(wsRoot) {
    return getWorkspaceTrustState(wsRoot, this.home)
  }

  /**
   * 只读获取工作区库：仅当工作区已信任且 memory.db 已存在时返回，绝不主动创建目录或库文件。
   */
  getWorkspaceDbForRead(wsRoot) {
    if (!wsRoot) return null
    if (this.trustState(wsRoot) !== 'trusted') return null
    const dbFile = workspaceDbPath(wsRoot)
    if (!existsSync(dbFile)) return null
    const key = normalizePathKey(wsRoot)
    let db = this.wsDbs.get(key)
    if (!db) {
      db = new MemoryDb(dbFile)
      this.wsDbs.set(key, db)
    }
    this.wsDbLastUsed.set(key, Date.now())
    return db
  }

  /**
   * 写入获取工作区库：未信任拒绝；干净未初始化时懒建库并自动登记信任。
   */
  getWorkspaceDbForWrite(wsRoot) {
    if (!wsRoot) {
      throw new Error(this.msg('store.error.noWorkspaceWrite'))
    }
    if (!existsSync(wsRoot)) {
      throw new Error(this.msg('store.error.workspaceMissing', { path: wsRoot }))
    }
    const state = this.trustState(wsRoot)
    if (state === 'untrusted') {
      throw new Error(
        this.msg('store.error.untrusted', { dbPath: workspaceDbPath(wsRoot) }),
      )
    }
    const dbFile = workspaceDbPath(wsRoot)
    const creating = !existsSync(dbFile)
    const key = normalizePathKey(wsRoot)
    let db = this.wsDbs.get(key)
    if (!db) {
      db = new MemoryDb(dbFile)
      this.wsDbs.set(key, db)
    }
    this.wsDbLastUsed.set(key, Date.now())
    if (creating) {
      registerCreatedWorkspace(wsRoot, this.home)
    }
    return { db, dbPath: dbFile, justCreated: creating }
  }

  /**
   * 决策 D1：自动判定写入目标库（global / workspace）。
   */
  resolveWriteScope({ level, project, scope = 'auto', wsRoot }) {
    if (scope === 'global') return 'global'
    if (scope === 'workspace') {
      if (!wsRoot) throw new Error(this.msg('store.error.workspaceScopeNoRoot'))
      return 'workspace'
    }

    if (level === 'soul' || level === 'user') return 'global'
    if (!wsRoot) return 'global'
    if (level === 'project') return 'workspace'
    if (isGlobalScope(project, this.config.promptLang)) return 'global'
    return 'workspace'
  }

  getDbByScope(scope, wsRoot, { forWrite = false } = {}) {
    if (scope === 'global') {
      return { scope: 'global', db: this.getGlobalDb(), dbPath: this.getGlobalDbPath(), justCreated: false }
    }
    if (forWrite) {
      const res = this.getWorkspaceDbForWrite(wsRoot)
      return { scope: 'workspace', ...res }
    }
    const db = this.getWorkspaceDbForRead(wsRoot)
    return db ? { scope: 'workspace', db, dbPath: workspaceDbPath(wsRoot), justCreated: false } : null
  }

  /**
   * 跨双库查找 ID（精确或短前缀）。
   */
  findByIdAll(id, wsRoot) {
    const out = []
    for (const m of this.getGlobalDb().findByIdAll(id)) {
      out.push({ scope: 'global', db: this.getGlobalDb(), ...m })
    }
    const wsDb = this.getWorkspaceDbForRead(wsRoot)
    if (wsDb) {
      for (const m of wsDb.findByIdAll(id)) {
        out.push({ scope: 'workspace', db: wsDb, ...m })
      }
    }
    return out
  }

  /**
   * 按 scope ('all' | 'global' | 'workspace') 列出记忆条目，附带 scope 字段。
   */
  listAcrossDbs(levels, { scope = 'all', wsRoot = null, statusMode = 'searchable', singleStatus = null } = {}) {
    const dbs = []
    if (scope === 'all' || scope === 'global') {
      dbs.push({ scope: 'global', db: this.getGlobalDb() })
    }
    if (scope === 'all' || scope === 'workspace') {
      const wsDb = this.getWorkspaceDbForRead(wsRoot)
      if (wsDb) dbs.push({ scope: 'workspace', db: wsDb })
    }

    const out = []
    for (const { scope: dbScope, db } of dbs) {
      for (const lv of levels) {
        let rows
        if (statusMode === 'all') rows = db.list(lv)
        else if (statusMode === 'single' && singleStatus) rows = db.list(lv, { status: singleStatus })
        else rows = db.listSearchable(lv)

        for (const r of rows) {
          out.push({ ...r, scope: dbScope })
        }
      }
    }
    return out
  }

  /**
   * 收集项目名清单（分别返回 workspace / global / all）。
   */
  listProjectNames(wsRoot) {
    const lang = this.config.promptLang
    const globalNames = this.getGlobalDb().listProjectNames(lang)
    const wsDb = this.getWorkspaceDbForRead(wsRoot)
    const wsNames = wsDb ? wsDb.listProjectNames(lang) : []
    const all = [...new Set([...wsNames, ...globalNames])].sort((a, b) => a.localeCompare(b))
    return { workspace: wsNames, global: globalNames, all }
  }

  backupAll(wsRoot) {
    const globalOk = backupDbFile(this.getGlobalDbPath(), this.getGlobalDb())
    let wsOk = false
    const wsDb = this.getWorkspaceDbForRead(wsRoot)
    if (wsDb && wsRoot) {
      wsOk = backupDbFile(workspaceDbPath(wsRoot), wsDb)
    }
    return { global: globalOk, workspace: wsOk }
  }

  stats(wsRoot) {
    const globalDb = this.getGlobalDb()
    const wsDb = this.getWorkspaceDbForRead(wsRoot)
    const countLevels = (db) => {
      if (!db) return null
      const counts = {}
      let totalActive = 0
      for (const lv of LEVELS) {
        const active = db.count(lv, 'active')
        const all = db.count(lv)
        counts[lv] = { active, total: all }
        totalActive += active
      }
      return { counts, totalActive }
    }
    return {
      home: this.home,
      globalDbPath: this.getGlobalDbPath(),
      global: countLevels(globalDb),
      workspaceRoot: wsRoot ?? null,
      workspaceDbPath: wsRoot ? workspaceDbPath(wsRoot) : null,
      trustState: this.trustState(wsRoot),
      workspace: countLevels(wsDb),
    }
  }

  sweepIdleWorkspaceDbs(maxIdleMs = 5 * 60_000, now = Date.now()) {
    let closed = 0
    for (const [key, db] of [...this.wsDbs.entries()]) {
      const lastUsed = this.wsDbLastUsed.get(key) ?? 0
      if (now - lastUsed >= maxIdleMs) {
        db.checkpointPassive()
        db.close()
        this.wsDbs.delete(key)
        this.wsDbLastUsed.delete(key)
        closed++
      }
    }
    return closed
  }

  startIdleSweeper({ maxIdleMs = 5 * 60_000, intervalMs = 60_000 } = {}) {
    this.stopIdleSweeper()
    this._idleTimer = setInterval(() => {
      try {
        this.sweepIdleWorkspaceDbs(maxIdleMs)
      } catch {
        /* ignore */
      }
    }, intervalMs)
    this._idleTimer.unref?.()
  }

  stopIdleSweeper() {
    if (this._idleTimer) {
      clearInterval(this._idleTimer)
      this._idleTimer = null
    }
  }

  closeAll() {
    this.stopIdleSweeper()
    if (this.globalDb) {
      this.globalDb.close()
      this.globalDb = null
    }
    for (const db of this.wsDbs.values()) db.close()
    this.wsDbs.clear()
    this.wsDbLastUsed.clear()
  }
}
