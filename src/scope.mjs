/**
 * 全局归属判定与标记（零 SQLite 依赖，供 session/hook 轻量路径复用）。
 */

import { keyedValue } from './prompts.mjs'

export const GLOBAL_PROJECT_CANON = '全局'
export const GLOBAL_PROJECT_CANON_EN = 'global'

export function globalProjectMarker(lang = 'zh') {
  try {
    return keyedValue('labels', 'project.global', lang)
  } catch {
    return GLOBAL_PROJECT_CANON
  }
}

export function isGlobalProject(field, lang = 'zh') {
  if (field === null || field === undefined) return false
  const trimmed = String(field).trim()
  if (trimmed === GLOBAL_PROJECT_CANON) return true
  if (trimmed.toLowerCase() === GLOBAL_PROJECT_CANON_EN) return true
  return trimmed.toLowerCase() === globalProjectMarker(lang).toLowerCase()
}
