/**
 * 记忆反思模块（PostToolUse 记步 + Stop 触发续轮）。
 */

import { keyedValue, resolveSlotText } from './prompts.mjs'

export const REFLECT_MARKER = '[hakimem-reflect]'

/**
 * 判断一次工具调用是否属于 hakimem 记忆工具（用于重置连续非记忆步数）。
 */
export function isMemoryToolCall(toolName, args) {
  const name = String(toolName ?? '')
  if (name.startsWith('memory_')) return true
  if (name.startsWith('mcp_hakimem_')) return true
  if (name === 'call_mcp_tool') {
    const server = String(args?.ServerName ?? args?.serverName ?? '')
    const innerTool = String(args?.ToolName ?? args?.toolName ?? '')
    if (server.includes('hakimem') || innerTool.startsWith('memory_')) return true
  }
  return false
}

export function buildReflectPrompt(store, wsRoot) {
  const lang = store.config.promptLang
  const names = store.listProjectNames(wsRoot).all
  const projectList = names.length > 0 ? names.join(' / ') : keyedValue('labels', 'reflect.noProjects', lang)
  const prompt = resolveSlotText('reflect', { projectList }, lang)
  return `${REFLECT_MARKER}\n${prompt}`
}
