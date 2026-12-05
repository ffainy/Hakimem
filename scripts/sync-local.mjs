#!/usr/bin/env node
/**
 * 将本地开发的 hakimem 插件运行文件同步复制到 ~/.gemini/config/plugins/hakimem（真实目录）。
 * 说明：
 * - Windows 下 Antigravity Language Server 会跳过 NTFS Junction（ReparsePoint），因此用真实目录；
 * - 运行中的 Antigravity 可能占用插件根目录句柄，因此采用原位覆盖同步而非直接删除顶层目录。
 */

import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PLUGIN_ROOT } from '../src/paths.mjs'

const RUNTIME_FILES = new Set([
  'plugin.json',
  'package.json',
  'README.md',
  'mcp_config.json',
  'hooks.json',
])

const RUNTIME_DIRS = new Set([
  'assets',
  'rules',
  'prompts',
  'skills',
  'scripts',
  'src',
])

const targetDir = process.argv[2]?.trim() || join(homedir(), '.gemini', 'config', 'plugins', 'hakimem')

if (existsSync(targetDir)) {
  const st = lstatSync(targetDir)
  if (st.isSymbolicLink()) {
    rmSync(targetDir, { recursive: false, force: true })
  }
}

mkdirSync(targetDir, { recursive: true })

// 清理目标目录中不再需要的旧运行目录/文件（不动顶层目录句柄）
for (const entry of readdirSync(targetDir)) {
  if (!RUNTIME_FILES.has(entry) && !RUNTIME_DIRS.has(entry)) {
    rmSync(join(targetDir, entry), { recursive: true, force: true })
  }
}

for (const file of RUNTIME_FILES) {
  const src = join(PLUGIN_ROOT, file)
  if (existsSync(src)) {
    cpSync(src, join(targetDir, file), { force: true })
  }
}

for (const dir of RUNTIME_DIRS) {
  const src = join(PLUGIN_ROOT, dir)
  const dst = join(targetDir, dir)
  if (existsSync(src)) {
    mkdirSync(dst, { recursive: true })
    cpSync(src, dst, { recursive: true, force: true })
  }
}

console.log(`✅ 已同步 hakimem 运行时文件到真实目录：${targetDir}`)
