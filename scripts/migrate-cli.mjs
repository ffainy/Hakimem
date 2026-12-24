#!/usr/bin/env node
/**
 * DSH 老记忆只读迁移 CLI：
 * 从 <repo>/.dsh-meow/memory.db 只读导入到 Hakimem（全局库 + 工作区库智能分流，幂等不重复）。
 */

import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { jaccardSimilarity } from '../src/bm25.mjs'
import { isGlobalScope, LEVELS, normalizeTimestamp } from '../src/db.mjs'
import { getHakimemHome, loadConfig, resolveWorkspaceRoot } from '../src/paths.mjs'
import { fillTemplate, keyedValue } from '../src/prompts.mjs'
import { HakimemStore } from '../src/store.mjs'

function parseArgs(argv) {
  const opts = { workspace: process.cwd(), source: null, dryRun: false, workspaceOnly: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') opts.dryRun = true
    else if (a === '--workspace-only') opts.workspaceOnly = true
    else if (a === '--workspace' && argv[i + 1]) opts.workspace = argv[++i]
    else if (a === '--source' && argv[i + 1]) opts.source = argv[++i]
  }
  return opts
}

function openSourceReadOnly(srcPath) {
  try {
    const db = new DatabaseSync(srcPath, { readOnly: true })
    db.prepare('SELECT 1').get()
    return { db, cleanup: () => db.close() }
  } catch {
    // Windows 下若存在活跃 WAL，直接只读打开可能失败，复制一份临时只读快照避免改动原库
    const tmpDir = mkdtempSync(join(tmpdir(), 'hakimem-mig-'))
    const tmpDb = join(tmpDir, 'memory.db')
    copyFileSync(srcPath, tmpDb)
    if (existsSync(`${srcPath}-wal`)) copyFileSync(`${srcPath}-wal`, `${tmpDb}-wal`)
    if (existsSync(`${srcPath}-shm`)) copyFileSync(`${srcPath}-shm`, `${tmpDb}-shm`)
    const db = new DatabaseSync(tmpDb, { readOnly: true })
    return {
      db,
      cleanup: () => {
        try {
          db.close()
        } catch {
          /* ignore */
        }
        rmSync(tmpDir, { recursive: true, force: true })
      },
    }
  }
}

function parseKeywords(raw) {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'))
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function migrateFromDsh({ workspace, source = null, dryRun = false, workspaceOnly = false, home = getHakimemHome() }) {
  const config = loadConfig(home)
  const L = (key, params) => fillTemplate(keyedValue('labels', key, config.promptLang), params)
  const wsRoot = resolveWorkspaceRoot({ explicitWorkspace: workspace, cwd: workspace })
  if (!wsRoot) throw new Error(L('cli.migrate.error.invalidWorkspace'))

  const srcPath = source ? resolve(source) : join(wsRoot, '.dsh-meow', 'memory.db')
  if (!existsSync(srcPath)) {
    throw new Error(L('cli.migrate.error.sourceNotFound', { path: srcPath }))
  }

  const store = new HakimemStore({ home, config })
  const { db: srcDb, cleanup } = openSourceReadOnly(srcPath)

  const summary = {
    source: srcPath,
    workspaceRoot: wsRoot,
    dryRun,
    workspaceOnly,
    scanned: 0,
    toGlobal: 0,
    toWorkspace: 0,
    insertedGlobal: 0,
    insertedWorkspace: 0,
    skippedExisting: 0,
    skippedDuplicateGlobal: 0,
    byLevel: {},
  }

  try {
    const tables = new Set(
      srcDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => String(r.name)),
    )

    const globalRows = []
    const wsRows = []

    for (const level of LEVELS) {
      if (!tables.has(level)) continue
      const rows = srcDb.prepare(`SELECT * FROM ${level}`).all()
      summary.byLevel[level] = { total: rows.length, global: 0, workspace: 0 }

      for (const r of rows) {
        summary.scanned += 1
        const nowFallback = Date.now()
        const createdAt = normalizeTimestamp(r.created_at, nowFallback)
        const updatedAt = normalizeTimestamp(r.updated_at, createdAt)
        const rowObj = {
          id: String(r.id),
          level,
          title: r.title == null ? null : String(r.title),
          content: String(r.content ?? ''),
          importance: Number(r.importance ?? 1),
          keywords: parseKeywords(r.keywords),
          status: String(r.status ?? 'active'),
          corrected: Number(r.corrected ?? 0),
          project: r.project == null ? null : String(r.project),
          subcategory: r.subcategory == null ? null : String(r.subcategory),
          goal: r.goal == null ? null : String(r.goal),
          source_session: r.source_session == null ? null : String(r.source_session),
          hit_count: Number(r.hit_count ?? 0),
          created_at: createdAt,
          updated_at: updatedAt,
          last_accessed_at: r.last_accessed_at == null ? null : normalizeTimestamp(r.last_accessed_at, null),
          last_verified_at: r.last_verified_at == null ? null : normalizeTimestamp(r.last_verified_at, null),
          refuted_by: r.refuted_by == null || String(r.refuted_by).trim() === '' ? null : String(r.refuted_by),
          editHistory_infoFrom: r.editHistory_infoFrom == null ? null : String(r.editHistory_infoFrom),
        }

        const goGlobal =
          !workspaceOnly &&
          (level === 'soul' ||
            level === 'user' ||
            (level !== 'project' && isGlobalScope(rowObj.project, config.promptLang)))

        if (goGlobal) {
          summary.toGlobal += 1
          summary.byLevel[level].global += 1
          globalRows.push(rowObj)
        } else {
          summary.toWorkspace += 1
          summary.byLevel[level].workspace += 1
          wsRows.push(rowObj)
        }
      }
    }

    if (!dryRun) {
      if (globalRows.length > 0) {
        const gDb = store.getGlobalDb()
        const activeByLevel = new Map()
        for (const row of globalRows) {
          if (gDb.findByIdAll(row.id).length > 0) {
            summary.skippedExisting += 1
            continue
          }
          if (row.status === 'active') {
            if (!activeByLevel.has(row.level)) {
              activeByLevel.set(row.level, gDb.list(row.level, { status: 'active' }))
            }
            const existingList = activeByLevel.get(row.level)
            const dup = existingList.some(
              (ex) => jaccardSimilarity(ex.content, row.content, config.promptLang) >= 0.85,
            )
            if (dup) {
              summary.skippedDuplicateGlobal += 1
              continue
            }
            existingList.push(row)
          }
          gDb.insert(row)
          summary.insertedGlobal += 1
        }
      }
      if (wsRows.length > 0) {
        const { db: wDb } = store.getWorkspaceDbForWrite(wsRoot)
        for (const row of wsRows) {
          if (wDb.findByIdAll(row.id).length > 0) {
            summary.skippedExisting += 1
            continue
          }
          wDb.insert(row)
          summary.insertedWorkspace += 1
        }
      }
    }

    return summary
  } finally {
    cleanup()
    store.closeAll()
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isCli) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const result = migrateFromDsh(opts)
    console.log(JSON.stringify(result, null, 2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
