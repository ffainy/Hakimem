import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryDb } from '../src/db.mjs'
import { PLUGIN_ROOT, globalDbPath, workspaceDbPath } from '../src/paths.mjs'
import { setCurrentProject } from '../src/session.mjs'
import { HakimemStore } from '../src/store.mjs'

function runHook(event, payload, home) {
  const res = spawnSync(process.execPath, [join(PLUGIN_ROOT, 'scripts', 'hook.mjs'), event], {
    cwd: PLUGIN_ROOT,
    env: { ...process.env, HAKIMEM_HOME: home },
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, `Hook ${event} exited non-zero: ${res.stderr}`)
  return JSON.parse(res.stdout.trim())
}

test('Hooks lifecycle: SessionStart -> Turn1 skip -> 7x PostToolUse -> Stop reflect -> Turn2 hit dedup -> fail-open', () => {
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
    content: 'AGY PostToolUse 不支持 injectSteps，反思需走 Stop Hook',
    keywords: ['PostToolUse', 'injectSteps', '反思', 'Stop', 'Hook'],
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
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '请检查 PostToolUse injectSteps 反思 Hook' },
      home,
    )
    assert.deepEqual(p1, {})

    // 3. 7 consecutive non-memory PostToolUse calls -> Stop triggers reflection
    for (let i = 0; i < 7; i++) {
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
    assert.equal(stop1.decision, 'continue')
    assert.match(stop1.reason, /\[hakimem-reflect\]/)

    // 4. Subsequent Stop with continuationActive=true stops cleanly
    const stop2 = runHook(
      'Stop',
      { ...basePayload, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: true },
      home,
    )
    assert.deepEqual(stop2, {})

    // 5. Anchor project & Turn 2 PreInvocation hits keyword memory once, second call in same turn skips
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
    assert.match(p2.injectSteps[0].systemMessage.systemMessage, /Stop Hook/)

    const p2Repeat = runHook(
      'PreInvocation',
      { ...basePayload, hookEventName: 'PreInvocation', lastUserInput: '为什么 PostToolUse 的 injectSteps 不能注入反思' },
      home,
    )
    assert.deepEqual(p2Repeat, {})

    // 6. Malformed stdin fails open with exit 0
    const badPreTool = runHook('PreToolUse', '{broken json', home)
    assert.deepEqual(badPreTool, { decision: 'allow' })
    const badPreInv = runHook('PreInvocation', '{broken json', home)
    assert.deepEqual(badPreInv, {})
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
