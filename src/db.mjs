/**
 * Hakimem SQLite 数据层（基于 Node v25 内置 node:sqlite，零原生依赖）。
 * 1:1 对齐 meow-memory v2 七层表结构、时间前缀 ID 与 WAL 自愈重连机制。
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fillTemplate, keyedValue } from './prompts.mjs'
import { GLOBAL_PROJECT_CANON, GLOBAL_PROJECT_CANON_EN, globalProjectMarker, isGlobalProject } from './scope.mjs'

export { GLOBAL_PROJECT_CANON, GLOBAL_PROJECT_CANON_EN, globalProjectMarker, isGlobalProject }

export const LEVELS = ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']
export const SEARCHABLE_LEVELS = ['fact', 'lesson', 'topic', 'rules']
export const PROJECT_SUBCATEGORIES = ['overview', 'structure', 'decisions', 'quotes', 'ops', 'todo']

const COMMON_COLS = `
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
  last_accessed_at INTEGER,
  last_verified_at INTEGER,
  refuted_by TEXT,
  editHistory_infoFrom TEXT
`

const SCHEMAS = {
  soul: `CREATE TABLE IF NOT EXISTS soul (${COMMON_COLS})`,
  user: `CREATE TABLE IF NOT EXISTS user (${COMMON_COLS})`,
  project: `CREATE TABLE IF NOT EXISTS project (${COMMON_COLS},
    project TEXT NOT NULL,
    subcategory TEXT)`,
  fact: `CREATE TABLE IF NOT EXISTS fact (${COMMON_COLS},
    project TEXT)`,
  lesson: `CREATE TABLE IF NOT EXISTS lesson (${COMMON_COLS},
    corrected INTEGER NOT NULL DEFAULT 0,
    project TEXT)`,
  topic: `CREATE TABLE IF NOT EXISTS topic (${COMMON_COLS},
    goal TEXT,
    project TEXT)`,
  rules: `CREATE TABLE IF NOT EXISTS rules (${COMMON_COLS},
    project TEXT)`,
}

export function isGlobalScope(field, lang = 'zh') {
  if (field === null || field === undefined) return true
  const trimmed = String(field).trim()
  return trimmed === '' || isGlobalProject(trimmed, lang)
}

export function projectList(field, lang = 'zh') {
  if (!field || isGlobalProject(field, lang)) return []
  return String(field)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

export function projectCovers(field, name, lang = 'zh') {
  if (field === null || field === undefined || isGlobalProject(field, lang)) return true
  return projectList(field, lang).includes(name)
}

export function projectLabel(field, lang = 'zh') {
  if (isGlobalProject(field, lang)) return globalProjectMarker(lang)
  if (field === null || field === undefined || String(field).trim() === '') {
    return keyedValue('labels', 'project.unlabeled', lang)
  }
  return projectList(field, lang).join('/')
}

export function normalizeTimestamp(raw, fallback = null) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.trunc(raw) : fallback
  if (typeof raw === 'string') {
    const t = raw.trim()
    if (!t) return fallback
    if (/^-?\d+(\.\d+)?$/.test(t)) {
      const n = Number(t)
      return Number.isFinite(n) ? Math.trunc(n) : fallback
    }
    const isoLike = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(t)
      ? `${t.replace(' ', 'T')}Z`
      : t
    const parsed = Date.parse(isoLike)
    return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
  }
  return fallback
}

export function formatIsoSafe(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—'
  try {
    return new Date(ms).toISOString()
  } catch {
    return '—'
  }
}

export function formatLocalTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function relativeTime(ms, lang = 'zh') {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return keyedValue('labels', 'time.none', lang)
  const diff = Date.now() - ms
  if (diff < 60_000) return keyedValue('labels', 'time.justNow', lang)
  if (diff < 3600_000) return fillTemplate(keyedValue('labels', 'time.minutes', lang), { n: String(Math.floor(diff / 60_000)) })
  if (diff < 86_400_000) return fillTemplate(keyedValue('labels', 'time.hours', lang), { n: String(Math.floor(diff / 3600_000)) })
  if (diff < 30 * 86_400_000) return fillTemplate(keyedValue('labels', 'time.days', lang), { n: String(Math.floor(diff / 86_400_000)) })
  const iso = formatIsoSafe(ms)
  return iso === '—' ? keyedValue('labels', 'time.none', lang) : iso.slice(0, 10)
}

/**
 * 时间前缀 ID：9 位 base36 毫秒 + '-' + 26 位十六进制（固定 36 字符）。
 */
export function newId(now = Date.now()) {
  const t = Math.max(0, Math.floor(now)).toString(36).padStart(9, '0')
  return `${t}-${randomUUID().replace(/-/g, '').slice(0, 26)}`
}

export class MemoryDb {
  constructor(dbPath) {
    this.path = dbPath
    mkdirSync(dirname(dbPath), { recursive: true })
    this.db = this.#openConnection()
    this.#initTables()
    this.#upgrade()
  }

  #openConnection() {
    const conn = new DatabaseSync(this.path)
    conn.exec('PRAGMA journal_mode = WAL')
    conn.exec('PRAGMA busy_timeout = 5000')
    return conn
  }

  /**
   * 连接自愈包装器：遇到瞬时 disk I/O / locked / not open 时重连并重放一次。
   */
  p(sql) {
    const exec = (method, args) => {
      try {
        return this.db.prepare(sql)[method](...args)
      } catch (err) {
        const msg = String(err?.message ?? err)
        if (!/disk I\/O|database is locked|not open/i.test(msg)) throw err
        try {
          this.db.close()
        } catch {
          /* ignore */
        }
        this.db = this.#openConnection()
        return this.db.prepare(sql)[method](...args)
      }
    }
    return {
      run: (...args) => exec('run', args),
      get: (...args) => exec('get', args),
      all: (...args) => exec('all', args),
    }
  }

  #initTables() {
    for (const level of LEVELS) this.db.exec(SCHEMAS[level])
    this.db.exec(`CREATE TABLE IF NOT EXISTS dream_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_at INTEGER NOT NULL,
      summary TEXT,
      changes TEXT,
      note TEXT
    )`)
    this.db.exec(`CREATE TABLE IF NOT EXISTS windows (
      session_id TEXT PRIMARY KEY,
      workspace TEXT,
      last_event_time INTEGER,
      last_dream_time INTEGER,
      dream_owner TEXT,
      dream_started_at INTEGER,
      dream_progress_at INTEGER,
      dream_group_idx INTEGER,
      dream_T INTEGER
    )`)
    this.db.exec(`CREATE TABLE IF NOT EXISTS dream_meta (
      key TEXT PRIMARY KEY,
      value INTEGER
    )`)
    this.db.exec(`CREATE TABLE IF NOT EXISTS dream_skip (
      session_id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      skip_dream INTEGER NOT NULL DEFAULT 1,
      skip_inject INTEGER NOT NULL DEFAULT 0,
      skip_write INTEGER NOT NULL DEFAULT 0
    )`)
  }

  #upgrade() {
    const addColumnIfMissing = (table, colDef) => {
      try {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${colDef}`)
      } catch (err) {
        if (!/duplicate column name/i.test(String(err?.message ?? err))) throw err
      }
    }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const nowFallback = Date.now()
      for (const level of LEVELS) {
        let cols = new Set(this.db.prepare(`PRAGMA table_info(${level})`).all().map((c) => c.name))
        if (cols.has('dream_at')) {
          this.db.exec(`UPDATE ${level} SET updated_at = MAX(COALESCE(updated_at, 0), COALESCE(dream_at, 0)) WHERE dream_at IS NOT NULL`)
          this.db.exec(`ALTER TABLE ${level} DROP COLUMN dream_at`)
        }
        if (level === 'project' && !cols.has('subcategory')) {
          addColumnIfMissing('project', 'subcategory TEXT')
        }
        if (level === 'topic' && !cols.has('project')) {
          addColumnIfMissing('topic', 'project TEXT')
        }
        if (!cols.has('editHistory_infoFrom')) {
          addColumnIfMissing(level, 'editHistory_infoFrom TEXT')
        }

        // 规范化历史文本/浮点时间戳，避免后续整型强转截断或格式化抛错
        const dirtyRows = this.db
          .prepare(
            `SELECT id, created_at, updated_at, last_accessed_at FROM ${level}
             WHERE typeof(created_at) != 'integer' OR typeof(updated_at) != 'integer'
             OR (last_accessed_at IS NOT NULL AND typeof(last_accessed_at) != 'integer')`,
          )
          .all()
        if (dirtyRows.length > 0) {
          const fixStmt = this.db.prepare(
            `UPDATE ${level} SET created_at = ?, updated_at = ?, last_accessed_at = ? WHERE id = ?`,
          )
          for (const r of dirtyRows) {
            const created = normalizeTimestamp(r.created_at, nowFallback)
            const updated = normalizeTimestamp(r.updated_at, created)
            const accessed = r.last_accessed_at == null ? null : normalizeTimestamp(r.last_accessed_at, null)
            fixStmt.run(created, updated, accessed, r.id)
          }
        }

        cols = new Set(this.db.prepare(`PRAGMA table_info(${level})`).all().map((c) => c.name))
        if (!cols.has('last_verified_at')) {
          addColumnIfMissing(level, 'last_verified_at INTEGER')
          this.db.exec(`UPDATE ${level} SET last_verified_at = CAST(updated_at AS INTEGER) WHERE last_verified_at IS NULL`)
          const bad = this.db
            .prepare(`SELECT COUNT(*) AS n FROM ${level} WHERE last_verified_at IS NOT NULL AND typeof(last_verified_at) != 'integer'`)
            .get()
          if (Number(bad?.n ?? 0) > 0) {
            throw new Error(`MemoryDb.#upgrade: ${level}.last_verified_at 回填类型校验失败`)
          }
        }
        if (!cols.has('refuted_by')) {
          addColumnIfMissing(level, 'refuted_by TEXT')
        }
      }

      const dirtyWindows = this.db
        .prepare(
          `SELECT session_id, last_event_time, last_dream_time FROM windows
           WHERE (last_event_time IS NOT NULL AND typeof(last_event_time) != 'integer')
           OR (last_dream_time IS NOT NULL AND typeof(last_dream_time) != 'integer')`,
        )
        .all()
      if (dirtyWindows.length > 0) {
        const fixWin = this.db.prepare(
          'UPDATE windows SET last_event_time = ?, last_dream_time = ? WHERE session_id = ?',
        )
        for (const w of dirtyWindows) {
          const ev = w.last_event_time == null ? null : normalizeTimestamp(w.last_event_time, null)
          const dr = w.last_dream_time == null ? null : normalizeTimestamp(w.last_dream_time, null)
          fixWin.run(ev, dr, w.session_id)
        }
      }

      this.db.exec('COMMIT')
    } catch (err) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        /* ignore */
      }
      throw err
    }
  }

  vacuumInto(target) {
    this.db.exec(`VACUUM INTO '${String(target).replace(/'/g, "''")}'`)
  }

  insert(row) {
    const now = Date.now()
    const createdAt = normalizeTimestamp(row.created_at, now)
    const updatedAt = normalizeTimestamp(row.updated_at, createdAt)
    const lastAccessedAt = row.last_accessed_at == null ? null : normalizeTimestamp(row.last_accessed_at, null)
    const lastVerifiedAt = row.last_verified_at == null ? null : normalizeTimestamp(row.last_verified_at, null)
    const full = {
      id: row.id ?? newId(now),
      level: row.level,
      title: row.title ?? null,
      content: row.content,
      importance: row.importance ?? 1,
      keywords: Array.isArray(row.keywords) ? row.keywords : [],
      status: row.status ?? 'active',
      corrected: row.corrected ?? 0,
      project: row.project ?? null,
      subcategory: row.subcategory ?? null,
      goal: row.goal ?? null,
      source_session: row.source_session ?? null,
      hit_count: row.hit_count ?? 0,
      created_at: createdAt,
      updated_at: updatedAt,
      last_accessed_at: lastAccessedAt,
      last_verified_at: lastVerifiedAt,
      refuted_by: row.refuted_by ?? null,
      editHistory_infoFrom: row.editHistory_infoFrom ?? null,
    }
    const extraCols = [
      ...(full.level === 'project' ? ['project', 'subcategory'] : []),
      ...(full.level === 'fact' || full.level === 'lesson' || full.level === 'rules' ? ['project'] : []),
      ...(full.level === 'lesson' ? ['corrected'] : []),
      ...(full.level === 'topic' ? ['goal', 'project'] : []),
    ]
    const extraVals = [
      ...(full.level === 'project' ? [full.project ?? '', full.subcategory] : []),
      ...(full.level === 'fact' || full.level === 'lesson' || full.level === 'rules' ? [full.project] : []),
      ...(full.level === 'lesson' ? [full.corrected] : []),
      ...(full.level === 'topic' ? [full.goal, full.project] : []),
    ]
    const colsSql = [
      'id', 'title', 'content', 'importance', 'keywords', 'status',
      'source_session', 'hit_count', 'created_at', 'updated_at', 'last_accessed_at',
      'last_verified_at', 'refuted_by', 'editHistory_infoFrom',
      ...extraCols,
    ].join(', ')
    const placeholders = new Array(14 + extraVals.length).fill('?').join(', ')
    this.p(`INSERT INTO ${full.level} (${colsSql}) VALUES (${placeholders})`).run(
      full.id,
      full.title,
      full.content,
      full.importance,
      JSON.stringify(full.keywords),
      full.status,
      full.source_session,
      full.hit_count,
      full.created_at,
      full.updated_at,
      full.last_accessed_at,
      full.last_verified_at,
      full.refuted_by,
      full.editHistory_infoFrom,
      ...extraVals,
    )
    return full
  }

  /**
   * 按 ID 精确或短前缀查找全部命中（跨 7 表），用于歧义守卫。
   */
  findByIdAll(id) {
    const prefix = id.length < 36
    const out = []
    for (const level of LEVELS) {
      const sql = prefix ? `SELECT * FROM ${level} WHERE id LIKE ?` : `SELECT * FROM ${level} WHERE id = ?`
      const rows = this.p(sql).all(prefix ? `${id}%` : id)
      for (const r of rows) out.push({ row: this.#fromRow(level, r), level })
    }
    return out
  }

  findById(id) {
    const matches = this.findByIdAll(id)
    return matches[0]
  }

  update(level, id, patch) {
    let targetId = id
    if (id.length < 36) {
      const matches = this.p(`SELECT id FROM ${level} WHERE id LIKE ?`).all(`${id}%`)
      if (matches.length !== 1) return false
      targetId = matches[0].id
    }
    const existing = this.p(
      `SELECT content, title, status${level === 'topic' ? ', goal' : ''} FROM ${level} WHERE id = ?`,
    ).get(targetId)
    if (!existing) return false

    const sets = []
    const args = []
    const push = (col, val) => {
      sets.push(`${col} = ?`)
      args.push(val)
    }
    if (patch.content !== undefined) push('content', patch.content)
    if (patch.title !== undefined) push('title', patch.title)
    if (patch.importance !== undefined) push('importance', patch.importance)
    if (patch.keywords !== undefined) push('keywords', JSON.stringify(patch.keywords))
    if (patch.status !== undefined) push('status', patch.status)
    if (patch.corrected !== undefined && level === 'lesson') push('corrected', patch.corrected)
    if (patch.project !== undefined && (level === 'project' || level === 'fact' || level === 'lesson' || level === 'rules' || level === 'topic')) {
      push('project', patch.project)
    }
    if (patch.subcategory !== undefined && level === 'project') push('subcategory', patch.subcategory)
    if (patch.goal !== undefined && level === 'topic') push('goal', patch.goal)
    if (patch.refuted_by !== undefined) push('refuted_by', patch.refuted_by)
    if (patch.editHistory !== undefined) push('editHistory_infoFrom', patch.editHistory)
    if (sets.length === 0) return false

    const contentChanged =
      (patch.content !== undefined && patch.content !== existing.content) ||
      (patch.title !== undefined && patch.title !== existing.title) ||
      (level === 'topic' && patch.goal !== undefined && patch.goal !== existing.goal) ||
      (patch.status !== undefined && patch.status !== existing.status)
    if (contentChanged) push('updated_at', Date.now())

    const res = this.p(`UPDATE ${level} SET ${sets.join(', ')} WHERE id = ?`).run(...args, targetId)
    return res.changes > 0
  }

  list(level, opts = {}) {
    const where = []
    const args = []
    if (opts.status) {
      where.push('status = ?')
      args.push(opts.status)
    }
    if (opts.project !== undefined && (level === 'project' || level === 'fact' || level === 'lesson' || level === 'rules' || level === 'topic')) {
      where.push('project = ?')
      args.push(opts.project)
    }
    const sql = `SELECT * FROM ${level}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`
    return this.p(sql).all(...args).map((r) => this.#fromRow(level, r))
  }

  listSearchable(level) {
    const active = this.list(level, { status: 'active' })
    if (level !== 'project') return active
    const todoDone = this.p("SELECT * FROM project WHERE status = 'stale' AND subcategory = 'todo'")
      .all()
      .map((r) => this.#fromRow('project', r))
    return [...active, ...todoDone]
  }

  allActive() {
    const out = {}
    for (const level of LEVELS) out[level] = this.list(level, { status: 'active' })
    return out
  }

  bumpHit(level, id) {
    this.p(`UPDATE ${level} SET hit_count = hit_count + 1, last_accessed_at = ? WHERE id = ?`).run(Date.now(), id)
  }

  count(level, status = null) {
    const sql = status ? `SELECT COUNT(*) AS n FROM ${level} WHERE status = ?` : `SELECT COUNT(*) AS n FROM ${level}`
    const row = status ? this.p(sql).get(status) : this.p(sql).get()
    return Number(row?.n ?? 0)
  }

  activeSearchableCount() {
    let n = 0
    for (const level of SEARCHABLE_LEVELS) {
      n += this.count(level, 'active')
    }
    return n
  }

  keywordDf(term) {
    const like = `%"${String(term).replace(/"/g, '')}"%`
    let n = 0
    for (const level of SEARCHABLE_LEVELS) {
      const row = this.p(`SELECT COUNT(*) AS c FROM ${level} WHERE status = 'active' AND keywords LIKE ?`).get(like)
      n += Number(row?.c ?? 0)
    }
    return n
  }

  listProjectNames(lang = 'zh') {
    const names = new Set()
    for (const level of ['project', 'fact', 'lesson', 'topic', 'rules']) {
      const rows = this.p(`SELECT project FROM ${level} WHERE project IS NOT NULL AND project != ''`).all()
      for (const r of rows) {
        for (const n of projectList(r.project, lang)) names.add(n)
      }
    }
    return [...names].sort((a, b) => a.localeCompare(b))
  }

  idsBySession(sessionId) {
    const out = []
    for (const level of LEVELS) {
      const rows = this.p(`SELECT id FROM ${level} WHERE source_session = ?`).all(sessionId)
      for (const r of rows) out.push({ level, id: r.id })
    }
    return out
  }

  stampVerified(targets, time) {
    if (!Array.isArray(targets) || targets.length === 0) return 0
    let n = 0
    for (const item of targets) {
      if (!item || !LEVELS.includes(item.level) || typeof item.id !== 'string' || !item.id) continue
      n += this.p(
        `UPDATE ${item.level} SET last_verified_at = MAX(COALESCE(last_verified_at, 0), ?) WHERE id = ? AND status = 'active'`,
      ).run(time, item.id).changes
    }
    return n
  }

  stampDream(sessionId, time) {
    let n = 0
    for (const { level, id } of this.idsBySession(sessionId)) {
      n += this.p(
        `UPDATE ${level} SET last_verified_at = MAX(COALESCE(last_verified_at, 0), ?) WHERE id = ? AND status = 'active'`,
      ).run(time, id).changes
    }
    return n
  }

  logDream(summary, changes, note = '') {
    this.p('INSERT INTO dream_log (run_at, summary, changes, note) VALUES (?, ?, ?, ?)').run(
      Date.now(),
      summary ?? '',
      JSON.stringify(changes ?? {}),
      note ?? '',
    )
  }

  touchWindow(sessionId, workspace, eventTime = Date.now()) {
    this.p(
      `INSERT INTO windows (session_id, workspace, last_event_time, last_dream_time) VALUES (?, ?, ?, NULL)
       ON CONFLICT(session_id) DO UPDATE SET workspace = excluded.workspace, last_event_time = MAX(last_event_time, excluded.last_event_time)`,
    ).run(sessionId, workspace ?? '', eventTime)
  }

  setWindowDream(sessionId, time = Date.now()) {
    this.p('UPDATE windows SET last_dream_time = ? WHERE session_id = ?').run(time, sessionId)
  }

  getWindow(sessionId) {
    return this.p('SELECT * FROM windows WHERE session_id = ?').get(sessionId)
  }

  checkpointPassive() {
    try {
      this.db.exec('PRAGMA wal_checkpoint(PASSIVE)')
    } catch {
      /* ignore */
    }
  }

  close() {
    try {
      this.db.close()
    } catch {
      /* ignore */
    }
  }

  #fromRow(level, r) {
    let keywords = []
    try {
      const parsed = JSON.parse(String(r.keywords ?? '[]'))
      if (Array.isArray(parsed)) keywords = parsed.filter((x) => typeof x === 'string')
    } catch {
      keywords = []
    }
    return {
      id: String(r.id),
      level,
      title: r.title == null ? null : String(r.title),
      content: String(r.content),
      importance: Number(r.importance ?? 1),
      keywords,
      status: String(r.status),
      corrected: Number(r.corrected ?? 0),
      project: r.project == null ? null : String(r.project),
      subcategory: r.subcategory == null ? null : String(r.subcategory),
      goal: r.goal == null ? null : String(r.goal),
      source_session: r.source_session == null ? null : String(r.source_session),
      hit_count: Number(r.hit_count ?? 0),
      created_at: normalizeTimestamp(r.created_at, 0),
      updated_at: normalizeTimestamp(r.updated_at, 0),
      last_accessed_at: r.last_accessed_at == null ? null : normalizeTimestamp(r.last_accessed_at, null),
      last_verified_at: r.last_verified_at == null ? null : normalizeTimestamp(r.last_verified_at, null),
      refuted_by: r.refuted_by == null || String(r.refuted_by).trim() === '' ? null : String(r.refuted_by),
      editHistory_infoFrom: r.editHistory_infoFrom == null ? null : String(r.editHistory_infoFrom),
    }
  }
}

/**
 * 增量原子快照备份（VACUUM INTO .tmp → rename .bak）。
 */
export function backupDbFile(dbPath, db) {
  try {
    if (!existsSync(dbPath)) return false
    const bakPath = `${dbPath}.bak`
    let dataMtime = statSync(dbPath).mtimeMs
    const walPath = `${dbPath}-wal`
    if (existsSync(walPath)) dataMtime = Math.max(dataMtime, statSync(walPath).mtimeMs)
    if (existsSync(bakPath) && statSync(bakPath).mtimeMs >= dataMtime) return false
    const tmp = `${bakPath}.${process.pid}.tmp`
    db.vacuumInto(tmp)
    renameSync(tmp, bakPath)
    return true
  } catch {
    return false
  }
}
