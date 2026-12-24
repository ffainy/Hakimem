/**
 * 路径解析、Git Root 归一化、全局配置与原子写工具。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolvePromptLang } from './i18n.mjs'

export const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const WORKSPACE_DATA_DIR = '.hakimem'

export const VALID_REFLECT_MODES = new Set(['preinvocation', 'stop', 'off'])

export const DEFAULT_CONFIG = Object.freeze({
  promptLang: 'zh',
  hitTopK: 2,
  titleMax: 40,
  profileMax: 0,
  reflectTurns: 7,
  reflectSteps: 15,
  reflectMode: 'preinvocation',
  rulesReviewDays: 7,
  hitStopwords: [],
  privacyEnabled: false,
  backupEnabled: true,
  idleGapMinutes: 120,
  sessionGapNotice: true,
})

/**
 * 获取 Hakimem 全局数据目录（支持 HAKIMEM_HOME 覆盖）。
 */
export function getHakimemHome() {
  const override = process.env.HAKIMEM_HOME?.trim()
  if (override) return resolve(override)
  return join(homedir(), '.gemini', 'config', 'hakimem')
}

/**
 * 归一化路径键（斜杠统一、去尾斜杠、Windows 大小写不敏感）。
 */
export function normalizePathKey(p) {
  return resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/**
 * 从起始路径向上查找包含 `.git` 的仓库根目录（兼容 worktree 文件）；
 * 未找到 `.git` 时回退起始路径本身；空输入返回 null。
 */
export function resolveGitRoot(startPath) {
  if (typeof startPath !== 'string') return null
  const trimmed = startPath.trim()
  if (!trimmed) return null

  let cur = resolve(trimmed)
  while (true) {
    if (existsSync(join(cur, '.git'))) return cur
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return resolve(trimmed)
}

/**
 * 从 Hook/上下文对象提取并归一化工作区根路径。
 */
export function resolveWorkspaceRoot({ explicitWorkspace, cwd, workspacePaths } = {}) {
  const candidates = []
  if (typeof explicitWorkspace === 'string' && explicitWorkspace.trim()) candidates.push(explicitWorkspace.trim())
  if (typeof cwd === 'string' && cwd.trim()) candidates.push(cwd.trim())
  if (Array.isArray(workspacePaths)) {
    for (const p of workspacePaths) {
      if (typeof p === 'string' && p.trim()) candidates.push(p.trim())
    }
  }
  for (const cand of candidates) {
    const root = resolveGitRoot(cand)
    if (root) return root
  }
  return null
}

export function globalDbPath(home = getHakimemHome()) {
  return join(home, 'global.db')
}

export function workspaceDirPath(wsRoot) {
  return join(wsRoot, WORKSPACE_DATA_DIR)
}

export function workspaceDbPath(wsRoot) {
  return join(wsRoot, WORKSPACE_DATA_DIR, 'memory.db')
}

export function sessionsDir(home = getHakimemHome()) {
  return join(home, 'sessions')
}

export function trustedDir(home = getHakimemHome()) {
  return join(home, 'trusted-workspaces')
}

export function runtimeDir(home = getHakimemHome()) {
  return join(home, 'runtime')
}

export function logsDir(home = getHakimemHome()) {
  return join(home, 'logs')
}

export function configPath(home = getHakimemHome()) {
  return join(home, 'config.json')
}

/**
 * 原子写文件（tmp + rename），避免并发读到半截 JSON。
 */
export function atomicWriteFile(targetPath, content) {
  mkdirSync(dirname(targetPath), { recursive: true })
  const tmp = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, targetPath)
}

/**
 * 读取用户配置（缺失或畸形时安全回退默认配置）。
 */
export function loadConfig(home = getHakimemHome(), env = process.env) {
  const withDefaults = (rawLang) => ({
    ...DEFAULT_CONFIG,
    promptLang: resolvePromptLang(rawLang, env),
    hitStopwords: [],
  })
  const file = configPath(home)
  if (!existsSync(file)) return withDefaults(DEFAULT_CONFIG.promptLang)
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return withDefaults(DEFAULT_CONFIG.promptLang)
    const rawMode = typeof raw.reflectMode === 'string' ? raw.reflectMode.trim().toLowerCase() : ''
    return {
      promptLang: resolvePromptLang(raw.promptLang, env),
      hitTopK: Number.isFinite(raw.hitTopK) && raw.hitTopK > 0 ? Math.round(raw.hitTopK) : DEFAULT_CONFIG.hitTopK,
      titleMax: Number.isFinite(raw.titleMax) && raw.titleMax > 0 ? Math.round(raw.titleMax) : DEFAULT_CONFIG.titleMax,
      profileMax: Number.isFinite(raw.profileMax) && raw.profileMax >= 0 ? Math.round(raw.profileMax) : DEFAULT_CONFIG.profileMax,
      reflectTurns: Number.isFinite(raw.reflectTurns) && raw.reflectTurns > 0 ? Math.round(raw.reflectTurns) : DEFAULT_CONFIG.reflectTurns,
      reflectSteps: Number.isFinite(raw.reflectSteps) && raw.reflectSteps > 0 ? Math.round(raw.reflectSteps) : DEFAULT_CONFIG.reflectSteps,
      reflectMode: VALID_REFLECT_MODES.has(rawMode) ? rawMode : DEFAULT_CONFIG.reflectMode,
      rulesReviewDays: Number.isFinite(raw.rulesReviewDays) && raw.rulesReviewDays >= 0 ? Math.round(raw.rulesReviewDays) : DEFAULT_CONFIG.rulesReviewDays,
      hitStopwords: Array.isArray(raw.hitStopwords) ? raw.hitStopwords.filter((x) => typeof x === 'string' && x.trim()) : [],
      privacyEnabled: raw.privacyEnabled === true,
      backupEnabled: raw.backupEnabled !== false,
      idleGapMinutes:
        Number.isFinite(raw.idleGapMinutes) && raw.idleGapMinutes >= 0
          ? Math.round(raw.idleGapMinutes)
          : DEFAULT_CONFIG.idleGapMinutes,
      sessionGapNotice: raw.sessionGapNotice !== false,
    }
  } catch {
    return withDefaults(DEFAULT_CONFIG.promptLang)
  }
}

/**
 * 解析当前生效的反思模式（环境变量优先于 config.json）。
 */
export function resolveReflectMode(config, env = process.env) {
  const disableFlag = String(env?.HAKIMEM_DISABLE_REFLECT ?? '').trim().toLowerCase()
  if (disableFlag === '1' || disableFlag === 'true') return 'off'
  const envMode = String(env?.HAKIMEM_REFLECT_MODE ?? '').trim().toLowerCase()
  if (VALID_REFLECT_MODES.has(envMode)) return envMode
  if (VALID_REFLECT_MODES.has(config?.reflectMode)) return config.reflectMode
  return DEFAULT_CONFIG.reflectMode
}
