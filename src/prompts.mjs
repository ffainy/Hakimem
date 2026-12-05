/**
 * 外置提示词与短框架词加载器（对齐 meow-memory prompts/zh/*.md 键值格式）。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT } from './paths.mjs'

const textCache = new Map()
const kvCache = new Map()

function resolvePromptFile(slot, lang = 'zh') {
  const safeLang = typeof lang === 'string' && lang.trim() ? lang.trim() : 'zh'
  const candidate = join(PLUGIN_ROOT, 'prompts', safeLang, `${slot}.md`)
  if (existsSync(candidate)) return { file: candidate, lang: safeLang }
  const fallback = join(PLUGIN_ROOT, 'prompts', 'zh', `${slot}.md`)
  return { file: fallback, lang: 'zh' }
}

/**
 * 读取完整提示词 Markdown 文本。
 */
export function loadPromptText(slot, lang = 'zh') {
  const resolved = resolvePromptFile(slot, lang)
  const key = `${resolved.lang}\u0000${slot}`
  if (textCache.has(key)) return textCache.get(key)
  const text = readFileSync(resolved.file, 'utf8')
  textCache.set(key, text)
  return text
}

/**
 * 解析键值行格式（`- key: value`，行首两格缩进为续行；`#` 与空行忽略）。
 */
function parseKeyedMarkdown(raw) {
  const map = new Map()
  let currentKey = null
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue
    if (line.startsWith('- ')) {
      const sep = line.indexOf(': ', 2)
      if (sep !== -1) {
        currentKey = line.slice(2, sep).trim()
        map.set(currentKey, line.slice(sep + 2))
        continue
      }
    }
    if (currentKey !== null && line.startsWith('  ')) {
      map.set(currentKey, `${map.get(currentKey)}\n${line.slice(2)}`)
    }
  }
  return map
}

/**
 * 获取键值文件（labels / tools）中的某个键。
 */
export function keyedValue(slot, key, lang = 'zh') {
  const resolved = resolvePromptFile(slot, lang)
  const cacheKey = `${resolved.lang}\u0000${slot}`
  let map = kvCache.get(cacheKey)
  if (!map) {
    map = parseKeyedMarkdown(loadPromptText(slot, resolved.lang))
    kvCache.set(cacheKey, map)
  }
  const val = map.get(key)
  if (val === undefined) {
    throw new Error(`[hakimem] Missing prompt key "${key}" in ${slot}.md (${resolved.lang})`)
  }
  return val
}

/**
 * 替换 `{name}` 占位符。
 */
export function fillTemplate(tpl, params = {}) {
  return tpl.replace(/\{([A-Za-z0-9_.-]+)\}/g, (match, name) => (
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  ))
}

/**
 * 加载整段提示词并填充占位符。
 */
export function resolveSlotText(slot, params = {}, lang = 'zh') {
  return fillTemplate(loadPromptText(slot, lang), params).trimEnd()
}
