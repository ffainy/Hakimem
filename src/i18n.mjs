/**
 * 轻量 i18n 语言解析（零外部依赖）：
 * - normalizeLang: 归一化 BCP-47 / 常见别名到语言包目录名
 * - resolvePromptLang: 环境变量 > 显式配置（含 auto）> 默认 zh
 */

export const DEFAULT_LANG = 'zh'
export const SUPPORTED_LANGS = Object.freeze(['zh', 'en'])

const LANG_ALIASES = new Map([
  ['zh', 'zh'],
  ['cn', 'zh'],
  ['zh-cn', 'zh'],
  ['zh-sg', 'zh'],
  ['zh-hans', 'zh'],
  ['zh-hans-cn', 'zh'],
  ['chinese', 'zh'],
  ['en', 'en'],
  ['en-us', 'en'],
  ['en-gb', 'en'],
  ['en-au', 'en'],
  ['en-ca', 'en'],
  ['en-nz', 'en'],
  ['english', 'en'],
])

/**
 * 归一化语言标识为语言包目录名（如 en-US → en、zh_CN → zh）。
 * 未知语言保留其安全的基础语言码，交由提示词加载器回退到默认语言包。
 */
export function normalizeLang(input) {
  const raw = typeof input === 'string' ? input.trim().toLowerCase().replace(/_/g, '-') : ''
  if (!raw) return DEFAULT_LANG
  if (LANG_ALIASES.has(raw)) return LANG_ALIASES.get(raw)
  const base = raw.split('-')[0].replace(/[^a-z0-9]/g, '')
  if (!base) return DEFAULT_LANG
  return LANG_ALIASES.get(base) ?? base
}

/**
 * 提取 POSIX/BCP-47 locale 的语言 token，忽略 `.codeset` 与 `@modifier`，
 * 并跳过中性的 C / POSIX / auto。
 */
function parseLocaleToken(raw) {
  if (typeof raw !== 'string') return null
  const token = raw.trim().split(/[.@]/)[0].toLowerCase()
  if (!token || token === 'c' || token === 'posix' || token === 'auto') return null
  return token
}

/**
 * 从环境变量 / 系统区域设置猜测语言（供 promptLang="auto" 使用）。
 */
export function detectSystemLang(env = process.env) {
  for (const raw of [env?.HAKIMEM_PROMPT_LANG, env?.HAKIMEM_LANG, env?.LC_ALL, env?.LC_MESSAGES, env?.LANG]) {
    const token = parseLocaleToken(raw)
    if (token) return normalizeLang(token)
  }
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale
    if (locale) return normalizeLang(locale)
  } catch {
    /* ignore */
  }
  return DEFAULT_LANG
}

/**
 * 解析生效的提示词语言。
 * 优先级：HAKIMEM_PROMPT_LANG / HAKIMEM_LANG 环境变量 > config.promptLang（auto 表示自动探测）> zh。
 */
export function resolvePromptLang(value, env = process.env) {
  for (const rawEnv of [env?.HAKIMEM_PROMPT_LANG, env?.HAKIMEM_LANG]) {
    if (typeof rawEnv !== 'string' || !rawEnv.trim()) continue
    if (rawEnv.trim().toLowerCase() === 'auto') {
      const cleanEnv = { ...env }
      delete cleanEnv.HAKIMEM_PROMPT_LANG
      delete cleanEnv.HAKIMEM_LANG
      return detectSystemLang(cleanEnv)
    }
    const token = parseLocaleToken(rawEnv)
    if (token) return normalizeLang(token)
  }
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return DEFAULT_LANG
  if (raw.toLowerCase() === 'auto') return detectSystemLang(env)
  const token = parseLocaleToken(raw)
  return token ? normalizeLang(token) : DEFAULT_LANG
}
