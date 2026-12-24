/**
 * /dream 三轮记忆整理（收集本会话范围 → 三轮指引 → 封存时间戳与备份）。
 */

import { formatLocalTime, LEVELS, projectList } from './db.mjs'
import { fillTemplate, keyedValue, resolveSlotText } from './prompts.mjs'
import { readSeenSet, readSession, updateSession } from './session.mjs'

const LEVEL_ORDER = { project: 0, topic: 1, fact: 2, lesson: 3, rules: 4, soul: 5, user: 6 }

function formatTime(t) {
  return formatLocalTime(t) || '—'
}

function groupByProject(rows, lang = 'zh') {
  const byProject = new Map()
  for (const r of rows) {
    const list = projectList(r.project, lang)
    const key = list.length > 0 ? list[0] : ''
    if (!byProject.has(key)) byProject.set(key, [])
    byProject.get(key).push(r)
  }
  for (const list of byProject.values()) {
    list.sort((a, b) => {
      const l = (LEVEL_ORDER[a.level] ?? 9) - (LEVEL_ORDER[b.level] ?? 9)
      return l !== 0 ? l : a.created_at - b.created_at
    })
  }
  return [...byProject.entries()]
    .sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0])))
    .map(([name, groupRows]) => ({ name, rows: groupRows }))
}

function formatRow(r, labels) {
  const head = r.content.replace(/\s+/g, ' ').trim()
  const meta = [r.scope === 'global' ? 'global' : 'ws', r.level]
  if (r.level === 'project' && r.subcategory) meta.push(r.subcategory)
  if (r.title) meta.push(fillTemplate(labels.titleFormat, { title: r.title }))
  if (r.status !== 'active') meta.push(r.status)
  const verifiedStr = r.last_verified_at ? formatTime(r.last_verified_at) : labels.neverVerified
  meta.push(`${r.id} ${labels.updatedLabel}:${formatTime(r.updated_at)} ${labels.verifiedLabel}:${verifiedStr}`)
  const kw = (r.keywords ?? []).filter((k) => typeof k === 'string' && k.length > 0)
  const kwLine = kw.length > 0 ? kw.join(', ') : labels.noneLabel
  return `- [${meta.join(' ')}] ${head}\n  ${labels.kwLabel} ${kwLine}`
}

/**
 * 收集本会话待整理条目并生成三轮引导文本。
 */
export function prepareDream(store, wsRoot, conversationId) {
  const lang = store.config.promptLang
  const lbl = (key, params) => fillTemplate(keyedValue('labels', key, lang), params)
  const session = readSession(conversationId, store.home)
  const seen = new Set([...readSeenSet(conversationId, store.home), ...session.written])
  const allRows = store.listAcrossDbs(LEVELS, { scope: 'all', wsRoot, statusMode: 'single', singleStatus: 'active' })

  const reviewCutoff = store.config.rulesReviewDays > 0
    ? Date.now() - store.config.rulesReviewDays * 86_400_000
    : 0

  const atomic = []
  const topic = []
  for (const r of allRows) {
    if (!(r.source_session === conversationId || seen.has(r.id))) continue
    if (r.level === 'topic') {
      topic.push(r)
    } else {
      if (r.level === 'rules' && reviewCutoff > 0 && r.updated_at < reviewCutoff) continue
      atomic.push(r)
    }
  }

  const rounds = []
  if (atomic.length > 0) rounds.push({ kind: 'atomic', groups: groupByProject(atomic, lang) })
  rounds.push({ kind: 'topic', groups: groupByProject(topic, lang) })

  const projects = new Set()
  for (const r of [...atomic, ...topic]) {
    for (const p of projectList(r.project, lang)) projects.add(p)
  }
  if (projects.size > 0) {
    rounds.push({ kind: 'project-summary', groups: [], projects: [...projects].sort() })
  }

  const T = Date.now()
  const targets = [...atomic, ...topic].map((r) => ({ scope: r.scope, level: r.level, id: r.id }))
  updateSession(conversationId, (s) => {
    s.dreamPreparedT = T
    s.dreamTargets = targets
  }, store.home)

  const rowLabels = {
    kwLabel: lbl('dream.row.keywordsLabel'),
    noneLabel: lbl('dream.row.none'),
    updatedLabel: lbl('dream.row.updatedLabel'),
    verifiedLabel: lbl('dream.row.verifiedLabel'),
    neverVerified: lbl('dream.row.neverVerified'),
    titleFormat: lbl('dream.row.titleFormat'),
  }

  const sections = []
  for (let i = 0; i < rounds.length; i++) {
    const round = rounds[i]
    const roundLabel = lbl(`dream.round.${round.kind}`)
    const header = resolveSlotText(
      'dream-header',
      {
        timestamp: formatTime(T),
        idx: String(i + 1),
        total: String(rounds.length),
        roundKind: roundLabel,
      },
      lang,
    )
    let body
    if (round.kind === 'project-summary') {
      body = resolveSlotText('dream-project-summary', { projects: round.projects.join(lbl('list.separator')) }, lang)
    } else {
      const groupsText = round.groups
        .map((g) => {
          const name = g.name === '' ? lbl('dream.groupUnlabeled') : g.name
          return `${lbl('dream.groupHeader', { name })}\n${g.rows.map((r) => formatRow(r, rowLabels)).join('\n')}`
        })
        .join('\n\n')
      const listBlock = round.groups.length === 0 ? `\n${lbl('dream.topic.empty')}` : `\n\n${groupsText}`
      body = resolveSlotText(round.kind === 'topic' ? 'dream-topic' : 'dream-atomic', { list: listBlock }, lang)
    }
    sections.push(`${header}\n\n${body}`)
  }

  return {
    T,
    roundsCount: rounds.length,
    atomicCount: atomic.length,
    topicCount: topic.length,
    projects: [...projects],
    text: `${lbl('dream.title')}\n\n${sections.join('\n\n---\n\n')}`,
  }
}

/**
 * 封存本会话记忆时间戳、写 dream_log 并可选触发增量备份。
 */
export function finishDream(store, wsRoot, conversationId, { summary = '', changes = {}, note = '' } = {}) {
  const session = readSession(conversationId, store.home)
  const T = session.dreamPreparedT ?? Date.now()
  const targets = Array.isArray(session.dreamTargets) ? session.dreamTargets : []
  const hasTargets = targets.length > 0

  const globalDb = store.getGlobalDb()
  const stampedGlobal = hasTargets
    ? globalDb.stampVerified(targets.filter((t) => t.scope === 'global'), T)
    : globalDb.stampDream(conversationId, T)
  globalDb.logDream(summary || `dream session=${conversationId}`, { ...changes, scope: 'global', stamped: stampedGlobal }, note)
  globalDb.touchWindow(conversationId, wsRoot ?? '', T)
  globalDb.setWindowDream(conversationId, T)

  let stampedWs = 0
  const wsDb = store.getWorkspaceDbForRead(wsRoot)
  if (wsDb) {
    stampedWs = hasTargets
      ? wsDb.stampVerified(targets.filter((t) => t.scope === 'workspace'), T)
      : wsDb.stampDream(conversationId, T)
    wsDb.logDream(summary || `dream session=${conversationId}`, { ...changes, scope: 'workspace', stamped: stampedWs }, note)
    wsDb.touchWindow(conversationId, wsRoot, T)
    wsDb.setWindowDream(conversationId, T)
  }

  updateSession(conversationId, (s) => {
    s.dreamPreparedT = null
    s.dreamTargets = []
  }, store.home)

  const backup = store.config.backupEnabled ? store.backupAll(wsRoot) : { global: false, workspace: false }
  return {
    ok: true,
    T,
    stamped: { global: stampedGlobal, workspace: stampedWs },
    backup,
  }
}
