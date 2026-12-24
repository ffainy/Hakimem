#!/usr/bin/env node
/**
 * Hakimem MCP Server 可执行入口（stdio JSON-RPC 2.0）。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT } from '../src/paths.mjs'
import { HakimemStore } from '../src/store.mjs'
import { createMemoryTools } from '../src/tools.mjs'
import { McpStdioServer } from '../src/mcp-stdio.mjs'

let version = '0.3.0'
try {
  const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8'))
  if (typeof pkg.version === 'string') version = pkg.version
} catch {
  /* ignore */
}

const store = new HakimemStore()
store.startIdleSweeper({ maxIdleMs: 5 * 60_000, intervalMs: 60_000 })
let server = null
const tools = createMemoryTools(store, {
  getRoots: () => server?.getRoots() ?? [],
})

server = new McpStdioServer({
  name: 'hakimem-memory',
  version,
  tools,
})

const shutdown = () => {
  store.closeAll()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
process.stdin.on('end', () => store.closeAll())

server.start()
