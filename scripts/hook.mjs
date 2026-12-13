#!/usr/bin/env node
/**
 * Hakimem Lifecycle Hook 统一入口（SessionStart / PreInvocation / PreToolUse / PostToolUse / Stop）。
 * 容错铁律：任何异常绝不抛出未捕获错误或非零退出——写诊断日志并返回安全 JSON + exit 0。
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parsePostToolUsePayload } from '../src/hook-payload.mjs'
import { getHakimemHome, logsDir, resolveReflectMode, resolveWorkspaceRoot } from '../src/paths.mjs'
import {
  buildReflectPrompt,
  isIgnoredMetaTool,
  isMemoryToolCall,
  shouldScheduleReflect,
} from '../src/reflect.mjs'
import {
  recordActivity,
  recordLatestContext,
  recordPreToolContext,
  sha256Text,
  updateSession,
} from '../src/session.mjs'
import { nowMs } from '../src/time.mjs'

const TOOL_NAMES = [
  'memory_remember',
  'memory_search',
  'memory_read',
  'memory_update',
  'memory_project',
  'memory_find_similar',
  'memory_dream',
  'memory_status',
]

function logHookError(home, eventName, err) {
  try {
    const dir = logsDir(home)
    mkdirSync(dir, { recursive: true })
    const msg = err instanceof Error ? err.stack || err.message : String(err)
    appendFileSync(join(dir, 'hook-errors.log'), `[${new Date().toISOString()}] [${eventName}] ${msg}\n`, 'utf8')
  } catch {
    /* ignore */
  }
}

function safeOutput(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function extractMcpToolAndArgs(toolCall) {
  const name = String(toolCall?.name ?? '')
  const lowerName = name.trim().toLowerCase()
  const rawArgs = toolCall?.args ?? {}
  if (lowerName === 'call_mcp_tool') {
    const innerName = String(rawArgs?.ToolName ?? rawArgs?.toolName ?? '')
    let innerArgs = rawArgs?.Arguments ?? rawArgs?.arguments ?? {}
    if (typeof innerArgs === 'string') {
      try {
        innerArgs = JSON.parse(innerArgs)
      } catch {
        innerArgs = {}
      }
    }
    return { toolName: innerName, args: innerArgs && typeof innerArgs === 'object' ? innerArgs : {} }
  }
  if (lowerName.startsWith('mcp_')) {
    const matched = TOOL_NAMES.find((t) => lowerName.endsWith(`_${t}`) || lowerName === t)
    if (matched) {
      return { toolName: matched, args: rawArgs && typeof rawArgs === 'object' ? rawArgs : {} }
    }
  }
  return null
}

async function runEvent(eventHint) {
  const now = nowMs()
  const rawStdin = readFileSync(0, 'utf8')
  const payload =
    eventHint === 'PostToolUse'
      ? parsePostToolUsePayload(rawStdin)
      : rawStdin.trim()
        ? JSON.parse(rawStdin)
        : {}
  const event = String(payload.hookEventName || eventHint || '')
  const home = getHakimemHome()
  const conversationId = typeof payload.conversationId === 'string' && payload.conversationId.trim()
    ? payload.conversationId.trim()
    : 'default'

  if (event === 'PostToolUse') {
    const toolName = String(payload.toolCall?.name ?? '')
    const toolArgs = payload.toolCall?.args ?? {}
    if (isIgnoredMetaTool(toolName)) {
      return {}
    }
    updateSession(
      conversationId,
      (s) => {
        s.lastToolName = toolName
        s.lastActivityAt = now
        if (isMemoryToolCall(toolName, toolArgs)) {
          s.consecutiveNonMemorySteps = 0
          s.consecutiveNonMemoryTurns = 0
          s.reflectPending = false
          s.lastToolWasMemory = true
          s.turnUsedMemory = true
        } else {
          s.lastToolWasMemory = false
          s.consecutiveNonMemorySteps += 1
        }
      },
      home,
    )
    return {}
  }

  const wsRoot = resolveWorkspaceRoot({
    cwd: payload.cwd,
    workspacePaths: payload.workspacePaths,
  })

  if (event === 'PreToolUse') {
    const extracted = extractMcpToolAndArgs(payload.toolCall)
    if (extracted && TOOL_NAMES.includes(extracted.toolName)) {
      recordPreToolContext(home, {
        toolName: extracted.toolName,
        args: extracted.args,
        conversationId,
        wsRoot,
        cwd: payload.cwd ?? null,
        workspacePaths: payload.workspacePaths ?? [],
      })
    }
    return { decision: 'allow' }
  }

  const [{ HakimemStore }, { buildFirstTurnSnapshot, buildIdleReturnNotice, buildTurnHitInjection }] = await Promise.all([
    import('../src/store.mjs'),
    import('../src/inject.mjs'),
  ])
  const store = new HakimemStore({ home })
  try {
    if (event === 'SessionStart') {
      recordLatestContext(home, {
        conversationId,
        wsRoot,
        cwd: payload.cwd ?? null,
        workspacePaths: payload.workspacePaths ?? [],
      })
      updateSession(
        conversationId,
        (s) => {
          s.turnSeq = 0
          s.awaitingNewTurn = true
          s.consecutiveNonMemorySteps = 0
          s.consecutiveNonMemoryTurns = 0
          s.lastToolName = null
          s.lastToolWasMemory = false
          s.turnUsedMemory = false
          s.reflectPending = false
          s.reflectedTurnSeq = 0
          s.sessionStartedAt = now
          s.firstUserAt = null
          s.lastUserAt = null
          s.lastActivityAt = now
        },
        home,
      )
      const snapshot = buildFirstTurnSnapshot(store, wsRoot, conversationId, { now })
      if (!snapshot) return {}
      // 注意：不可在 systemMessage 中附带非空 metadata，否则 AGY 宿主 ScrubInternalFields 会 Go panic 丢弃整条注入
      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: snapshot.text,
            },
          },
        ],
      }
    }

    if (event === 'PreInvocation') {
      recordLatestContext(home, {
        conversationId,
        wsRoot,
        cwd: payload.cwd ?? null,
        workspacePaths: payload.workspacePaths ?? [],
      })
      const userText = typeof payload.lastUserInput === 'string' ? payload.lastUserInput : ''
      const userHash = userText ? sha256Text(userText) : null
      const reflectMode = resolveReflectMode(store.config)

      let isNewUserTurn = false
      let currentTurnSeq = 0
      let shouldInjectReflect = false
      let prevLastActivityAt = null
      let startedAt = null
      updateSession(
        conversationId,
        (s) => {
          prevLastActivityAt = s.lastActivityAt
          const promptChanged = Boolean(userHash && s.lastUserInputHash && userHash !== s.lastUserInputHash)
          if (s.awaitingNewTurn || promptChanged) {
            // 兜底：若上一轮未正常触发 Stop（如中断），在跨入新轮次时补记轮次与待反思标记
            if (!s.awaitingNewTurn && s.turnSeq >= 1) {
              if (!s.turnUsedMemory) {
                s.consecutiveNonMemoryTurns += 1
              } else {
                s.consecutiveNonMemoryTurns = 0
              }
              if (reflectMode === 'preinvocation' && shouldScheduleReflect(s, store.config)) {
                s.reflectPending = true
              }
            }

            isNewUserTurn = true
            s.turnSeq += 1
            s.awaitingNewTurn = false
            s.turnUsedMemory = false
            s.lastToolWasMemory = false
            s.lastToolName = null
            if (userHash) s.lastUserInputHash = userHash
            if (!s.sessionStartedAt) s.sessionStartedAt = now
            if (!s.firstUserAt) s.firstUserAt = now
            s.lastUserAt = now
            startedAt = s.firstUserAt ?? s.sessionStartedAt

            if (reflectMode === 'preinvocation' && s.turnSeq >= 2 && s.reflectPending) {
              shouldInjectReflect = true
              s.reflectPending = false
              s.consecutiveNonMemorySteps = 0
              s.consecutiveNonMemoryTurns = 0
              s.reflectedTurnSeq = s.turnSeq
            } else if (reflectMode !== 'preinvocation') {
              s.reflectPending = false
            }
          }
          s.lastActivityAt = now
          currentTurnSeq = s.turnSeq
        },
        home,
      )

      if (isNewUserTurn) {
        recordActivity(home, { conversationId, wsRoot, now })
      }

      // Turn 1 不跑关键词命中与延迟反思注入（对齐首轮只注入长期记忆快照）
      if (!isNewUserTurn || currentTurnSeq <= 1) {
        return {}
      }

      const idleNotice = buildIdleReturnNotice(store, { prevLastActivityAt, startedAt, now })
      const hitBlock = userText.trim() ? buildTurnHitInjection(store, wsRoot, conversationId, userText) : null
      const reflectText = shouldInjectReflect
        ? buildReflectPrompt(store, wsRoot, { mode: 'preinvocation' })
        : null
      const combined = [idleNotice, hitBlock?.text, reflectText].filter(Boolean).join('\n\n---\n\n')
      if (!combined) return {}
      // 注意：不可在 systemMessage 中附带非空 metadata，否则 protojson 报类型错或 AGY 宿主 ScrubInternalFields 会 Go panic 丢弃整条注入
      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: combined,
            },
          },
        ],
      }
    }

    if (event === 'Stop') {
      const reflectMode = resolveReflectMode(store.config)
      const reason = String(payload.terminationReason ?? 'NO_TOOL_CALL')
      const continuationActive = payload.continuationActive === true
      const fullyIdle = payload.fullyIdle !== false

      let shouldReflectStop = false
      updateSession(
        conversationId,
        (s) => {
          if (reason === 'NO_TOOL_CALL' && fullyIdle && !continuationActive) {
            if (!s.turnUsedMemory) {
              s.consecutiveNonMemoryTurns += 1
            } else {
              s.consecutiveNonMemoryTurns = 0
            }

            if (
              reflectMode === 'stop' &&
              !s.lastToolWasMemory &&
              s.reflectedTurnSeq !== s.turnSeq &&
              shouldScheduleReflect(s, store.config)
            ) {
              shouldReflectStop = true
              s.reflectedTurnSeq = s.turnSeq
              s.consecutiveNonMemorySteps = 0
              s.consecutiveNonMemoryTurns = 0
              s.reflectPending = false
            } else {
              if (reflectMode === 'preinvocation' && shouldScheduleReflect(s, store.config)) {
                s.reflectPending = true
              } else if (reflectMode === 'off') {
                s.reflectPending = false
              }
              s.awaitingNewTurn = true
              s.lastToolName = null
              s.lastToolWasMemory = false
            }
          } else {
            s.awaitingNewTurn = true
            s.lastToolName = null
            s.lastToolWasMemory = false
          }
          s.lastActivityAt = now
        },
        home,
      )
      recordActivity(home, { conversationId, wsRoot, now })

      if (shouldReflectStop) {
        return {
          decision: 'continue',
          reason: buildReflectPrompt(store, wsRoot, { mode: 'stop' }),
        }
      }
      return {}
    }

    return {}
  } finally {
    store.closeAll()
  }
}

const eventArg = process.argv[2] || ''
try {
  const result = await runEvent(eventArg)
  safeOutput(result)
} catch (err) {
  logHookError(getHakimemHome(), eventArg || 'unknown', err)
  safeOutput(eventArg === 'PreToolUse' ? { decision: 'allow' } : {})
}
process.exit(0)
