#!/usr/bin/env node
/**
 * Hakimem 工作区信任门管理 CLI。
 * 用法：node scripts/trust-cli.mjs <status|trust|untrust|list> [workspacePath]
 */

import { getHakimemHome, loadConfig, resolveWorkspaceRoot, workspaceDbPath } from '../src/paths.mjs'
import { fillTemplate, keyedValue } from '../src/prompts.mjs'
import {
  getWorkspaceTrustState,
  listTrustedWorkspaces,
  trustWorkspace,
  untrustWorkspace,
} from '../src/trust.mjs'

const [cmd = 'status', targetArg] = process.argv.slice(2)
const home = getHakimemHome()
const lang = loadConfig(home).promptLang
const L = (key, params) => fillTemplate(keyedValue('labels', key, lang), params)

if (cmd === 'list') {
  const list = listTrustedWorkspaces(home)
  console.log(JSON.stringify({ home, count: list.length, trusted: list }, null, 2))
  process.exit(0)
}

const wsRoot = resolveWorkspaceRoot({ explicitWorkspace: targetArg || process.cwd(), cwd: process.cwd() })
if (!wsRoot) {
  console.error(L('cli.error.invalidWorkspace'))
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
    console.error(L('cli.trust.writeFailed', { path: wsRoot }))
    process.exit(1)
  }
  console.log(L('cli.trust.granted', { path: wsRoot }))
} else if (cmd === 'untrust') {
  const ok = untrustWorkspace(wsRoot, home)
  if (!ok) {
    console.error(L('cli.trust.removeFailed', { path: wsRoot }))
    process.exit(1)
  }
  console.log(L('cli.trust.removed', { path: wsRoot }))
} else {
  console.error(L('cli.error.unknownCommand', { cmd }))
  process.exit(1)
}
