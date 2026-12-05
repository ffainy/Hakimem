---
name: hakimem-migrate
description: >-
  Read-only import memories from a legacy DSH .dsh-meow/memory.db into Hakimem dual-layer databases.
  Use only when explicitly invoked via /hakimem-migrate.
disable-model-invocation: true
---

# /hakimem-migrate — DSH 老记忆只读迁移

从老仓库的 `.dsh-meow/memory.db` 以**严格只读**方式导入记忆到 `hakimem`（`soul`/`user`/全局条目自动分流至 `~/.gemini/config/hakimem/global.db`，项目专属条目导入 `<gitRoot>/.hakimem/memory.db`），不修改、不锁死原 DSH 库，支持重复执行幂等跳过。

执行脚本时，请先根据当前 `SKILL.md` 所在路径定位 `<pluginRoot>`（向上两级目录，全局安装默认路径为 `~/.gemini/config/plugins/hakimem`），并显式传入 `<workspacePath>`，不要在项目目录中直接用相对路径 `../../scripts/...`：

1. **先预览（Dry-run）**：
   ```bash
   node "<pluginRoot>/scripts/migrate-cli.mjs" --workspace "<workspacePath>" --dry-run
   ```
   （Windows PowerShell 示例：`node "$env:USERPROFILE\.gemini\config\plugins\hakimem\scripts\migrate-cli.mjs" --workspace "<workspacePath>" --dry-run`）
   向用户展示各层待导入数量及全局库/工作区库分流结果。
2. **确认后执行导入**：
   ```bash
   node "<pluginRoot>/scripts/migrate-cli.mjs" --workspace "<workspacePath>"
   ```
   - 如需指定自定义源库路径，加 `--source "<path/to/.dsh-meow/memory.db>"`；
   - 如用户明确要求全部留在工作区库不分流至全局库，加 `--workspace-only`。
