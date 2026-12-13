/**
 * 记忆反思模块（PostToolUse 记步 + 元工具过滤 + PreInvocation 延迟注入 / 可选 Stop 续轮）。
 */

import { keyedValue, resolveSlotText } from './prompts.mjs'

export const REFLECT_MARKER = '[hakimem-reflect]'

export const IGNORED_META_TOOLS = new Set([
  'update_focus',
  'update_steps',
  'enter_plan_mode',
  'exit_plan_mode',
  'ask_question',
  'list_plugin_accounts',
  'manage_task',
  'manage_subagents',
  'schedule',
  'send_message',
  'swarm',
  'run_workflow',
  'search_marketplace',
  'list_resources',
  'read_resource',
])

/**
 * 判断工具是否属于纯 UI / 流程控制元工具（不计入实质工作步数）。
 */
export function isIgnoredMetaTool(toolName) {
  const name = String(toolName ?? '').trim().toLowerCase()
  return !name || IGNORED_META_TOOLS.has(name)
}

/**
 * 判断一次工具调用是否属于 hakimem 记忆工具（用于重置连续非记忆步数与轮次）。
 */
export function isMemoryToolCall(toolName, args) {
  const lowerName = String(toolName ?? '').trim().toLowerCase()
  if (lowerName.startsWith('memory_')) return true
  if (lowerName.startsWith('mcp_hakimem_')) return true
  if (lowerName === 'call_mcp_tool') {
    const lowerServer = String(args?.ServerName ?? args?.serverName ?? '').trim().toLowerCase()
    const lowerInnerTool = String(args?.ToolName ?? args?.toolName ?? '').trim().toLowerCase()
    if (lowerServer.includes('hakimem') || lowerInnerTool.startsWith('memory_')) return true
  }
  return false
}

/**
 * 判断当前会话是否达到触发反思的阈值（实质步数或连续无记忆用户轮次）。
 */
export function shouldScheduleReflect(session, config) {
  if (session?.lastToolWasMemory) return false
  const stepsThreshold = Number.isFinite(config?.reflectSteps) && config.reflectSteps > 0 ? config.reflectSteps : 15
  const turnsThreshold = Number.isFinite(config?.reflectTurns) && config.reflectTurns > 0 ? config.reflectTurns : 7
  return session.consecutiveNonMemorySteps >= stepsThreshold || session.consecutiveNonMemoryTurns >= turnsThreshold
}

export function buildReflectPrompt(store, wsRoot, { mode = 'preinvocation' } = {}) {
  const lang = store.config.promptLang
  const names = store.listProjectNames(wsRoot).all
  const projectList = names.length > 0 ? names.join(' / ') : keyedValue('labels', 'reflect.noProjects', lang)
  const slot = mode === 'stop' ? 'reflect' : 'reflect-preinvocation'
  const prompt = resolveSlotText(slot, { projectList }, lang)
  return `${REFLECT_MARKER}\n${prompt}`
}
