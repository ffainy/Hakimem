---
name: hakimem-trust
description: >-
  Inspect or grant trust for a workspace's pre-existing .hakimem memory database on this machine.
  Use only when explicitly invoked via /hakimem-trust.
disable-model-invocation: true
---

# /hakimem-trust — 工作区记忆库信任管理

当工作区自带非本机创建的 `.hakimem/memory.db` 时，hakimem 默认暂停该工作区库的注入、检索与写入（全局库仍正常工作）。

执行脚本时，请先根据当前 `SKILL.md` 所在路径定位 `<pluginRoot>`（向上两级目录，全局安装默认路径为 `~/.gemini/config/plugins/hakimem`），并显式传入 `<workspacePath>`，不要在项目目录中直接用相对路径 `../../scripts/...`：

1. 查看当前工作区信任状态：
   ```bash
   node "<pluginRoot>/scripts/trust-cli.mjs" status "<workspacePath>"
   ```
   （Windows PowerShell 示例：`node "$env:USERPROFILE\.gemini\config\plugins\hakimem\scripts\trust-cli.mjs" status "<workspacePath>"`）
2. 与用户确认该 `.hakimem/` 目录确实属于用户本人（例如换机迁移或恢复备份）后，再授予信任：
   ```bash
   node "<pluginRoot>/scripts/trust-cli.mjs" trust "<workspacePath>"
   ```
3. 如需撤销信任或查看全部已信任列表：
   - 撤销：`node "<pluginRoot>/scripts/trust-cli.mjs" untrust "<workspacePath>"`
   - 列表：`node "<pluginRoot>/scripts/trust-cli.mjs" list`

执行后立即生效，无需重启 Antigravity。
