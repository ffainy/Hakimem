/**
 * Hakimem 8 个 MCP 记忆工具定义与执行实现。
 */

import { existsSync } from 'node:fs'
import { extractKeywords, findSimilar, jaccardSimilarity, search } from './bm25.mjs'
import {
  formatIsoSafe,
  globalProjectMarker,
  isGlobalProject,
  LEVELS,
  PROJECT_SUBCATEGORIES,
  projectCovers,
  projectLabel,
  relativeTime,
} from './db.mjs'
import { finishDream, prepareDream } from './dream.mjs'
import { buildProjectSectionText } from './inject.mjs'
import { resolveReflectMode, resolveWorkspaceRoot } from './paths.mjs'
import { fillTemplate, keyedValue, resolveSlotText } from './prompts.mjs'
import {
  consumePreToolContext,
  markAccessed,
  markProjectQueried,
  markSearched,
  markWritten,
  readLatestContext,
  readSeenSet,
  readSession,
  setCurrentProject,
} from './session.mjs'
import { hasFirstCreateNoticeShown, markFirstCreateNoticeShown } from './trust.mjs'

const DEDUP_THRESHOLD = 0.8

export function normalizeKeywords(raw) {
  const out = []
  const push = (v) => {
    const t = String(v).trim()
    if (t.length > 0) out.push(t)
  }
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const item of v) walk(item)
      return
    }
    if (typeof v !== 'string') return
    const text = v.trim()
    if (!text) return
    if (text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text)
        if (Array.isArray(parsed)) {
          walk(parsed)
          return
        }
      } catch {
        /* ignore invalid json */
      }
      walk(text.replace(/^\[+|\]+$/g, ''))
      return
    }
    if (/[,，、;；\n]/.test(text)) {
      for (const part of text.split(/[,，、;；\n]+/)) push(part)
      return
    }
    push(text)
  }
  walk(raw)
  return out
}

export function coerceNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined
  if (typeof raw === 'string') {
    const t = raw.trim()
    if (!t) return undefined
    const n = Number(t)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

export function coerceBoolean(raw) {
  if (raw === true) return true
  if (typeof raw === 'number') return raw === 1
  if (typeof raw === 'string') return ['true', '1', 'yes', 'y'].includes(raw.trim().toLowerCase())
  return false
}

function describeArg(value) {
  if (typeof value === 'string') return `string("${value.slice(0, 40)}")`
  if (Array.isArray(value)) return `array(${value.length})`
  if (value === null) return 'null'
  return typeof value
}

function shortSid(sid) {
  return String(sid || 'default').slice(0, 8)
}

function appendEditEvent(existing, event) {
  const events = typeof existing === 'string' && existing.trim() ? existing.split('; ') : []
  events.push(event)
  if (events.length > 10) return [events[0], ...events.slice(-9)].join('; ')
  return events.join('; ')
}

function normalizeIdList(raw) {
  return [...new Set(normalizeKeywords(raw))]
}

function appendRefutedBy(existing, newId) {
  const parts = typeof existing === 'string' && existing.trim()
    ? existing.split(',').map((s) => s.trim()).filter(Boolean)
    : []
  if (!parts.includes(newId)) parts.push(newId)
  return parts.join(',')
}

function filterSearchable(rows, { project, status, days }, lang) {
  return rows.filter((r) => {
    if (project && project.length > 0 && !project.some((p) => projectCovers(r.project, p, lang))) return false
    const statuses = status?.filter((s) => s !== 'all') ?? []
    if (statuses.length > 0 && !statuses.includes(r.status)) return false
    if (days && Date.now() - r.created_at > days * 86_400_000) return false
    return true
  })
}

function resolveCallContext(store, toolName, args, fallbackRoots = []) {
  const explicitWs = typeof args?.workspace === 'string' && args.workspace.trim() ? args.workspace.trim() : null
  const explicitSid = typeof args?.session_id === 'string' && args.session_id.trim() ? args.session_id.trim() : null

  const breadcrumb = consumePreToolContext(store.home, toolName, args)
  if (breadcrumb) {
    const wsRoot = resolveWorkspaceRoot({
      explicitWorkspace: explicitWs ?? breadcrumb.wsRoot,
      cwd: breadcrumb.cwd,
      workspacePaths: breadcrumb.workspacePaths,
    })
    return {
      wsRoot,
      conversationId: explicitSid ?? breadcrumb.conversationId ?? 'default',
    }
  }

  const latest = readLatestContext(store.home)
  if (latest) {
    const wsRoot = resolveWorkspaceRoot({
      explicitWorkspace: explicitWs ?? latest.wsRoot,
      cwd: latest.cwd,
      workspacePaths: latest.workspacePaths?.length ? latest.workspacePaths : fallbackRoots,
    })
    return {
      wsRoot,
      conversationId: explicitSid ?? latest.conversationId ?? 'default',
    }
  }

  const wsRoot = resolveWorkspaceRoot({ explicitWorkspace: explicitWs, workspacePaths: fallbackRoots })
  return {
    wsRoot,
    conversationId: explicitSid ?? 'default',
  }
}

function maybeAnchorProject(conversationId, project, home, lang) {
  if (project && !isGlobalProject(project, lang) && !String(project).includes(',')) {
    setCurrentProject(conversationId, String(project).trim(), home)
  }
}

export function createMemoryTools(store, { getRoots = () => [] } = {}) {
  const lang = store.config.promptLang
  const T = (key) => keyedValue('tools', key, lang)
  const L = (key, params) => fillTemplate(keyedValue('labels', key, lang), params)
  const privacySuffix = store.config.privacyEnabled
    ? (() => {
        try {
          return `\n${T('privacy.line')}`
        } catch {
          return ''
        }
      })()
    : ''

  return [
    {
      name: 'memory_remember',
      description: T('memory_remember.description') + privacySuffix,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['content', 'project', 'importance'],
        properties: {
          content: { type: 'string', description: T('memory_remember.param.content') },
          level: { type: 'string', enum: LEVELS, default: 'fact', description: T('memory_remember.param.level') },
          project: { type: 'string', description: T('memory_remember.param.project') },
          subcategory: { type: 'string', enum: PROJECT_SUBCATEGORIES, description: T('memory_remember.param.subcategory') },
          goal: { type: 'string', description: T('memory_remember.param.goal') },
          importance: { type: 'integer', default: 1, description: T('memory_remember.param.importance') },
          corrected: { type: 'boolean', default: false, description: T('memory_remember.param.corrected') },
          keywords: {
            anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }],
            description: T('memory_remember.param.keywords'),
          },
          replaces: {
            anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }],
            description: T('memory_remember.param.replaces'),
          },
          scope: { type: 'string', enum: ['auto', 'workspace', 'global'], default: 'auto', description: T('memory_remember.param.scope') },
        },
      },
      async execute(args) {
        const content = typeof args?.content === 'string' ? args.content.trim() : ''
        if (!content) throw new Error(L('remember.error.content'))
        const project = typeof args?.project === 'string' && args.project.trim() ? args.project.trim() : null
        if (project === null) throw new Error(L('remember.error.project', { global: globalProjectMarker(lang) }))

        let keywords = normalizeKeywords(args?.keywords)
        if (keywords.length === 0) {
          const missing =
            args?.keywords === undefined ||
            args?.keywords === null ||
            (typeof args.keywords === 'string' && args.keywords.trim() === '') ||
            (Array.isArray(args.keywords) && args.keywords.length === 0)
          if (missing) {
            const auto = extractKeywords(content, 10, lang)
            if (auto.length === 0) throw new Error(L('remember.error.keywords'))
            keywords = auto
          } else {
            throw new Error(L('remember.error.keywordsEmpty', { received: describeArg(args?.keywords) }))
          }
        }

        const importanceRaw = coerceNumber(args?.importance)
        if (importanceRaw === undefined) throw new Error(L('remember.error.importance'))
        const importance = Math.round(importanceRaw)

        const level = typeof args?.level === 'string' && LEVELS.includes(args.level) ? args.level : 'fact'
        const subcategory =
          level === 'project' && typeof args?.subcategory === 'string' && PROJECT_SUBCATEGORIES.includes(args.subcategory)
            ? args.subcategory
            : null
        const goal = typeof args?.goal === 'string' && args.goal.trim() ? args.goal.trim() : null
        const corrected = coerceBoolean(args?.corrected) ? 1 : 0
        const requestedScope = ['auto', 'workspace', 'global'].includes(args?.scope) ? args.scope : 'auto'

        const { wsRoot, conversationId } = resolveCallContext(store, 'memory_remember', args, getRoots())
        const targetScope = store.resolveWriteScope({ level, project, scope: requestedScope, wsRoot })
        const { db, dbPath, justCreated } = store.getDbByScope(targetScope, wsRoot, { forWrite: true })

        maybeAnchorProject(conversationId, project, store.home, lang)

        let dfHint = ''
        try {
          const total = db.activeSearchableCount()
          if (total >= 50) {
            const hot = keywords
              .map((k) => ({ k, df: db.keywordDf(k) }))
              .filter((x) => x.df / total >= 0.03)
              .sort((a, b) => b.df - a.df)
            if (hot.length > 0) {
              const sep = L('list.separator')
              const list = hot
                .slice(0, 3)
                .map((x) => L('remember.msg.genericKeywordItem', {
                  keyword: x.k,
                  percent: Math.round((x.df / total) * 100),
                }))
                .join(sep)
              dfHint = L('remember.msg.genericKeywords', { list })
            }
          }
        } catch {
          /* ignore */
        }

        const sessionState = readSession(conversationId, store.home)
        const editTag = `jot-remember-${shortSid(conversationId)}-turn(${Math.max(1, sessionState.turnSeq)})`

        const existing = db.list(level, { status: 'active' })
        let merged = null
        for (const r of existing) {
          if (jaccardSimilarity(r.content, content, lang) >= DEDUP_THRESHOLD) {
            merged = r
            break
          }
        }

        let firstCreateNotice = ''
        if (justCreated && targetScope === 'workspace' && wsRoot && !hasFirstCreateNoticeShown(wsRoot, store.home)) {
          markFirstCreateNoticeShown(wsRoot, store.home)
          firstCreateNotice = `\n\n${resolveSlotText('first-create-notice', { dbPath }, lang)}`
        }

        let selfId
        let receipt
        if (merged) {
          const patch = {
            content,
            importance: Math.max(merged.importance, importance),
            keywords,
            editHistory: appendEditEvent(merged.editHistory_infoFrom, editTag),
          }
          if (project && ['project', 'fact', 'lesson', 'topic', 'rules'].includes(level)) patch.project = project
          if (subcategory && level === 'project') patch.subcategory = subcategory
          if (goal && level === 'topic') patch.goal = goal
          if (level === 'lesson' && corrected) patch.corrected = 1
          db.update(level, merged.id, patch)
          markWritten(conversationId, [merged.id], store.home)
          const after = db.findById(merged.id)?.row
          const kwText = (after?.keywords ?? keywords).join(' / ')
          selfId = merged.id
          receipt = L('remember.msg.merged', {
            scope: targetScope,
            level,
            id: merged.id,
            project: after?.project ?? project,
            keywords: kwText,
          })
        } else {
          const row = db.insert({
            level,
            content,
            project,
            subcategory,
            goal,
            importance,
            corrected,
            keywords,
            source_session: conversationId,
            editHistory_infoFrom: editTag,
          })
          markWritten(conversationId, [row.id], store.home)
          selfId = row.id
          receipt = L('remember.msg.written', {
            scope: targetScope,
            level,
            id: row.id,
            project: row.project ?? project,
            keywords: row.keywords.join(' / '),
          })
        }

        const archivedIds = []
        const replacesMissing = []
        const replacesBlocked = []
        const replaceTargets = normalizeIdList(args?.replaces)
        if (replaceTargets.length > 0) {
          const archiveTag = `jot-archive-${shortSid(conversationId)}-turn(${Math.max(1, sessionState.turnSeq)})`
          for (const rawId of replaceTargets) {
            const refMatches = store.findByIdAll(rawId, wsRoot)
            if (refMatches.length !== 1) {
              replacesMissing.push(rawId)
              continue
            }
            const target = refMatches[0]
            if (target.row.id === selfId) continue
            if (targetScope === 'workspace' && target.scope === 'global') {
              replacesBlocked.push(rawId)
              continue
            }
            const refPatch = {}
            if (target.row.status !== 'archived') {
              refPatch.status = 'archived'
              refPatch.refuted_by = appendRefutedBy(target.row.refuted_by, selfId)
              refPatch.editHistory = appendEditEvent(target.row.editHistory_infoFrom, archiveTag)
            } else if (!target.row.refuted_by) {
              refPatch.refuted_by = selfId
            }
            if (Object.keys(refPatch).length > 0 && target.db.update(target.level, target.row.id, refPatch)) {
              archivedIds.push(target.row.id)
            }
          }
        }

        const sep = L('list.separator')
        const replaceParts = []
        if (archivedIds.length > 0) {
          replaceParts.push(L('remember.msg.archivedReplaced', { ids: archivedIds.join(sep) }))
        }
        if (replacesMissing.length > 0) {
          replaceParts.push(L('remember.msg.replacesMissing', { ids: replacesMissing.join(sep) }))
        }
        if (replacesBlocked.length > 0) {
          replaceParts.push(L('remember.msg.replacesCrossDbBlocked', { ids: replacesBlocked.join(sep) }))
        }
        const replaceSuffix = replaceParts.length > 0 ? ` ${replaceParts.join(' ')}` : ''
        return `${receipt}${replaceSuffix}${dfHint ? ` ${dfHint}` : ''}${firstCreateNotice}`
      },
    },

    {
      name: 'memory_search',
      description: T('memory_search.description'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: {
          query: { type: 'string', description: T('memory_search.param.query') },
          level: { type: 'string', description: T('memory_search.param.level') },
          project: { type: 'string', description: T('memory_search.param.project') },
          status: { type: 'string', description: T('memory_search.param.status') },
          days: { type: 'integer', minimum: 1, maximum: 3650, description: T('memory_search.param.days') },
          k: { type: 'integer', minimum: 1, maximum: 50, default: 10, description: T('memory_search.param.k') },
          content_max: { type: 'integer', minimum: 0, maximum: 5000, default: 300, description: T('memory_search.param.content_max') },
          explain: { type: 'boolean', default: false, description: T('memory_search.param.explain') },
          scope: { type: 'string', enum: ['all', 'workspace', 'global'], default: 'all', description: T('memory_search.param.scope') },
        },
      },
      async execute(args) {
        const query = typeof args?.query === 'string' ? args.query.trim() : ''
        if (!query) throw new Error(L('search.error.queryRequired'))

        const { wsRoot, conversationId } = resolveCallContext(store, 'memory_search', args, getRoots())
        const seen = readSeenSet(conversationId, store.home)
        const explain = coerceBoolean(args?.explain)
        const scope = ['all', 'workspace', 'global'].includes(args?.scope) ? args.scope : 'all'

        const projList = typeof args?.project === 'string' && args.project.trim()
          ? args.project.split(',').map((s) => s.trim()).filter(Boolean)
          : []
        if (projList.length === 1 && !isGlobalProject(projList[0], lang)) {
          setCurrentProject(conversationId, projList[0], store.home)
        }

        const statusList = typeof args?.status === 'string' && args.status.trim()
          ? args.status.split(',').map((s) => s.trim()).filter(Boolean)
          : []
        const daysRaw = coerceNumber(args?.days)
        const days = daysRaw !== undefined && daysRaw > 0 ? daysRaw : null
        const kRaw = coerceNumber(args?.k)
        const k = kRaw !== undefined ? Math.max(1, Math.min(50, Math.round(kRaw))) : 10
        const cmRaw = coerceNumber(args?.content_max)
        const contentMax = cmRaw !== undefined ? Math.max(0, Math.min(5000, Math.round(cmRaw))) : 300

        const explicitLevels = typeof args?.level === 'string' && args.level.trim().length > 0
        const levels = explicitLevels
          ? args.level.split(',').map((s) => s.trim()).filter((s) => LEVELS.includes(s))
          : ['fact', 'lesson', 'topic', 'rules']

        let statusMode = 'searchable'
        let singleStatus = null
        if (statusList.includes('all')) statusMode = 'all'
        else if (statusList.length === 1 && statusList[0] !== 'active') {
          statusMode = 'single'
          singleStatus = statusList[0]
        } else if (statusList.length > 1) {
          statusMode = 'all'
        }

        const rows = store.listAcrossDbs(levels, { scope, wsRoot, statusMode, singleStatus })
        const filtered = filterSearchable(
          rows,
          { project: projList.length ? projList : null, status: statusList.length ? statusList : null, days },
          lang,
        )

        const byKey = new Map(filtered.map((r) => [r.id, r]))
        const docs = filtered.map((r) => ({
          id: r.id,
          level: r.level,
          title: r.title,
          content: r.content,
          keywords: r.keywords,
          importance: r.importance,
          created_at: r.created_at,
          updated_at: r.updated_at,
          last_accessed_at: r.last_accessed_at,
        }))

        const ranked = search(query, docs, { k: docs.length, explain, lang })
        const blindCount = Math.min(5, k)
        const blind = ranked.slice(0, blindCount)
        const fresh = []
        for (const h of ranked.slice(blindCount)) {
          if (fresh.length >= k - blindCount) break
          if (seen.has(h.id)) continue
          fresh.push(h)
        }
        const hits = [...blind, ...fresh]

        for (const h of hits) {
          const row = byKey.get(h.id)
          if (!row) continue
          const targetDb = row.scope === 'global' ? store.getGlobalDb() : store.getWorkspaceDbForRead(wsRoot)
          targetDb?.bumpHit(row.level, row.id)
        }
        markSearched(conversationId, hits.map((h) => h.id), store.home)

        const reordered = [...hits].sort((a, b) => (a.updated_at ?? 0) - (b.updated_at ?? 0))
        const baseNote = L('search.note.conflict')
        const note =
          hits.length === 0 && !explicitLevels
            ? L('search.note.zeroHits', { baseNote })
            : baseNote

        const lines = [note]
        for (const h of reordered) {
          const row = byKey.get(h.id)
          const kw = (row?.keywords ?? []).filter(Boolean)
          const snippet = contentMax > 0 ? String(h.content).slice(0, contentMax) : String(h.content)
          const about = kw.length > 0 ? kw.join(', ') : `${snippet.slice(0, 40)}…`
          const scopePrefix = row?.scope === 'global' ? 'global' : 'ws'
          const proj = projectLabel(row?.project ?? null, lang)
          const rel = relativeTime(h.updated_at ?? null, lang)
          const refutedTag = row?.refuted_by ? L('search.refutedTag', { id: row.refuted_by }) : ''
          lines.push(L('search.resultLine', {
            scope: scopePrefix,
            project: proj,
            level: h.level,
            id: h.id,
            rel,
            about,
            refutedTag,
          }))
          if (explain && h.explain) {
            lines.push(
              `  bm25=${h.explain.bm25} importance=${h.explain.importance} recencyWeight=${h.explain.recencyWeight} status=${row?.status ?? 'active'} score=${Math.round(h.score * 1000) / 1000}`,
            )
          }
        }
        return lines.join('\n')
      },
    },

    {
      name: 'memory_read',
      description: T('memory_read.description'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: T('memory_read.param.id') },
        },
      },
      async execute(args) {
        const id = typeof args?.id === 'string' ? args.id.trim() : ''
        if (!id) throw new Error(L('read.error.idRequired'))
        const { wsRoot, conversationId } = resolveCallContext(store, 'memory_read', args, getRoots())
        const matches = store.findByIdAll(id, wsRoot)
        if (matches.length === 0) return L('read.msg.notFound')
        if (matches.length > 1) {
          const list = matches.map((m) => `[${m.scope} | ${m.level}:${m.row.id}]`).join(L('list.separator'))
          return L('read.msg.ambiguous', { count: matches.length, list })
        }
        const { scope, row } = matches[0]
        markAccessed(conversationId, [row.id], store.home)
        const parts = [
          L('read.headerFormat', {
            scope,
            level: row.level,
            title: row.title ?? '',
            status: row.status,
            importance: row.importance,
          }),
          `id: ${row.id}`,
        ]
        if (row.project) parts.push(L('read.field.project', { value: row.project }))
        if (row.subcategory) parts.push(L('read.field.subcategory', { value: row.subcategory }))
        if (row.goal) parts.push(L('read.field.goal', { value: row.goal }))
        if (row.refuted_by) parts.push(L('read.field.refutedBy', { value: row.refuted_by }))
        if (row.keywords.length > 0) parts.push(L('read.field.keywords', { value: row.keywords.join(', ') }))
        parts.push(L('read.field.updatedAt', {
          value: formatIsoSafe(row.updated_at),
          rel: relativeTime(row.updated_at, lang),
        }))
        if (row.last_verified_at) {
          parts.push(L('read.field.lastVerifiedAt', {
            value: formatIsoSafe(row.last_verified_at),
            rel: relativeTime(row.last_verified_at, lang),
          }))
        }
        if (row.editHistory_infoFrom) parts.push(`editHistory: ${row.editHistory_infoFrom}`)
        parts.push('')
        parts.push(row.content)
        return parts.join('\n')
      },
    },

    {
      name: 'memory_update',
      description: T('memory_update.description') + privacySuffix,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: T('memory_update.param.id') },
          content: { type: 'string', description: T('memory_update.param.content') },
          status: { type: 'string', enum: ['active', 'archived', 'stale'], description: T('memory_update.param.status') },
          importance: { type: 'integer', description: T('memory_update.param.importance') },
          goal: { type: 'string', description: T('memory_update.param.goal') },
          project: { type: 'string', description: T('memory_update.param.project') },
          keywords: {
            anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }],
            description: T('memory_update.param.keywords'),
          },
          refuted_by: { type: 'string', description: T('memory_update.param.refuted_by') },
        },
      },
      async execute(args) {
        const id = typeof args?.id === 'string' ? args.id.trim() : ''
        if (!id) throw new Error(L('update.error.idRequired'))
        const { wsRoot, conversationId } = resolveCallContext(store, 'memory_update', args, getRoots())
        const matches = store.findByIdAll(id, wsRoot)
        if (matches.length > 1) {
          const list = matches.map((m) => `${m.scope}|${m.level}:${m.row.id} ${m.row.content.slice(0, 30)}`).join(L('list.semicolon'))
          throw new Error(L('update.error.ambiguous', { id, count: matches.length, list }))
        }
        const found = matches[0]
        if (!found) return L('update.msg.notFound')

        const patch = {}
        if (typeof args?.content === 'string' && args.content.trim()) patch.content = args.content.trim()
        if (typeof args?.status === 'string' && ['active', 'archived', 'stale'].includes(args.status)) {
          patch.status = args.status
        }
        const importanceRaw = coerceNumber(args?.importance)
        if (importanceRaw !== undefined) patch.importance = Math.round(importanceRaw)
        if (typeof args?.goal === 'string' && args.goal.trim() && found.level === 'topic') patch.goal = args.goal.trim()
        if (typeof args?.project === 'string' && ['project', 'fact', 'lesson', 'rules', 'topic'].includes(found.level)) {
          const cleared = args.project.trim() === ''
          patch.project = cleared ? null : args.project.trim()
          if (!cleared) maybeAnchorProject(conversationId, patch.project, store.home, lang)
        }
        const kw = normalizeKeywords(args?.keywords)
        if (kw.length > 0) patch.keywords = kw
        if (typeof args?.refuted_by === 'string') {
          const rawRef = args.refuted_by.trim()
          if (rawRef === '') {
            patch.refuted_by = null
          } else {
            const refMatches = store.findByIdAll(rawRef, wsRoot)
            if (refMatches.length !== 1) {
              throw new Error(
                refMatches.length === 0
                  ? L('update.error.refutedByMissing', { ref: rawRef })
                  : L('update.error.refutedByAmbiguous', { ref: rawRef, count: refMatches.length }),
              )
            }
            if (refMatches[0].row.id === found.row.id) {
              throw new Error(L('update.error.refutedBySelf'))
            }
            if (found.scope === 'global' && refMatches[0].scope === 'workspace') {
              throw new Error(L('update.error.refutedByCrossDb'))
            }
            patch.refuted_by = refMatches[0].row.id
          }
        }

        if (Object.keys(patch).length === 0) {
          return L('update.msg.noChanges', { scope: found.scope, level: found.level, id: found.row.id })
        }

        const sessionState = readSession(conversationId, store.home)
        const action = patch.status === 'archived' ? 'archive' : patch.status === 'stale' ? 'stale' : 'update'
        patch.editHistory = appendEditEvent(
          found.row.editHistory_infoFrom,
          `jot-${action}-${shortSid(conversationId)}-turn(${Math.max(1, sessionState.turnSeq)})`,
        )

        const ok = found.db.update(found.level, found.row.id, patch)
        if (ok) markWritten(conversationId, [found.row.id], store.home)
        return ok
          ? L('update.msg.updated', { scope: found.scope, level: found.level, id: found.row.id })
          : L('update.msg.failed')
      },
    },

    {
      name: 'memory_project',
      description: T('memory_project.description'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['project'],
        properties: {
          project: { type: 'string', description: T('memory_project.param.project') },
        },
      },
      async execute(args) {
        const project = typeof args?.project === 'string' ? args.project.trim() : ''
        if (!project) throw new Error(L('project.error.required'))
        const { wsRoot, conversationId } = resolveCallContext(store, 'memory_project', args, getRoots())
        maybeAnchorProject(conversationId, project, store.home, lang)
        markProjectQueried(conversationId, project, store.home, lang)
        const text = buildProjectSectionText(store, wsRoot, project)
        return text ?? L('project.empty', { name: project })
      },
    },

    {
      name: 'memory_find_similar',
      description: T('memory_find_similar.description'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: T('memory_find_similar.param.id') },
          k: { type: 'integer', minimum: 1, maximum: 20, default: 5, description: T('memory_find_similar.param.k') },
          content_max: { type: 'integer', minimum: 0, maximum: 5000, default: 200, description: T('memory_find_similar.param.content_max') },
        },
      },
      async execute(args) {
        const id = typeof args?.id === 'string' ? args.id.trim() : ''
        if (!id) throw new Error(L('similar.error.idRequired'))
        const { wsRoot, conversationId } = resolveCallContext(store, 'memory_find_similar', args, getRoots())
        const matches = store.findByIdAll(id, wsRoot)
        if (matches.length === 0) throw new Error(L('similar.error.notFound', { id: id.slice(0, 12) }))
        if (matches.length > 1) {
          throw new Error(
            L('similar.error.ambiguous', {
              id,
              count: matches.length,
              list: matches.map((m) => `${m.scope}|${m.level}:${m.row.id}`).join(L('list.semicolon')),
            }),
          )
        }
        const found = matches[0]
        const seen = readSeenSet(conversationId, store.home)
        const kRaw = coerceNumber(args?.k)
        const k = kRaw !== undefined ? Math.max(1, Math.min(20, Math.round(kRaw))) : 5
        const cmRaw = coerceNumber(args?.content_max)
        const contentMax = cmRaw !== undefined ? Math.max(0, Math.min(5000, Math.round(cmRaw))) : 200

        const candidates = store
          .listAcrossDbs(
            LEVELS.filter((lv) => lv !== 'soul' && lv !== 'user'),
            { scope: 'all', wsRoot, statusMode: 'searchable' },
          )
          .filter((r) => r.id !== found.row.id && !seen.has(r.id) && r.source_session !== conversationId)

        const hits = findSimilar(found.row.content, candidates, k, lang)
        markSearched(conversationId, hits.map((h) => h.id), store.home)
        if (hits.length === 0) return L('similar.msg.none')
        return hits
          .map((h) => {
            const snippet = contentMax > 0 ? h.content.slice(0, contentMax) : h.content
            return L('similar.msg.hit', {
              level: h.level,
              id: h.id,
              similarity: h.similarity.toFixed(3),
              snippet,
            })
          })
          .join('\n')
      },
    },

    {
      name: 'memory_dream',
      description: T('memory_dream.description'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['prepare', 'finish'], default: 'prepare', description: T('memory_dream.param.action') },
          summary: { type: 'string', description: T('memory_dream.param.summary') },
        },
      },
      async execute(args) {
        const action = args?.action === 'finish' ? 'finish' : 'prepare'
        const { wsRoot, conversationId } = resolveCallContext(store, 'memory_dream', args, getRoots())
        if (action === 'prepare') {
          const prep = prepareDream(store, wsRoot, conversationId)
          return prep.text
        }
        const res = finishDream(store, wsRoot, conversationId, {
          summary: typeof args?.summary === 'string' ? args.summary : '',
        })
        return L('dream.msg.finish', {
          T: formatIsoSafe(res.T),
          global: res.stamped.global,
          workspace: res.stamped.workspace,
          backupGlobal: res.backup.global,
          backupWorkspace: res.backup.workspace,
        })
      },
    },

    {
      name: 'memory_status',
      description: T('memory_status.description'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['inspect', 'backup'], default: 'inspect', description: T('memory_status.param.action') },
        },
      },
      async execute(args) {
        const action = args?.action === 'backup' ? 'backup' : 'inspect'
        const { wsRoot, conversationId } = resolveCallContext(store, 'memory_status', args, getRoots())
        if (action === 'backup') {
          const res = store.backupAll(wsRoot)
          return L('status.msg.backup', { global: res.global, workspace: res.workspace })
        }
        const st = store.stats(wsRoot)
        const sess = readSession(conversationId, store.home)
        const wsExists = st.workspaceDbPath ? existsSync(st.workspaceDbPath) : false
        return JSON.stringify(
          {
            home: st.home,
            globalDbPath: st.globalDbPath,
            globalStats: st.global,
            workspaceRoot: st.workspaceRoot,
            workspaceDbPath: st.workspaceDbPath,
            workspaceDbExists: wsExists,
            trustState: st.trustState,
            workspaceStats: st.workspace,
            session: {
              conversationId,
              turnSeq: sess.turnSeq,
              currentProject: sess.currentProject,
              injectedCount: sess.injected.length,
              searchedCount: sess.searched.length,
              accessedCount: sess.accessed.length,
              writtenCount: sess.written.length,
              consecutiveNonMemorySteps: sess.consecutiveNonMemorySteps,
              consecutiveNonMemoryTurns: sess.consecutiveNonMemoryTurns,
              reflectPending: sess.reflectPending,
            },
            reflect: {
              mode: resolveReflectMode(store.config),
              reflectTurns: store.config.reflectTurns,
              reflectSteps: store.config.reflectSteps,
            },
          },
          null,
          2,
        )
      },
    },
  ]
}
