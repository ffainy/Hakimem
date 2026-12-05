import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryDb } from '../src/db.mjs'
import { PLUGIN_ROOT, globalDbPath, workspaceDbPath } from '../src/paths.mjs'
import { readSession, setCurrentProject } from '../src/session.mjs'
import { HakimemStore } from '../src/store.mjs'

function runHook(event, payload, home, extraEnv = {}) {
  const env = { ...process.env }
  delete env.HAKIMEM_DISABLE_REFLECT
  delete env.HAKIMEM_REFLECT_MODE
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
  const metaTools = ['update_focus', 'update_steps', 'enter_plan_mode', 'exit_plan_mode', 'ask_question']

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
