/**
 * 零外部依赖 MCP JSON-RPC 2.0 over stdio 传输层。
 * 严格遵循：仅 stdout 输出 JSON-RPC 行；所有诊断写入 stderr。
 */

import { fileURLToPath } from 'node:url'
import { resolveWorkspaceRoot } from './paths.mjs'

export class McpStdioServer {
  constructor({ name, version, tools }) {
    this.name = name
    this.version = version
    this.tools = new Map(tools.map((t) => [t.name, t]))
    this.roots = []
    this.pendingClientReqId = 1
    this.buffer = ''
  }

  getRoots() {
    return this.roots
  }

  send(obj) {
    process.stdout.write(`${JSON.stringify(obj)}\n`)
  }

  sendResult(id, result) {
    this.send({ jsonrpc: '2.0', id, result })
  }

  sendError(id, code, message, data) {
    this.send({
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    })
  }

  async handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return

    // 处理客户端对服务端发起请求的响应（如 roots/list）
    if (msg.id !== undefined && msg.method === undefined) {
      const uris = msg.result?.roots
      if (Array.isArray(uris)) {
        const parsed = []
        for (const r of uris) {
          if (typeof r?.uri === 'string' && r.uri.startsWith('file://')) {
            try {
              const p = fileURLToPath(r.uri)
              const root = resolveWorkspaceRoot({ explicitWorkspace: p })
              if (root) parsed.push(root)
            } catch {
              /* ignore invalid file URI */
            }
          }
        }
        if (parsed.length > 0) this.roots = parsed
      }
      return
    }

    const { id, method, params } = msg
    if (typeof method !== 'string') return

    // 通知（无 id）
    if (id === undefined) {
      if (method === 'notifications/initialized') {
        // 主动探测客户端 roots（若客户端支持会回复，不支持会被忽略）
        this.send({ jsonrpc: '2.0', id: `srv-roots-${this.pendingClientReqId++}`, method: 'roots/list', params: {} })
      }
      return
    }

    try {
      if (method === 'initialize') {
        const clientProto = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05'
        this.sendResult(id, {
          protocolVersion: clientProto,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: this.name,
            version: this.version,
          },
        })
        return
      }

      if (method === 'ping') {
        this.sendResult(id, {})
        return
      }

      if (method === 'tools/list') {
        const list = [...this.tools.values()].map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        }))
        this.sendResult(id, { tools: list })
        return
      }

      if (method === 'tools/call') {
        const toolName = params?.name
        const tool = this.tools.get(toolName)
        if (!tool) {
          this.sendError(id, -32602, `Unknown tool: ${String(toolName)}`)
          return
        }
        try {
          const text = await tool.execute(params?.arguments ?? {})
          this.sendResult(id, {
            content: [{ type: 'text', text: String(text ?? '') }],
            isError: false,
          })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          this.sendResult(id, {
            content: [{ type: 'text', text: message }],
            isError: true,
          })
        }
        return
      }

      this.sendError(id, -32601, `Method not found: ${method}`)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.sendError(id, -32603, message)
    }
  }

  start() {
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => {
      this.buffer += chunk
      let nlIdx
      while ((nlIdx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, nlIdx).replace(/\r$/, '').trim()
        this.buffer = this.buffer.slice(nlIdx + 1)
        if (!line) continue
        try {
          const parsed = JSON.parse(line)
          void this.handleMessage(parsed)
        } catch (err) {
          this.sendError(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    })
  }
}
