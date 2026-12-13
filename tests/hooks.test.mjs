import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryDb } from '../src/db.mjs'
import { PLUGIN_ROOT, globalDbPath, workspaceDbPath } from '../src/paths.mjs'
import { consumePreToolContext, readSession, setCurrentProject } from '../src/session.mjs'
import { HakimemStore } from '../src/store.mjs'

function runHook(event, payload, home, extraEnv = {}) {
  const env = { ...process.env }
  delete env.HAKIMEM_DISABLE_REFLECT
  delete env.HAKIMEM_REFLECT_MODE
  delete env.HAKIMEM_NOW_MS
  delete env.HAKIMEM_DISABLE_TIME_SENSE
  Object.assign(env, { HAKIMEM_HOME: home }, extraEnv)

  const res = spawnSync(process.execPath, [join(PLUGIN_ROOT, 'scripts', 'hook.mjs'), event], {
    cwd: PLUGIN_ROOT,
    env,
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, `Hook ${event} exited non-zero: ${res.stderr}`)
  return JSON.parse(res.stdout.trim())
}

test('Hooks lifecycle: SessionStart -> Turn1 skip -> 15x PostToolUse -> Stop pass-through -> Turn2 hit + reflect -> dedup -> fail-open', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-hooks-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })

  // Seed global + workspace memories from an earlier session
  const store = new HakimemStore({ home })
  store.getGlobalDb().insert({
    level: 'user',
    content: '用户常驻 Windows 平台并使用 Node 25',
    keywords: ['Windows', 'Node25'],
    importance: 3,
    source_session: 'prev-session',
  })
  const { db: wsDb } = store.getWorkspaceDbForWrite(ws)
  wsDb.insert({
    level: 'lesson',
    content: 'AGY PostToolUse 不支持 injectSteps，反思需延迟到下一轮 PreInvocation',
    keywords: ['PostToolUse', 'injectSteps', '反思', 'PreInvocation', 'Stop Hook'],
    project: 'hakimem',
    importance: 3,
    source_session: 'prev-session',
  })
  store.closeAll()

  const convId = 'conv-lifecycle-1'
  const basePayload = { conversationId: convId, cwd: ws, workspacePaths: [ws] }

  try {
    // 1. SessionStart injects first-turn snapshot
    const s1 = runHook('SessionStart', { ...basePayload, hookEventName: 'SessionStart' }, home)
    assert.equal(s1.injectSteps.length, 1)
    for (const step of s1.injectSteps) {
      assert.deepEqual(Object.keys(step.systemMessage), ['systemMessage'])
    }
    assert.match(s1.injectSteps[0].systemMessage.systemMessage, /长期记忆/)
    assert.match(s1.injectSteps[0].systemMessage.systemMessage, /Windows 平台/)

    // 2. Turn 1 PreInvocation skips keyword hit
    const p1 = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '请检查 PostToolUse injectSteps 反思 PreInvocation' },
      home,
    )
    assert.deepEqual(p1, {})

    // 3. 15 consecutive substantive PostToolUse calls -> Stop passes through and schedules deferred reflection
    for (let i = 0; i < 15; i++) {
      const post = runHook(
        'PostToolUse',
        { ...basePayload, hookEventName: 'PostToolUse', toolCall: { id: `t${i}`, name: 'read_file', args: {} } },
        home,
      )
      assert.deepEqual(post, {})
    }
    const stop1 = runHook(
      'Stop',
      { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false },
      home,
    )
    assert.deepEqual(stop1, {})
    assert.equal(readSession(convId, home).reflectPending, true)

    // 4. Anchor project & Turn 2 PreInvocation injects BOTH keyword hit and deferred reflection once
    setCurrentProject(convId, 'hakimem', home)
    const p2 = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '为什么 PostToolUse 的 injectSteps 不能注入反思' },
      home,
    )
    assert.equal(p2.injectSteps.length, 1)
    for (const step of p2.injectSteps) {
      assert.deepEqual(Object.keys(step.systemMessage), ['systemMessage'])
    }
    assert.match(p2.injectSteps[0].systemMessage.systemMessage, /延迟到下一轮 PreInvocation/)
    assert.match(p2.injectSteps[0].systemMessage.systemMessage, /\[hakimem-reflect\]/)
    assert.equal(readSession(convId, home).reflectPending, false)

    const p2Repeat = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '为什么 PostToolUse 的 injectSteps 不能注入反思' },
      home,
    )
    assert.deepEqual(p2Repeat, {})

    // 5. Malformed stdin fails open with exit 0
    const badPreTool = runHook('PreToolUse', '{broken json', home)
    assert.deepEqual(badPreTool, { decision: 'allow' })
    const badPreInv = runHook('PreInvocation', '{broken json', home)
    assert.deepEqual(badPreInv, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('PostToolUse ignores UI/flow meta-tools and never triggers reflection for 20 meta-tool calls', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-meta-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  const convId = 'conv-meta-1'
  const basePayload = { conversationId: convId, cwd: ws, workspacePaths: [ws] }
  const metaTools = [
    'update_focus',
    'update_steps',
    'enter_plan_mode',
    'exit_plan_mode',
    'ask_question',
    'swarm',
    'run_workflow',
    'search_marketplace',
    'list_resources',
    'read_resource',
  ]

  try {
    runHook('SessionStart', { ...basePayload, hookEventName: 'SessionStart' }, home)
    runHook('PreInvocation', { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: 'hello' }, home)

    for (let i = 0; i < 20; i++) {
      const name = metaTools[i % metaTools.length]
      const res = runHook('PostToolUse', { ...basePayload, hookEventName: 'PostToolUse', toolCall: { id: `m${i}`, name, args: {} } }, home)
      assert.deepEqual(res, {})
    }
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 0)

    const stop1 = runHook('Stop', { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, home)
    assert.deepEqual(stop1, {})
    assert.equal(readSession(convId, home).reflectPending, false)

    const p2 = runHook('PreInvocation', { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: 'next message' }, home)
    assert.deepEqual(p2, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Cross-turn accumulation triggers deferred reflection on Turn 8 PreInvocation after 7 non-memory turns', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-turns-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  const convId = 'conv-turns-1'
  const basePayload = { conversationId: convId, cwd: ws, workspacePaths: [ws] }

  try {
    runHook('SessionStart', { ...basePayload, hookEventName: 'SessionStart' }, home)

    for (let turn = 1; turn <= 7; turn++) {
      const pre = runHook(
        'PreInvocation',
        { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: `无关日常问题 ${turn}` },
        home,
      )
      assert.deepEqual(pre, {})

      if (turn % 2 === 1) {
        runHook('PostToolUse', { ...basePayload, hookEventName: 'PostToolUse', toolCall: { id: `r${turn}`, name: 'read_file', args: {} } }, home)
      }

      const stop = runHook('Stop', { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, home)
      assert.deepEqual(stop, {})
    }

    const sessAfter7 = readSession(convId, home)
    assert.equal(sessAfter7.consecutiveNonMemoryTurns, 7)
    assert.equal(sessAfter7.reflectPending, true)

    const turn8Pre = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '完全没有命中任何记忆关键词的输入' },
      home,
    )
    assert.equal(turn8Pre.injectSteps.length, 1)
    assert.deepEqual(Object.keys(turn8Pre.injectSteps[0].systemMessage), ['systemMessage'])
    assert.match(turn8Pre.injectSteps[0].systemMessage.systemMessage, /\[hakimem-reflect\]/)

    const sessAfter8 = readSession(convId, home)
    assert.equal(sessAfter8.reflectPending, false)
    assert.equal(sessAfter8.consecutiveNonMemoryTurns, 0)
    assert.equal(sessAfter8.consecutiveNonMemorySteps, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('No historical-peak bug and lazy MCP memory tool resets step and turn counters', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-reset-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  const convId = 'conv-reset-1'
  const basePayload = { conversationId: convId, cwd: ws, workspacePaths: [ws] }

  try {
    runHook('SessionStart', { ...basePayload, hookEventName: 'SessionStart' }, home)
    runHook('PreInvocation', { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: 'start task' }, home)

    for (let i = 0; i < 15; i++) {
      runHook('PostToolUse', { ...basePayload, hookEventName: 'PostToolUse', toolCall: { id: `s${i}`, name: 'read_file', args: {} } }, home)
    }

    // Call lazy MCP memory tool via call_mcp_tool
    runHook(
      'PostToolUse',
      {
        ...basePayload,
        hookEventName: 'PostToolUse',
        toolCall: {
          name: 'call_mcp_tool',
          args: { ServerName: 'hakimem_memory', ToolName: 'memory_status', Arguments: {} },
        },
      },
      home,
    )
    // Followed by 1 non-memory tool
    runHook('PostToolUse', { ...basePayload, hookEventName: 'PostToolUse', toolCall: { id: 'tail', name: 'read_file', args: {} } }, home)

    const stop = runHook('Stop', { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, home)
    assert.deepEqual(stop, {})
    assert.equal(readSession(convId, home).reflectPending, false)
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 1)

    const turn2Pre = runHook('PreInvocation', { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: 'follow up' }, home)
    assert.deepEqual(turn2Pre, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Explicit opt-in reflectMode: stop triggers hardened Stop continuation and continuationActive clears cleanly', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-stopmode-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'config.json'), JSON.stringify({ reflectMode: 'stop', reflectSteps: 3 }), 'utf8')

  const convId = 'conv-stop-1'
  const basePayload = { conversationId: convId, cwd: ws, workspacePaths: [ws] }

  try {
    runHook('SessionStart', { ...basePayload, hookEventName: 'SessionStart' }, home)
    runHook('PreInvocation', { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: 'work' }, home)

    for (let i = 0; i < 3; i++) {
      runHook('PostToolUse', { ...basePayload, hookEventName: 'PostToolUse', toolCall: { id: `x${i}`, name: 'read_file', args: {} } }, home)
    }

    const stop1 = runHook(
      'Stop',
      { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false },
      home,
    )
    assert.equal(stop1.decision, 'continue')
    assert.match(stop1.reason, /\[hakimem-reflect\]/)
    assert.match(stop1.reason, /折叠隐藏/)
    assert.match(stop1.reason, /重新输出/)

    const stop2 = runHook(
      'Stop',
      { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: true },
      home,
    )
    assert.deepEqual(stop2, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Env overrides HAKIMEM_DISABLE_REFLECT=1 and HAKIMEM_REFLECT_MODE=off suppress reflection', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-envoff-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'config.json'), JSON.stringify({ reflectMode: 'stop', reflectSteps: 2 }), 'utf8')

  const basePayload = { cwd: ws, workspacePaths: [ws] }

  try {
    for (const [idx, envOverride] of [
      ['c1', { HAKIMEM_DISABLE_REFLECT: '1' }],
      ['c2', { HAKIMEM_REFLECT_MODE: 'off' }],
    ]) {
      const p = { ...basePayload, conversationId: `conv-off-${idx}` }
      runHook('SessionStart', { ...p, hookEventName: 'SessionStart' }, home, envOverride)
      runHook('PreInvocation', { ...p, hookEventName: 'PreInvocation', lastUserInput: 't1' }, home, envOverride)
      for (let i = 0; i < 16; i++) {
        runHook('PostToolUse', { ...p, hookEventName: 'PostToolUse', toolCall: { id: `e${i}`, name: 'read_file', args: {} } }, home, envOverride)
      }
      const stop = runHook('Stop', { ...p, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, home, envOverride)
      assert.deepEqual(stop, {})
      const pre2 = runHook('PreInvocation', { ...p, hookEventName: 'PreInvocation', lastUserInput: 't2' }, home, envOverride)
      assert.deepEqual(pre2, {})
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('SessionStart shows external notice once for untrusted pre-existing .hakimem', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-ext-hook-'))
  const home = join(root, 'home')
  const extWs = join(root, 'ext-repo')
  mkdirSync(join(extWs, '.git'), { recursive: true })
  const seeded = new MemoryDb(workspaceDbPath(extWs))
  seeded.insert({ level: 'fact', content: 'untrusted external fact', project: 'ext', keywords: ['ext'] })
  seeded.close()

  // Ensure global.db exists with 1 user row
  const gdb = new MemoryDb(globalDbPath(home))
  gdb.insert({ level: 'user', content: '全局个人偏好', keywords: ['全局'] })
  gdb.close()

  try {
    const first = runHook('SessionStart', { conversationId: 'ext-c1', cwd: extWs, workspacePaths: [extWs] }, home)
    assert.deepEqual(Object.keys(first.injectSteps[0].systemMessage), ['systemMessage'])
    assert.match(first.injectSteps[0].systemMessage.systemMessage, /外部记忆库安全提示/)
    assert.match(first.injectSteps[0].systemMessage.systemMessage, /全局个人偏好/)
    assert.doesNotMatch(first.injectSteps[0].systemMessage.systemMessage, /untrusted external fact/)

    const second = runHook('SessionStart', { conversationId: 'ext-c2', cwd: extWs, workspacePaths: [extWs] }, home)
    assert.deepEqual(Object.keys(second.injectSteps[0].systemMessage), ['systemMessage'])
    assert.doesNotMatch(second.injectSteps[0].systemMessage.systemMessage, /外部记忆库安全提示/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('In-session idle return notice triggers only past idleGapMinutes, tracks PostToolUse, deduplicates, and tolerates clock rollback', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-time-idle-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  const convId = 'conv-time-idle-1'
  const basePayload = { conversationId: convId, cwd: ws, workspacePaths: [ws] }

  const MIN = 60_000
  const t0 = new Date('2026-12-01T10:00:00').getTime()

  try {
    runHook('SessionStart', { ...basePayload, hookEventName: 'SessionStart' }, home, { HAKIMEM_NOW_MS: String(t0) })
    const p1 = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '第一轮问题' },
      home,
      { HAKIMEM_NOW_MS: String(t0 + 10_000) },
    )
    assert.deepEqual(p1, {})
    runHook('Stop', { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, home, {
      HAKIMEM_NOW_MS: String(t0 + 20_000),
    })

    // 30 minutes later: below 120m threshold -> silent
    const p2 = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '三十分钟后继续' },
      home,
      { HAKIMEM_NOW_MS: String(t0 + 20_000 + 30 * MIN) },
    )
    assert.deepEqual(p2, {})
    const stop2At = t0 + 20_000 + 31 * MIN
    runHook('Stop', { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, home, {
      HAKIMEM_NOW_MS: String(stop2At),
    })

    // 3 hours 15 minutes later: triggers single-line idle notice with idle span & conversation age
    const tReturn = stop2At + (3 * 60 + 15) * MIN
    const p3 = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '三个多小时后回来了' },
      home,
      { HAKIMEM_NOW_MS: String(tReturn) },
    )
    assert.equal(p3.injectSteps.length, 1)
    assert.deepEqual(Object.keys(p3.injectSteps[0].systemMessage), ['systemMessage'])
    const msg = p3.injectSteps[0].systemMessage.systemMessage
    assert.match(msg, /^【时间感知】/)
    assert.match(msg, /3 小时 15 分钟/)
    assert.match(msg, /本会话已持续 3 小时 46 分钟/)

    // Same-turn repeat PreInvocation does not re-inject
    const p3Repeat = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '三个多小时后回来了' },
      home,
      { HAKIMEM_NOW_MS: String(tReturn + 1000) },
    )
    assert.deepEqual(p3Repeat, {})

    // PostToolUse keeps advancing lastActivityAt, preventing false idle trigger
    runHook('Stop', { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, home, {
      HAKIMEM_NOW_MS: String(tReturn + 5_000),
    })
    runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '开始干活' },
      home,
      { HAKIMEM_NOW_MS: String(tReturn + 10_000) },
    )
    runHook(
      'PostToolUse',
      { ...basePayload, hookEventName: 'PostToolUse', toolCall: { id: 'tool1', name: 'read_file', args: {} } },
      home,
      { HAKIMEM_NOW_MS: String(tReturn + 100 * MIN) },
    )
    runHook('Stop', { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, home, {
      HAKIMEM_NOW_MS: String(tReturn + 100 * MIN + 5_000),
    })
    const p5 = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '工具刚跑完半小时' },
      home,
      { HAKIMEM_NOW_MS: String(tReturn + 130 * MIN) },
    )
    assert.deepEqual(p5, {})

    // Clock rollback fails silently without error or injection
    runHook('Stop', { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, home, {
      HAKIMEM_NOW_MS: String(tReturn + 131 * MIN),
    })
    const pRollback = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '时钟倒拨测试' },
      home,
      { HAKIMEM_NOW_MS: String(t0) },
    )
    assert.deepEqual(pRollback, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Cross-session last activity appears in SessionStart for workspace and falls back to global without touching clean workspaces', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-time-cross-'))
  const home = join(root, 'home')
  const ws1 = join(root, 'repo-one')
  const ws2 = join(root, 'repo-two')
  mkdirSync(join(ws1, '.git'), { recursive: true })
  mkdirSync(join(ws2, '.git'), { recursive: true })

  const t0 = new Date('2026-12-01T14:00:00').getTime()
  const tTwoDays = t0 + 10_000 + 2 * 86_400_000

  try {
    // Session A interacts in ws1
    runHook('SessionStart', { conversationId: 'conv-a', cwd: ws1, workspacePaths: [ws1] }, home, {
      HAKIMEM_NOW_MS: String(t0),
    })
    runHook(
      'PreInvocation',
      { conversationId: 'conv-a', cwd: ws1, workspacePaths: [ws1], lastUserInput: 'hello ws1' },
      home,
      { HAKIMEM_NOW_MS: String(t0 + 5_000) },
    )
    runHook('Stop', { conversationId: 'conv-a', cwd: ws1, workspacePaths: [ws1], terminationReason: 'NO_TOOL_CALL' }, home, {
      HAKIMEM_NOW_MS: String(t0 + 10_000),
    })

    // 2 days later, Session B opens in ws1 -> workspace-specific last activity
    const sB = runHook('SessionStart', { conversationId: 'conv-b', cwd: ws1, workspacePaths: [ws1] }, home, {
      HAKIMEM_NOW_MS: String(tTwoDays),
    })
    assert.equal(sB.injectSteps.length, 1)
    assert.match(sB.injectSteps[0].systemMessage.systemMessage, /上次在本工作区互动：2026-12-01 14:00（2 天前）/)

    // 2 days later, Session C opens in clean ws2 -> global fallback and no .hakimem created in ws2
    const sC = runHook('SessionStart', { conversationId: 'conv-c', cwd: ws2, workspacePaths: [ws2] }, home, {
      HAKIMEM_NOW_MS: String(tTwoDays),
    })
    assert.equal(sC.injectSteps.length, 1)
    assert.match(sC.injectSteps[0].systemMessage.systemMessage, /上次跨会话互动：2026-12-01 14:00（2 天前）/)
    assert.equal(existsSync(join(ws1, '.hakimem')), false)
    assert.equal(existsSync(join(ws2, '.hakimem')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Config switches (idleGapMinutes: 0, sessionGapNotice: false) and HAKIMEM_DISABLE_TIME_SENSE=1 disable time notices', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-time-cfg-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  mkdirSync(home, { recursive: true })

  const t0 = new Date('2026-12-01T09:00:00').getTime()
  const HOUR = 3_600_000

  try {
    // Seed prior global/workspace activity
    runHook('SessionStart', { conversationId: 'seed', cwd: ws, workspacePaths: [ws] }, home, {
      HAKIMEM_NOW_MS: String(t0),
    })
    runHook('PreInvocation', { conversationId: 'seed', cwd: ws, workspacePaths: [ws], lastUserInput: 'hi' }, home, {
      HAKIMEM_NOW_MS: String(t0 + 1000),
    })

    // 1. idleGapMinutes: 0 + sessionGapNotice: false
    writeFileSync(join(home, 'config.json'), JSON.stringify({ idleGapMinutes: 0, sessionGapNotice: false }), 'utf8')
    const s1 = runHook('SessionStart', { conversationId: 'c-cfg', cwd: ws, workspacePaths: [ws] }, home, {
      HAKIMEM_NOW_MS: String(t0 + 2 * HOUR),
    })
    assert.doesNotMatch(s1.injectSteps[0].systemMessage.systemMessage, /上次在本工作区互动|上次跨会话互动/)
    runHook('PreInvocation', { conversationId: 'c-cfg', cwd: ws, workspacePaths: [ws], lastUserInput: 't1' }, home, {
      HAKIMEM_NOW_MS: String(t0 + 2 * HOUR + 1000),
    })
    runHook('Stop', { conversationId: 'c-cfg', cwd: ws, workspacePaths: [ws], terminationReason: 'NO_TOOL_CALL' }, home, {
      HAKIMEM_NOW_MS: String(t0 + 2 * HOUR + 2000),
    })
    const p2 = runHook('PreInvocation', { conversationId: 'c-cfg', cwd: ws, workspacePaths: [ws], lastUserInput: 't2' }, home, {
      HAKIMEM_NOW_MS: String(t0 + 7 * HOUR),
    })
    assert.deepEqual(p2, {})

    // 2. HAKIMEM_DISABLE_TIME_SENSE=1 overrides enabled config
    writeFileSync(join(home, 'config.json'), JSON.stringify({ idleGapMinutes: 60, sessionGapNotice: true }), 'utf8')
    const s2 = runHook('SessionStart', { conversationId: 'c-env', cwd: ws, workspacePaths: [ws] }, home, {
      HAKIMEM_NOW_MS: String(t0 + 10 * HOUR),
      HAKIMEM_DISABLE_TIME_SENSE: '1',
    })
    assert.doesNotMatch(s2.injectSteps[0].systemMessage.systemMessage, /上次在本工作区互动|上次跨会话互动/)
    runHook('PreInvocation', { conversationId: 'c-env', cwd: ws, workspacePaths: [ws], lastUserInput: 'e1' }, home, {
      HAKIMEM_NOW_MS: String(t0 + 10 * HOUR + 1000),
      HAKIMEM_DISABLE_TIME_SENSE: '1',
    })
    runHook('Stop', { conversationId: 'c-env', cwd: ws, workspacePaths: [ws], terminationReason: 'NO_TOOL_CALL' }, home, {
      HAKIMEM_NOW_MS: String(t0 + 10 * HOUR + 2000),
      HAKIMEM_DISABLE_TIME_SENSE: '1',
    })
    const pEnv2 = runHook('PreInvocation', { conversationId: 'c-env', cwd: ws, workspacePaths: [ws], lastUserInput: 'e2' }, home, {
      HAKIMEM_NOW_MS: String(t0 + 15 * HOUR),
      HAKIMEM_DISABLE_TIME_SENSE: '1',
    })
    assert.deepEqual(pEnv2, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Case-insensitive Hakimem_memory matching resets counters on eager mcp_Hakimem_* and call_mcp_tool', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-case-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  const convId = 'conv-case-1'
  const basePayload = { conversationId: convId, cwd: ws, workspacePaths: [ws] }

  try {
    runHook('SessionStart', { ...basePayload, hookEventName: 'SessionStart' }, home)
    runHook('PreInvocation', { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: 'start' }, home)

    // Trigger reflectPending via 15 substantive steps + Stop
    for (let i = 0; i < 15; i++) {
      runHook('PostToolUse', { ...basePayload, hookEventName: 'PostToolUse', toolCall: { id: `r${i}`, name: 'read_file', args: {} } }, home)
    }
    runHook('Stop', { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false }, home)
    assert.equal(readSession(convId, home).reflectPending, true)

    // PreToolUse breadcrumb + PostToolUse for real eager tool name mcp_Hakimem_memory_memory_remember (capital H)
    const rememberArgs = { content: '测试大小写匹配', project: 'hakimem', importance: 2 }
    const preTool = runHook(
      'PreToolUse',
      { ...basePayload, hookEventName: 'PreToolUse', toolCall: { name: 'mcp_Hakimem_memory_memory_remember', args: rememberArgs } },
      home,
    )
    assert.deepEqual(preTool, { decision: 'allow' })
    const consumed = consumePreToolContext(home, 'memory_remember', rememberArgs)
    assert.equal(consumed?.conversationId, convId)

    runHook(
      'PostToolUse',
      { ...basePayload, hookEventName: 'PostToolUse', toolCall: { name: 'mcp_Hakimem_memory_memory_remember', args: rememberArgs } },
      home,
    )
    const afterEager = readSession(convId, home)
    assert.equal(afterEager.consecutiveNonMemorySteps, 0)
    assert.equal(afterEager.consecutiveNonMemoryTurns, 0)
    assert.equal(afterEager.reflectPending, false)
    assert.equal(afterEager.lastToolWasMemory, true)
    assert.equal(afterEager.turnUsedMemory, true)

    // Verify call_mcp_tool with ServerName 'Hakimem_memory' (both memory_status and custom_probe to cover server match)
    runHook('PostToolUse', { ...basePayload, hookEventName: 'PostToolUse', toolCall: { name: 'read_file', args: {} } }, home)
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 1)

    runHook(
      'PostToolUse',
      {
        ...basePayload,
        hookEventName: 'PostToolUse',
        toolCall: { name: 'call_mcp_tool', args: { ServerName: 'Hakimem_memory', ToolName: 'memory_status', Arguments: {} } },
      },
      home,
    )
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 0)
    assert.equal(readSession(convId, home).lastToolWasMemory, true)

    runHook('PostToolUse', { ...basePayload, hookEventName: 'PostToolUse', toolCall: { name: 'read_file', args: {} } }, home)
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 1)

    runHook(
      'PostToolUse',
      {
        ...basePayload,
        hookEventName: 'PostToolUse',
        toolCall: { name: 'call_mcp_tool', args: { ServerName: 'Hakimem_memory', ToolName: 'custom_probe', Arguments: {} } },
      },
      home,
    )
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 0)
    assert.equal(readSession(convId, home).lastToolWasMemory, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('PostToolUse fast-path handles >200KB result with decoy JSON/escapes, resets on memory calls, and fails open when malformed', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-fastpath-'))
  const home = join(root, 'home')
  const ws = join(root, 'repo')
  mkdirSync(join(ws, '.git'), { recursive: true })
  const convId = 'conv-fast-1'
  const basePayload = { conversationId: convId, cwd: ws, workspacePaths: [ws] }

  try {
    runHook('SessionStart', { ...basePayload, hookEventName: 'SessionStart' }, home)
    runHook('PreInvocation', { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: 'big payload' }, home)

    // 1. >200KB read_file result containing decoy JSON, wrong conversationId, and escaped quotes (\" and \\")
    const decoyFragment = 'prefix "toolCall":{"name":"mcp_Hakimem_memory_memory_remember"},"conversationId":"wrong" \\"escaped\\" \\\\"double\\\\" '
    const bigResult = decoyFragment.repeat(2000)
    assert.ok(bigResult.length > 200_000)

    const postBigRead = runHook(
      'PostToolUse',
      {
        ...basePayload,
        hookEventName: 'PostToolUse',
        result: bigResult,
        toolCall: { id: 'big1', name: 'read_file', args: { Path: 'huge.log', Content: 'x'.repeat(10_000) } },
      },
      home,
    )
    assert.deepEqual(postBigRead, {})
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 1)
    assert.equal(readSession(convId, home).lastToolWasMemory, false)
    assert.equal(readSession('wrong', home).consecutiveNonMemorySteps, 0)

    // 2. >200KB eager memory_search payload resets counters
    runHook(
      'PostToolUse',
      {
        ...basePayload,
        hookEventName: 'PostToolUse',
        toolCall: { name: 'mcp_Hakimem_memory_memory_search', args: { query: 'test', extra: 'y'.repeat(10_000) } },
        result: bigResult,
      },
      home,
    )
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 0)
    assert.equal(readSession(convId, home).lastToolWasMemory, true)

    // 3. >200KB call_mcp_tool payload with large Arguments + large result resets counters
    runHook('PostToolUse', { ...basePayload, hookEventName: 'PostToolUse', toolCall: { name: 'read_file', args: {} } }, home)
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 1)

    runHook(
      'PostToolUse',
      {
        ...basePayload,
        hookEventName: 'PostToolUse',
        toolCall: {
          name: 'call_mcp_tool',
          args: {
            Arguments: { blob: 'z'.repeat(20_000) },
            ServerName: 'Hakimem_memory',
            ToolName: 'memory_status',
          },
        },
        result: bigResult,
      },
      home,
    )
    assert.equal(readSession(convId, home).consecutiveNonMemorySteps, 0)
    assert.equal(readSession(convId, home).lastToolWasMemory, true)

    // 4. >8KB malformed PostToolUse payload fails open with {} and exit 0
    const badBig = `{"conversationId":"${convId}","result":"unterminated_${'a'.repeat(9000)}`
    const badRes = runHook('PostToolUse', badBig, home)
    assert.deepEqual(badRes, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
