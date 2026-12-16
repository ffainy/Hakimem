/**
 * 会话状态账本（sessions/<id>.json）与 Hook ↔ MCP 上下文桥（runtime/*.json）。
 * 全部持久化于 HAKIMEM_HOME，绝不污染工作区目录。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile, getHakimemHome, normalizePathKey, runtimeDir, sessionsDir } from './paths.mjs'
import { isGlobalProject } from './scope.mjs'

export const MAX_REINJECT_PROJECTS = 8
export const MAX_REINJECT_WRITTEN = 20
const CALL_CONTEXT_TTL_MS = 15_000
const CALL_CONTEXT_MAX = 32
const ACTIVITY_WORKSPACE_MAX = 64

export function safeSessionFilename(conversationId) {
  const id = typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim() : 'default'
  return id.replace(/[^A-Za-z0-9._-]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
}

export function sessionFilePath(conversationId, home = getHakimemHome()) {
  return join(sessionsDir(home), `${safeSessionFilename(conversationId)}.json`)
}

function defaultSessionState() {
  return {
    injected: [],
    searched: [],
    accessed: [],
    written: [],
    projectsQueried: [],
    currentProject: null,
    turnSeq: 0,
    awaitingNewTurn: true,
    lastUserInputHash: null,
    consecutiveNonMemorySteps: 0,
    consecutiveNonMemoryTurns: 0,
    lastToolName: null,
    lastToolWasMemory: false,
    turnUsedMemory: false,
    reflectPending: false,
    reflectedTurnSeq: 0,
    dreamPreparedT: null,
    dreamTargets: [],
    sessionStartedAt: null,
    firstUserAt: null,
    lastUserAt: null,
    lastActivityAt: null,
  }
}

function positiveFiniteOrNull(v) {
  return Number.isFinite(v) && Number(v) > 0 ? Number(v) : null
}

export function readSession(conversationId, home = getHakimemHome()) {
  const file = sessionFilePath(conversationId, home)
  const base = defaultSessionState()
  if (!existsSync(file)) return base
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return base
    return {
      injected: Array.isArray(raw.injected) ? raw.injected.filter((x) => typeof x === 'string') : [],
      searched: Array.isArray(raw.searched) ? raw.searched.filter((x) => typeof x === 'string') : [],
      accessed: Array.isArray(raw.accessed) ? raw.accessed.filter((x) => typeof x === 'string') : [],
      written: Array.isArray(raw.written) ? raw.written.filter((x) => typeof x === 'string') : [],
      projectsQueried: Array.isArray(raw.projectsQueried) ? raw.projectsQueried.filter((x) => typeof x === 'string') : [],
      currentProject: typeof raw.currentProject === 'string' && raw.currentProject ? raw.currentProject : null,
      turnSeq: Number.isFinite(raw.turnSeq) ? Number(raw.turnSeq) : 0,
      awaitingNewTurn: raw.awaitingNewTurn !== false,
      lastUserInputHash: typeof raw.lastUserInputHash === 'string' ? raw.lastUserInputHash : null,
      consecutiveNonMemorySteps: Number.isFinite(raw.consecutiveNonMemorySteps) ? Number(raw.consecutiveNonMemorySteps) : 0,
      consecutiveNonMemoryTurns: Number.isFinite(raw.consecutiveNonMemoryTurns) ? Number(raw.consecutiveNonMemoryTurns) : 0,
      lastToolName: typeof raw.lastToolName === 'string' ? raw.lastToolName : null,
      lastToolWasMemory: raw.lastToolWasMemory === true,
      turnUsedMemory: raw.turnUsedMemory === true,
      reflectPending: raw.reflectPending === true,
      reflectedTurnSeq: Number.isFinite(raw.reflectedTurnSeq) ? Number(raw.reflectedTurnSeq) : 0,
      dreamPreparedT: Number.isFinite(raw.dreamPreparedT) ? Number(raw.dreamPreparedT) : null,
      dreamTargets: Array.isArray(raw.dreamTargets)
        ? raw.dreamTargets
            .filter(
              (x) =>
                x &&
                typeof x === 'object' &&
                typeof x.scope === 'string' &&
                typeof x.level === 'string' &&
                typeof x.id === 'string',
            )
            .map((x) => ({ scope: x.scope, level: x.level, id: x.id }))
        : [],
      sessionStartedAt: positiveFiniteOrNull(raw.sessionStartedAt),
      firstUserAt: positiveFiniteOrNull(raw.firstUserAt),
      lastUserAt: positiveFiniteOrNull(raw.lastUserAt),
      lastActivityAt: positiveFiniteOrNull(raw.lastActivityAt),
    }
  } catch {
    return base
  }
}

export function writeSession(conversationId, state, home = getHakimemHome()) {
  atomicWriteFile(sessionFilePath(conversationId, home), JSON.stringify(state, null, 2))
}

export function updateSession(conversationId, mutator, home = getHakimemHome()) {
  const state = readSession(conversationId, home)
  mutator(state)
  writeSession(conversationId, state, home)
  return state
}

export function markInjected(conversationId, ids, home = getHakimemHome()) {
  if (!ids || ids.length === 0) return
  updateSession(conversationId, (s) => {
    const set = new Set(s.injected)
    for (const id of ids) set.add(id)
    s.injected = [...set]
  }, home)
}

export function markSearched(conversationId, ids, home = getHakimemHome()) {
  if (!ids || ids.length === 0) return
  updateSession(conversationId, (s) => {
    const set = new Set(s.searched)
    for (const id of ids) set.add(id)
    s.searched = [...set]
  }, home)
}

export function markAccessed(conversationId, ids, home = getHakimemHome()) {
  if (!ids || ids.length === 0) return
  updateSession(conversationId, (s) => {
    const set = new Set(s.accessed)
    for (const id of ids) set.add(id)
    s.accessed = [...set]
  }, home)
}

export function markWritten(conversationId, ids, home = getHakimemHome()) {
  if (!ids || ids.length === 0) return
  updateSession(conversationId, (s) => {
    const ordered = s.written.filter((id) => !ids.includes(id))
    ordered.push(...ids)
    s.written = ordered.slice(-MAX_REINJECT_WRITTEN)
  }, home)
}

export function markProjectQueried(conversationId, project, home = getHakimemHome(), lang = 'zh') {
  if (typeof project !== 'string') return
  const names = project
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !isGlobalProject(p, lang))
  if (names.length === 0) return
  updateSession(conversationId, (s) => {
    const ordered = s.projectsQueried.filter((p) => !names.includes(p))
    ordered.push(...names)
    s.projectsQueried = ordered.slice(-MAX_REINJECT_PROJECTS)
  }, home)
}

export function setCurrentProject(conversationId, project, home = getHakimemHome()) {
  updateSession(conversationId, (s) => {
    s.currentProject = project || null
  }, home)
}

export function readSeenSet(conversationId, home = getHakimemHome()) {
  const s = readSession(conversationId, home)
  return new Set([...s.injected, ...s.searched, ...s.accessed])
}

export function sha256Text(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex')
}

// ── Hook ↔ MCP 上下文桥 ─────────────────────────────────────────────────────

function sortCanonical(val) {
  if (Array.isArray(val)) return val.map(sortCanonical)
  if (val && typeof val === 'object') {
    const out = {}
    for (const k of Object.keys(val).sort()) {
      if (val[k] !== undefined) out[k] = sortCanonical(val[k])
    }
    return out
  }
  return val
}

export function stableArgsHash(toolName, args) {
  const payload = JSON.stringify({ toolName: String(toolName ?? ''), args: sortCanonical(args ?? {}) })
  return sha256Text(payload)
}

function callContextFile(home = getHakimemHome()) {
  return join(runtimeDir(home), 'call-context.json')
}

function latestContextFile(home = getHakimemHome()) {
  return join(runtimeDir(home), 'latest-context.json')
}

export function recordPreToolContext(home, { toolName, args, conversationId, wsRoot, cwd, workspacePaths }) {
  const file = callContextFile(home)
  const now = Date.now()
  let list = []
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(raw)) list = raw
  } catch {
    list = []
  }
  list = list.filter((e) => e && typeof e.ts === 'number' && now - e.ts <= CALL_CONTEXT_TTL_MS)
  list.push({
    toolName: String(toolName ?? ''),
    argsHash: stableArgsHash(toolName, args),
    conversationId: conversationId ?? null,
    wsRoot: wsRoot ?? null,
    cwd: cwd ?? null,
    workspacePaths: Array.isArray(workspacePaths) ? workspacePaths : [],
    ts: now,
  })
  if (list.length > CALL_CONTEXT_MAX) list = list.slice(-CALL_CONTEXT_MAX)
  atomicWriteFile(file, JSON.stringify(list, null, 2))
}

export function consumePreToolContext(home, toolName, args) {
  const file = callContextFile(home)
  if (!existsSync(file)) return null
  const now = Date.now()
  let list = []
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(raw)) list = raw
  } catch {
    return null
  }
  const targetHash = stableArgsHash(toolName, args)
  const valid = list.filter((e) => e && typeof e.ts === 'number' && now - e.ts <= CALL_CONTEXT_TTL_MS)
  const idx = valid.findIndex((e) => e.toolName === toolName && e.argsHash === targetHash)
  if (idx === -1) {
    if (valid.length !== list.length) atomicWriteFile(file, JSON.stringify(valid, null, 2))
    return null
  }
  const [matched] = valid.splice(idx, 1)
  atomicWriteFile(file, JSON.stringify(valid, null, 2))
  return matched
}

export function recordLatestContext(home, ctx) {
  atomicWriteFile(
    latestContextFile(home),
    JSON.stringify(
      {
        conversationId: ctx.conversationId ?? null,
        wsRoot: ctx.wsRoot ?? null,
        cwd: ctx.cwd ?? null,
        workspacePaths: Array.isArray(ctx.workspacePaths) ? ctx.workspacePaths : [],
        ts: Date.now(),
      },
      null,
      2,
    ),
  )
}

export function readLatestContext(home = getHakimemHome()) {
  const file = latestContextFile(home)
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : null
  } catch {
    return null
  }
}

// ── 跨会话活动账本（runtime/activity.json）───────────────────────────────────

function activityFile(home = getHakimemHome()) {
  return join(runtimeDir(home), 'activity.json')
}

function readActivityRaw(home = getHakimemHome()) {
  const file = activityFile(home)
  if (!existsSync(file)) return { global: null, workspaces: {} }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return { global: null, workspaces: {} }
    return {
      global: raw.global && typeof raw.global === 'object' ? raw.global : null,
      workspaces:
        raw.workspaces && typeof raw.workspaces === 'object' && !Array.isArray(raw.workspaces)
          ? { ...raw.workspaces }
          : {},
    }
  } catch {
    return { global: null, workspaces: {} }
  }
}

export function recordActivity(home, { conversationId, wsRoot = null, now = Date.now() }) {
  const data = readActivityRaw(home)
  const entry = { ts: now, conversationId }
  data.global = entry
  if (typeof wsRoot === 'string' && wsRoot.trim()) {
    data.workspaces[normalizePathKey(wsRoot)] = entry
    const entries = Object.entries(data.workspaces)
    if (entries.length > ACTIVITY_WORKSPACE_MAX) {
      entries.sort((a, b) => (Number(b[1]?.ts) || 0) - (Number(a[1]?.ts) || 0))
      data.workspaces = Object.fromEntries(entries.slice(0, ACTIVITY_WORKSPACE_MAX))
    }
  }
  atomicWriteFile(activityFile(home), JSON.stringify(data, null, 2))
}

export function readLastActivity(home, { wsRoot = null, excludeConversationId = null, now = Date.now() } = {}) {
  const data = readActivityRaw(home)
  const isValid = (entry) =>
    entry &&
    typeof entry === 'object' &&
    Number.isFinite(entry.ts) &&
    entry.ts > 0 &&
    entry.ts <= now &&
    (!excludeConversationId || entry.conversationId !== excludeConversationId)

  if (typeof wsRoot === 'string' && wsRoot.trim()) {
    const wsEntry = data.workspaces[normalizePathKey(wsRoot)]
    if (isValid(wsEntry)) {
      return { scope: 'workspace', ts: wsEntry.ts, conversationId: wsEntry.conversationId ?? null }
    }
  }
  if (isValid(data.global)) {
    return { scope: 'global', ts: data.global.ts, conversationId: data.global.conversationId ?? null }
  }
  return null
}
