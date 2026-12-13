/**
 * PostToolUse 大载荷轻量解析器：
 * AGY 2.38+ 会在 PostToolUse stdin 中传入完整工具输出 result（动辄数十至数百 KB），
 * 此扫描器仅解码 hookEventName / conversationId / toolCall.{name, args.{ServerName, ToolName}}，
 * 直接跳过 result 与其余大字段的字串解码与对象分配。
 */

export const FAST_PATH_THRESHOLD = 4096

const TARGET_ARG_KEYS = new Set(['ServerName', 'serverName', 'ToolName', 'toolName'])

function skipWhitespace(str, pos) {
  let i = pos
  while (i < str.length) {
    const ch = str.charCodeAt(i)
    if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13) break
    i += 1
  }
  return i
}

function skipJsonString(str, pos) {
  if (str.charCodeAt(pos) !== 34) return -1
  let i = pos + 1
  while (i < str.length) {
    const q = str.indexOf('"', i)
    if (q === -1) return -1
    let bs = 0
    for (let k = q - 1; k >= pos + 1 && str.charCodeAt(k) === 92; k -= 1) {
      bs += 1
    }
    if (bs % 2 === 0) return q + 1
    i = q + 1
  }
  return -1
}

function readJsonString(str, pos) {
  if (str.charCodeAt(pos) !== 34) return null
  const end = skipJsonString(str, pos)
  if (end === -1) return null
  try {
    return { value: JSON.parse(str.slice(pos, end)), nextPos: end }
  } catch {
    return null
  }
}

function skipJsonValue(str, pos) {
  const start = skipWhitespace(str, pos)
  if (start >= str.length) return -1
  const ch = str.charCodeAt(start)
  if (ch === 34) return skipJsonString(str, start)
  if (ch === 123 || ch === 91) {
    let depth = 1
    let i = start + 1
    while (i < str.length && depth > 0) {
      const c = str.charCodeAt(i)
      if (c === 34) {
        i = skipJsonString(str, i)
        if (i === -1) return -1
        continue
      }
      if (c === 123 || c === 91) depth += 1
      else if (c === 125 || c === 93) depth -= 1
      i += 1
    }
    return depth === 0 ? i : -1
  }
  let i = start
  while (i < str.length) {
    const c = str.charCodeAt(i)
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 44 || c === 125 || c === 93) break
    i += 1
  }
  return i > start ? i : -1
}

function scanObjectFields(str, pos, onField) {
  let i = skipWhitespace(str, pos)
  if (str.charCodeAt(i) !== 123) return -1
  i = skipWhitespace(str, i + 1)
  if (str.charCodeAt(i) === 125) return i + 1

  while (i < str.length) {
    if (str.charCodeAt(i) !== 34) return -1
    const keyRes = readJsonString(str, i)
    if (!keyRes) return -1
    i = skipWhitespace(str, keyRes.nextPos)
    if (str.charCodeAt(i) !== 58) return -1
    i = skipWhitespace(str, i + 1)

    const handled = onField(keyRes.value, i)
    if (handled === -1) return -1
    i = handled !== undefined ? handled : skipJsonValue(str, i)
    if (i === -1) return -1

    i = skipWhitespace(str, i)
    const sep = str.charCodeAt(i)
    if (sep === 44) {
      i = skipWhitespace(str, i + 1)
      continue
    }
    if (sep === 125) return i + 1
    return -1
  }
  return -1
}

export function extractPostToolUsePayload(raw) {
  if (typeof raw !== 'string') return null
  const start = skipWhitespace(raw, 0)
  if (raw.charCodeAt(start) !== 123) return null

  let hookEventName
  let conversationId
  let hasToolCall = false
  let toolName
  const toolArgs = {}

  const endPos = scanObjectFields(raw, start, (key, valPos) => {
    if (key === 'hookEventName' && raw.charCodeAt(valPos) === 34) {
      const r = readJsonString(raw, valPos)
      if (!r) return -1
      hookEventName = r.value
      return r.nextPos
    }
    if (key === 'conversationId' && raw.charCodeAt(valPos) === 34) {
      const r = readJsonString(raw, valPos)
      if (!r) return -1
      conversationId = r.value
      return r.nextPos
    }
    if (key === 'toolCall' && raw.charCodeAt(valPos) === 123) {
      hasToolCall = true
      return scanObjectFields(raw, valPos, (tcKey, tcValPos) => {
        if (tcKey === 'name' && raw.charCodeAt(tcValPos) === 34) {
          const r = readJsonString(raw, tcValPos)
          if (!r) return -1
          toolName = r.value
          return r.nextPos
        }
        if (tcKey === 'args' && raw.charCodeAt(tcValPos) === 123) {
          return scanObjectFields(raw, tcValPos, (argKey, argValPos) => {
            if (TARGET_ARG_KEYS.has(argKey) && raw.charCodeAt(argValPos) === 34) {
              const r = readJsonString(raw, argValPos)
              if (!r) return -1
              toolArgs[argKey] = r.value
              return r.nextPos
            }
            return undefined
          })
        }
        return undefined
      })
    }
    return undefined
  })

  if (endPos === -1 || skipWhitespace(raw, endPos) !== raw.length) return null
  const out = {}
  if (hookEventName !== undefined) out.hookEventName = hookEventName
  if (conversationId !== undefined) out.conversationId = conversationId
  if (hasToolCall) out.toolCall = { name: toolName, args: toolArgs }
  return out
}

export function parsePostToolUsePayload(raw, { fastPathThreshold = FAST_PATH_THRESHOLD } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  if (raw.length > fastPathThreshold) {
    const extracted = extractPostToolUsePayload(raw)
    if (extracted && (!extracted.hookEventName || extracted.hookEventName === 'PostToolUse')) {
      return extracted
    }
  }
  return JSON.parse(raw)
}
