#!/usr/bin/env node
/**
 * Hakimem Lifecycle Hook 统一入口（SessionStart / PreInvocation / PreToolUse / PostToolUse / Stop）。
 * 容错铁律：任何异常绝不抛出未捕获错误或非零退出——写诊断日志并返回安全 JSON + exit 0。
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildFirstTurnSnapshot, buildTurnHitInjection } from '../src/inject.mjs'
import { getHakimemHome, logsDir, resolveWorkspaceRoot } from '../src/paths.mjs'
import { buildReflectPrompt, isMemoryToolCall } from '../src/reflect.mjs'
import {
  recordLatestContext,
  recordPreToolContext,
  sha256Text,
  updateSession,
} from '../src/session.mjs'
import { HakimemStore } from '../src/store.mjs'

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
  const rawArgs = toolCall?.args ?? {}
  if (name === 'call_mcp_tool') {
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
  if (name.startsWith('mcp_')) {
    const matched = TOOL_NAMES.find((t) => name.endsWith(`_${t}`) || name === t)
    if (matched) {
      return { toolName: matched, args: rawArgs && typeof rawArgs === 'object' ? rawArgs : {} }
    }
  }
  return null
}

function runEvent(eventHint) {
  const rawStdin = readFileSync(0, 'utf8')
  const payload = rawStdin.trim() ? JSON.parse(rawStdin) : {}
  const event = String(payload.hookEventName || eventHint || '')
  const home = getHakimemHome()
  const conversationId = typeof payload.conversationId === 'string' && payload.conversationId.trim()
    ? payload.conversationId.trim()
    : 'default'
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

  if (event === 'PostToolUse') {
    const toolName = String(payload.toolCall?.name ?? '')
    const toolArgs = payload.toolCall?.args ?? {}
    updateSession(
      conversationId,
      (s) => {
        s.lastToolName = toolName
        if (isMemoryToolCall(toolName, toolArgs)) {
          s.consecutiveNonMemorySteps = 0
        } else {
          s.consecutiveNonMemorySteps += 1
          if (s.consecutiveNonMemorySteps > s.maxConsecutiveSteps) {
            s.maxConsecutiveSteps = s.consecutiveNonMemorySteps
          }
        }
      },
      home,
    )
    return {}
  }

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
          s.maxConsecutiveSteps = 0
          s.lastToolName = null
        },
        home,
      )
      const snapshot = buildFirstTurnSnapshot(store, wsRoot, conversationId)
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

      let isNewUserTurn = false
      let currentTurnSeq = 0
      updateSession(
        conversationId,
        (s) => {
          const promptChanged = Boolean(userHash && s.lastUserInputHash && userHash !== s.lastUserInputHash)
          if (s.awaitingNewTurn || promptChanged) {
            isNewUserTurn = true
            s.turnSeq += 1
            s.awaitingNewTurn = false
            s.consecutiveNonMemorySteps = 0
            s.maxConsecutiveSteps = 0
            s.lastToolName = null
            if (userHash) s.lastUserInputHash = userHash
          }
          currentTurnSeq = s.turnSeq
        },
        home,
      )

      // Turn 1 不跑关键词命中（对齐 meow-memory：首轮只注入长期记忆快照）
      if (!isNewUserTurn || currentTurnSeq <= 1 || !userText.trim()) {
        return {}
      }

      const hitBlock = buildTurnHitInjection(store, wsRoot, conversationId, userText)
      if (!hitBlock) return {}
      // 注意：不可在 systemMessage 中附带非空 metadata，否则 protojson 报类型错或 AGY 宿主 ScrubInternalFields 会 Go panic 丢弃整条注入
      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: hitBlock.text,
            },
          },
        ],
      }
    }

    if (event === 'Stop') {
      const reason = String(payload.terminationReason ?? 'NO_TOOL_CALL')
      const continuationActive = payload.continuationActive === true
      const fullyIdle = payload.fullyIdle !== false

      let shouldReflect = false
      updateSession(
        conversationId,
        (s) => {
          const threshold = store.config.reflectTurns
          const lastIsMem = isMemoryToolCall(s.lastToolName, {})
          if (
            reason === 'NO_TOOL_CALL' &&
            fullyIdle &&
            !continuationActive &&
            s.maxConsecutiveSteps >= threshold &&
            !lastIsMem &&
            s.reflectedTurnSeq !== s.turnSeq
          ) {
            shouldReflect = true
            s.reflectedTurnSeq = s.turnSeq
            s.consecutiveNonMemorySteps = 0
            s.maxConsecutiveSteps = 0
          } else {
            s.awaitingNewTurn = true
            s.consecutiveNonMemorySteps = 0
            s.maxConsecutiveSteps = 0
            s.lastToolName = null
          }
        },
        home,
      )

      if (shouldReflect) {
        return {
          decision: 'continue',
          reason: buildReflectPrompt(store, wsRoot),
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
  const result = runEvent(eventArg)
  safeOutput(result)
} catch (err) {
  logHookError(getHakimemHome(), eventArg || 'unknown', err)
  safeOutput(eventArg === 'PreToolUse' ? { decision: 'allow' } : {})
}
process.exit(0)
