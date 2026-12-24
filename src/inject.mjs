/**
 * 注入引擎：
 * - 首轮长期记忆快照（SessionStart）：soul / user / 全局 rules(importance≥2) / 记忆导引 + 外部库安全提示
 * - 每轮关键词命中（PreInvocation Turn ≥ 2）：fact / lesson / topic / rules 联合双库 top-K 去重注入
 * - 项目全景段落（memory_project 工具共用）
 */

import { keywordHitScore } from './bm25.mjs'
import {
  formatLocalTime,
  isGlobalProject,
  isGlobalScope,
  PROJECT_SUBCATEGORIES,
  projectCovers,
  projectLabel,
  projectList,
  relativeTime,
} from './db.mjs'
import { workspaceDbPath } from './paths.mjs'
import { fillTemplate, keyedValue, resolveSlotText } from './prompts.mjs'
import { markInjected, readLastActivity, readSession } from './session.mjs'
import {
  formatAgoSpan,
  formatDurationSpan,
  formatMomentCompact,
  isTimeSenseDisabled,
  nowMs,
} from './time.mjs'
import { hasExternalNoticeShown, markExternalNoticeShown } from './trust.mjs'

function sortByUpdatedAt(list) {
  return [...list].sort((a, b) => (a.updated_at ?? 0) - (b.updated_at ?? 0) || a.created_at - b.created_at)
}

function fmtProjectRow(r, lang = 'zh') {
  const abs = formatLocalTime(r.updated_at)
  const scopeTag = r.scope === 'global' ? 'global | ' : r.scope === 'workspace' ? 'ws | ' : ''
  return `[${scopeTag}${projectLabel(r.project, lang)} : ${r.level}] [${r.id}] ${abs} [${relativeTime(r.updated_at, lang)}]\n${r.content}`
}

/**
 * 构造项目全景注入段落（合并双库中属于该 project 的条目）。
 */
export function buildProjectSectionText(store, wsRoot, project) {
  const lang = store.config.promptLang
  const lbl = (key, params) => fillTemplate(keyedValue('labels', key, lang), params)
  const sectionTitle = (sub) => lbl(`project.section.${sub}`)

  const projRows = store.listAcrossDbs(['project'], { scope: 'all', wsRoot, statusMode: 'all' })
    .filter((r) => projectList(r.project, lang).includes(project))
  const ruleRows = store.listAcrossDbs(['rules'], { scope: 'all', wsRoot, statusMode: 'single', singleStatus: 'active' })
    .filter((r) => projectList(r.project, lang).includes(project))

  const active = projRows.filter((r) => r.status === 'active')
  const done = sortByUpdatedAt(
    projRows
      .filter((r) => r.subcategory === 'todo' && r.status === 'stale' && r.updated_at !== null)
      .sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0))
      .slice(0, 5),
  )

  const bySub = new Map()
  for (const r of active) {
    const sub = r.subcategory ?? 'overview'
    if (!bySub.has(sub)) bySub.set(sub, [])
    bySub.get(sub).push(r)
  }

  const sections = []
  const projectRules = sortByUpdatedAt(ruleRows)
  if (projectRules.length > 0) {
    sections.push(`${lbl('inject.rules')}\n${projectRules.map((r) => fmtProjectRow(r, lang)).join('\n')}`)
  }

  for (const sub of PROJECT_SUBCATEGORIES) {
    if (sub === 'todo') {
      const todos = sortByUpdatedAt(bySub.get('todo') ?? [])
      if (todos.length === 0 && done.length === 0) continue
      const lines = [sectionTitle('todo')]
      if (done.length > 0) {
        lines.push(lbl('project.todoDone'))
        for (const r of done) lines.push(fmtProjectRow(r, lang))
      }
      if (todos.length > 0) {
        lines.push(lbl('project.todoOpen'))
        for (const r of todos) lines.push(fmtProjectRow(r, lang))
      }
      sections.push(lines.join('\n'))
    } else {
      const list = sortByUpdatedAt(bySub.get(sub) ?? [])
      if (list.length === 0) continue
      sections.push(`${sectionTitle(sub)}\n${list.map((r) => fmtProjectRow(r, lang)).join('\n')}`)
    }
  }

  if (sections.length === 0) return null

  const wsPath = wsRoot ? workspaceDbPath(wsRoot) : lbl('inject.noWorkspace')
  return [
    lbl('project.header', { name: project }),
    '',
    sections.join('\n\n'),
    '',
    '——',
    lbl('project.footer.activeOnly'),
    lbl('project.footer.dbPaths', { globalDb: store.getGlobalDbPath(), wsPath }),
    lbl('project.footer.moreHint'),
  ].join('\n')
}

/**
 * 构造首轮长期记忆快照（SessionStart 注入，不改写用户首条 prompt）。
 */
export function buildFirstTurnSnapshot(store, wsRoot, conversationId, { now = nowMs() } = {}) {
  const lang = store.config.promptLang
  const lbl = (key, params) => fillTemplate(keyedValue('labels', key, lang), params)
  const injectedIds = []

  const soulAll = store.listAcrossDbs(['soul'], { scope: 'all', wsRoot, statusMode: 'single', singleStatus: 'active' })
  const userAll = store.listAcrossDbs(['user'], { scope: 'all', wsRoot, statusMode: 'single', singleStatus: 'active' })

  let soul = soulAll
  let user = userAll
  if (store.config.profileMax > 0 && soulAll.length + userAll.length > store.config.profileMax) {
    const kept = [...soulAll, ...userAll]
      .sort((a, b) => b.importance - a.importance || b.updated_at - a.updated_at || b.created_at - a.created_at)
      .slice(0, store.config.profileMax)
    soul = kept.filter((r) => r.level === 'soul')
    user = kept.filter((r) => r.level === 'user')
  }

  const lines = [lbl('inject.title'), '']
  const pushEntries = (label, rows) => {
    if (rows.length === 0) return
    lines.push(lbl('inject.sectionFormat', { label }))
    for (const r of rows) {
      lines.push(`- ${r.content}`)
      injectedIds.push(r.id)
    }
    lines.push('')
  }

  pushEntries(lbl('inject.aboutYou'), soul)
  pushEntries(lbl('inject.aboutUser'), user)

  const globalRules = store.listAcrossDbs(['rules'], { scope: 'all', wsRoot, statusMode: 'single', singleStatus: 'active' })
    .filter((r) => isGlobalScope(r.project, lang) && r.importance >= 2)
  pushEntries(lbl('inject.rules'), globalRules)

  const projNames = store.listProjectNames(wsRoot)
  const max = store.config.titleMax
  const trunc = (list) => list.map((n) => (n.length > max ? `${n.slice(0, max)}…` : n))
  const lastActivity =
    !isTimeSenseDisabled() && store.config.sessionGapNotice !== false
      ? readLastActivity(store.home, { wsRoot, excludeConversationId: conversationId, now })
      : null
  if (projNames.all.length > 0 || wsRoot || lastActivity) {
    lines.push(lbl('inject.sectionFormat', { label: lbl('inject.guide') }))
    lines.push(lbl('inject.guideSearchLine'))
    lines.push(lbl('inject.guideProjectLine'))
    if (projNames.workspace.length > 0) {
      lines.push(lbl('inject.guideWorkspaceProjects', { list: trunc(projNames.workspace).join(' / ') }))
    }
    if (projNames.global.length > 0) {
      lines.push(lbl('inject.guideGlobalProjects', { list: trunc(projNames.global).join(' / ') }))
    }
    if (wsRoot) {
      lines.push(lbl('inject.workspaceRootPath', { path: wsRoot }))
    }
    if (lastActivity) {
      const key =
        lastActivity.scope === 'workspace' ? 'inject.lastWorkspaceActivity' : 'inject.lastGlobalActivity'
      lines.push(
        lbl(key, {
          time: formatLocalTime(lastActivity.ts),
          ago: formatAgoSpan(lastActivity.ts, now, lang),
        }),
      )
    }
    lines.push('')
  }

  let externalNotice = ''
  if (wsRoot && store.trustState(wsRoot) === 'untrusted' && !hasExternalNoticeShown(wsRoot, store.home)) {
    markExternalNoticeShown(wsRoot, store.home)
    externalNotice = resolveSlotText('external-memory-notice', {}, lang)
  }

  const hasMemoryBody = lines.length > 2
  if (!hasMemoryBody && !externalNotice) return null

  const blocks = []
  if (hasMemoryBody) {
    lines.push(lbl('inject.end'))
    lines.push(lbl('inject.boundary'))
    blocks.push(lines.join('\n').trimEnd())
  }
  if (externalNotice) blocks.push(externalNotice)

  if (injectedIds.length > 0) {
    markInjected(conversationId, injectedIds, store.home)
  }
  return { text: blocks.join('\n\n'), injectedIds }
}

/**
 * 次轮起每条真实用户消息的关键词命中注入（合并 Global DB + 已信任 Workspace DB）。
 */
export function buildTurnHitInjection(store, wsRoot, conversationId, userText) {
  if (typeof userText !== 'string' || !userText.trim()) return null
  const lang = store.config.promptLang
  const session = readSession(conversationId, store.home)
  const injectedSet = new Set(session.injected)
  const currentProject = session.currentProject

  const candidates = store
    .listAcrossDbs(['fact', 'lesson', 'rules', 'topic'], {
      scope: 'all',
      wsRoot,
      statusMode: 'single',
      singleStatus: 'active',
    })
    .filter(
      (r) =>
        (isGlobalScope(r.project, lang) || (currentProject !== null && projectCovers(r.project, currentProject, lang))) &&
        r.source_session !== conversationId &&
        !injectedSet.has(r.id),
    )

  if (candidates.length === 0) return null

  const query = userText.slice(0, 500)
  const docs = candidates.map((r) => ({
    id: r.id,
    level: r.level,
    title: r.title,
    content: r.keywords.length > 0 ? r.keywords.join(' ') : r.content.slice(0, 100),
    keywords: r.keywords,
    importance: r.importance,
    created_at: r.created_at,
    updated_at: r.updated_at,
    last_accessed_at: r.last_accessed_at,
  }))

  const hits = keywordHitScore(query, docs, {
    k: store.config.hitTopK,
    stopwords: store.config.hitStopwords,
    lang,
  })
  if (hits.length === 0) return null

  const byId = new Map(candidates.map((r) => [`${r.scope}:${r.id}`, r]))
  const hitRows = []
  for (const h of hits) {
    const row =
      byId.get(`workspace:${h.id}`) ??
      byId.get(`global:${h.id}`) ??
      candidates.find((c) => c.id === h.id)
    if (row) hitRows.push(row)
  }
  if (hitRows.length === 0) return null

  const lines = [keyedValue('labels', 'inject.hitHeader', lang)]
  for (const r of hitRows) {
    const scopePrefix = r.scope === 'global' ? 'global | ' : 'ws | '
    const proj = projectLabel(r.project, lang)
    const time = r.updated_at
      ? ` ${formatLocalTime(r.updated_at)} [${relativeTime(r.updated_at, lang)}]`
      : ''
    lines.push(`[${scopePrefix}${proj} : ${r.level}] [${r.id}]${time}`)
    lines.push(r.content)
    lines.push('')
  }
  lines.push(keyedValue('labels', 'inject.boundary', lang))

  const ids = hitRows.map((r) => r.id)
  markInjected(conversationId, ids, store.home)

  for (const r of hitRows) {
    const targetDb = r.scope === 'global' ? store.getGlobalDb() : store.getWorkspaceDbForRead(wsRoot)
    if (targetDb) targetDb.bumpHit(r.level, r.id)
  }

  return { text: lines.join('\n').trimEnd(), injectedIds: ids }
}

/**
 * 同会话内静默超过阈值（idleGapMinutes）时生成单行回归提示，未达阈值返回 null。
 */
export function buildIdleReturnNotice(store, { prevLastActivityAt, startedAt = null, now = nowMs() } = {}) {
  if (isTimeSenseDisabled()) return null
  const gapMinutes = store.config.idleGapMinutes
  if (!(gapMinutes > 0)) return null
  if (!Number.isFinite(prevLastActivityAt) || prevLastActivityAt <= 0) return null

  const idleMs = now - prevLastActivityAt
  if (idleMs < gapMinutes * 60_000) return null

  const lang = store.config.promptLang
  const idle = formatDurationSpan(idleMs, lang)
  const lastTime = formatMomentCompact(prevLastActivityAt, now)

  if (Number.isFinite(startedAt) && startedAt > 0 && now >= startedAt) {
    return fillTemplate(keyedValue('labels', 'inject.idleNotice', lang), {
      idle,
      lastTime,
      age: formatDurationSpan(now - startedAt, lang),
    })
  }
  return fillTemplate(keyedValue('labels', 'inject.idleNoticeNoAge', lang), {
    idle,
    lastTime,
  })
}
