#!/usr/bin/env node
/**
 * Hakimem 工作区信任门管理 CLI。
 * 用法：node scripts/trust-cli.mjs <status|trust|untrust|list> [workspacePath]
 */

import { getHakimemHome, resolveWorkspaceRoot, workspaceDbPath } from '../src/paths.mjs'
import {
  getWorkspaceTrustState,
  listTrustedWorkspaces,
  trustWorkspace,
  untrustWorkspace,
} from '../src/trust.mjs'

const [cmd = 'status', targetArg] = process.argv.slice(2)
const home = getHakimemHome()

if (cmd === 'list') {
  const list = listTrustedWorkspaces(home)
  console.log(JSON.stringify({ home, count: list.length, trusted: list }, null, 2))
  process.exit(0)
}

const wsRoot = resolveWorkspaceRoot({ explicitWorkspace: targetArg || process.cwd(), cwd: process.cwd() })
if (!wsRoot) {
  console.error('无法解析有效工作区路径。')
  process.exit(1)
}

if (cmd === 'status') {
  const state = getWorkspaceTrustState(wsRoot, home)
  console.log(
    JSON.stringify(
      {
        workspaceRoot: wsRoot,
        workspaceDbPath: workspaceDbPath(wsRoot),
        trustState: state,
        home,
      },
      null,
      2,
    ),
  )
} else if (cmd === 'trust') {
  const ok = trustWorkspace(wsRoot, 'hakimem-trust-cli', home)
  if (!ok) {
    console.error(`写入信任注册表失败：${wsRoot}`)
    process.exit(1)
  }
  console.log(`✅ 已信任工作区：${wsRoot}（记忆注入/检索/写入已恢复，立即生效）`)
} else if (cmd === 'untrust') {
  const ok = untrustWorkspace(wsRoot, home)
  if (!ok) {
    console.error(`移除信任记录失败：${wsRoot}`)
    process.exit(1)
  }
  console.log(`已移除工作区信任：${wsRoot}`)
} else {
  console.error(`未知子命令: ${cmd}（支持 status | trust | untrust | list）`)
  process.exit(1)
}
