/**
 * 外置提示词与短框架词加载器（对齐 meow-memory prompts/<lang>/*.md 键值格式）。
 * 语言包支持按语言回退：请求语言 → 默认语言 zh；键值文件缺失某个键时逐级回退。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_LANG, normalizeLang } from './i18n.mjs'
import { PLUGIN_ROOT } from './paths.mjs'

const textCache = new Map()
const kvCache = new Map()
const SLOT_RE = /^[a-z0-9][a-z0-9-]*$/

function assertSafeSlot(slot) {
  if (typeof slot !== 'string' || !SLOT_RE.test(slot)) {
    throw new Error(`[hakimem] Invalid prompt slot "${String(slot)}"`)
  }
}

/**
 * 返回语言回退链（请求语言包 → 默认 zh），去重且仅保留安全语言码。
 */
export function promptFallbackLangs(lang = DEFAULT_LANG) {
  const primary = normalizeLang(lang)
  return primary === DEFAULT_LANG ? [DEFAULT_LANG] : [primary, DEFAULT_LANG]
}

function promptFilePath(lang, slot) {
  assertSafeSlot(slot)
  return join(PLUGIN_ROOT, 'prompts', lang, `${slot}.md`)
}

function resolvePromptFile(slot, lang = DEFAULT_LANG) {
  assertSafeSlot(slot)
  for (const candidateLang of promptFallbackLangs(lang)) {
    const file = promptFilePath(candidateLang, slot)
    if (existsSync(file)) return { file, lang: candidateLang }
  }
  const fallback = promptFilePath(DEFAULT_LANG, slot)
  return { file: fallback, lang: DEFAULT_LANG }
}

/**
 * 读取完整提示词 Markdown 文本（当前语言包缺失该 slot 时回退默认语言包）。
 */
export function loadPromptText(slot, lang = DEFAULT_LANG) {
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

function loadKeyedMap(slot, packLang) {
  const cacheKey = `${packLang}\u0000${slot}`
  if (kvCache.has(cacheKey)) return kvCache.get(cacheKey)
  const file = promptFilePath(packLang, slot)
  let map = null
  if (existsSync(file)) {
    map = parseKeyedMarkdown(readFileSync(file, 'utf8'))
  }
  kvCache.set(cacheKey, map)
  return map
}

/**
 * 获取键值文件（labels / tools 等）中的某个键；当前语言包缺键时逐级回退。
 */
export function keyedValue(slot, key, lang = DEFAULT_LANG) {
  assertSafeSlot(slot)
  const chain = promptFallbackLangs(lang)
  for (const packLang of chain) {
    const map = loadKeyedMap(slot, packLang)
    if (map && map.has(key)) return map.get(key)
  }
  throw new Error(`[hakimem] Missing prompt key "${key}" in ${slot}.md (${chain.join(' -> ')})`)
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
export function resolveSlotText(slot, params = {}, lang = DEFAULT_LANG) {
  return fillTemplate(loadPromptText(slot, lang), params).trimEnd()
}
