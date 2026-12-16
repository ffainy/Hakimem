import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLUGIN_ROOT } from '../src/paths.mjs'
import { recordLatestContext } from '../src/session.mjs'

function spawnMcpClient(home) {
  const child = spawn(process.execPath, [join(PLUGIN_ROOT, 'scripts', 'mcp-server.mjs')], {
    cwd: PLUGIN_ROOT,
    env: { ...process.env, HAKIMEM_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let buf = ''
  const waiters = new Map()

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.id !== undefined && waiters.has(msg.id)) {
        const resolve = waiters.get(msg.id)
        waiters.delete(msg.id)
        resolve(msg)
      }
    }
  })

  let nextId = 1
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => {
        waiters.delete(id)
        reject(new Error(`MCP timeout for ${method}`))
      }, 5000)
      waiters.set(id, (msg) => {
        clearTimeout(timer)
        resolve(msg)
      })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })

  const close = () =>
    new Promise((resolve) => {
      if (child.exitCode !== null) return resolve()
      child.once('exit', () => resolve())
      child.stdin.end()
      child.kill()
      setTimeout(resolve, 1000)
    })

  return { call, close }
}

test('MCP stdio server handles initialize, tools/list, and all 8 memory tools', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-mcp-'))
  const home = join(root, 'home')
  const ws = join(root, 'ws')
  mkdirSync(join(ws, '.git'), { recursive: true })
  recordLatestContext(home, { conversationId: 'conv-mcp-1', wsRoot: ws, cwd: ws, workspacePaths: [ws] })

  const client = spawnMcpClient(home)
  try {
    const init = await client.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    assert.equal(init.result.serverInfo.name, 'hakimem-memory')

    const list = await client.call('tools/list')
    const names = list.result.tools.map((t) => t.name)
    assert.deepEqual(names, [
      'memory_remember',
      'memory_search',
      'memory_read',
      'memory_update',
      'memory_project',
      'memory_find_similar',
      'memory_dream',
      'memory_status',
    ])

    // Write global user memory + workspace project memory
    const rGlobal = await client.call('tools/call', {
      name: 'memory_remember',
      arguments: { level: 'user', project: '全局', content: '偏好使用简洁中文沟通', keywords: '中文, 沟通, 偏好', importance: 3 },
    })
    assert.equal(rGlobal.result.isError, false)
    assert.match(rGlobal.result.content[0].text, /global \| user/)

    const rWs = await client.call('tools/call', {
      name: 'memory_remember',
      arguments: { level: 'project', subcategory: 'decisions', project: 'hakimem', content: '使用 Node 25 内置 node:sqlite 零依赖实现', keywords: ['sqlite', '零依赖', '架构', 'Node25'], importance: 3 },
    })
    assert.equal(rWs.result.isError, false)
    assert.match(rWs.result.content[0].text, /workspace \| project/)
    const idMatch = rWs.result.content[0].text.match(/id=([0-9a-z-]+)/)
    assert.ok(idMatch)
    const wsMemId = idMatch[1]

    const searchRes = await client.call('tools/call', {
      name: 'memory_search',
      arguments: { query: 'sqlite 零依赖', level: 'project', explain: true },
    })
    assert.match(searchRes.result.content[0].text, new RegExp(wsMemId))
    assert.match(searchRes.result.content[0].text, /bm25=/)

    const readRes = await client.call('tools/call', {
      name: 'memory_read',
      arguments: { id: wsMemId },
    })
    assert.match(readRes.result.content[0].text, /node:sqlite/)

    const projRes = await client.call('tools/call', {
      name: 'memory_project',
      arguments: { project: 'hakimem' },
    })
    assert.match(projRes.result.content[0].text, /【项目：hakimem】/)

    const updRes = await client.call('tools/call', {
      name: 'memory_update',
      arguments: { id: wsMemId, importance: 4 },
    })
    assert.match(updRes.result.content[0].text, /已更新/)

    const simRes = await client.call('tools/call', {
      name: 'memory_find_similar',
      arguments: { id: wsMemId },
    })
    assert.equal(simRes.result.isError, false)

    const beforeDreamRead = await client.call('tools/call', {
      name: 'memory_read',
      arguments: { id: wsMemId },
    })
    const updatedBeforeMatch = beforeDreamRead.result.content[0].text.match(/最后更新：([^\s]+)/)
    assert.ok(updatedBeforeMatch)

    const dreamPrep = await client.call('tools/call', {
      name: 'memory_dream',
      arguments: { action: 'prepare' },
    })
    assert.match(dreamPrep.result.content[0].text, /记忆整理任务/)

    const dreamFinish = await client.call('tools/call', {
      name: 'memory_dream',
      arguments: { action: 'finish', summary: 'test dream' },
    })
    assert.match(dreamFinish.result.content[0].text, /Dream 封存完成/)

    const afterDreamRead = await client.call('tools/call', {
      name: 'memory_read',
      arguments: { id: wsMemId },
    })
    assert.match(afterDreamRead.result.content[0].text, new RegExp(`最后更新：${updatedBeforeMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    assert.match(afterDreamRead.result.content[0].text, /上次确认：/)

    const statusRes = await client.call('tools/call', {
      name: 'memory_status',
      arguments: { action: 'inspect' },
    })
    const st = JSON.parse(statusRes.result.content[0].text)
    assert.equal(st.trustState, 'trusted')
    assert.equal(st.globalStats.counts.user.active, 1)
    assert.equal(st.workspaceStats.counts.project.active, 1)
  } finally {
    await client.close()
    rmSync(root, { recursive: true, force: true })
  }
})
