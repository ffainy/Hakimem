/**
 * 全局归属判定与标记（零 SQLite 依赖，供 session/hook 轻量路径复用）。
 */

import { SUPPORTED_LANGS } from './i18n.mjs'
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
  if (!trimmed) return false
  const lower = trimmed.toLowerCase()
  if (lower === GLOBAL_PROJECT_CANON.toLowerCase() || lower === GLOBAL_PROJECT_CANON_EN) return true
  for (const code of SUPPORTED_LANGS) {
    try {
      if (lower === keyedValue('labels', 'project.global', code).toLowerCase()) return true
    } catch {
      /* ignore missing pack */
    }
  }
  return lower === globalProjectMarker(lang).toLowerCase()
}
