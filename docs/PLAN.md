# Hakimem 开发计划与决策确认清单

> 本文档定义 `hakimem` 从规划确认到编码、测试及真机验收的分阶段路线图。**在「第 1 节：待确认关键设计决策」全部拍板前，不启动正式编码。**

---

## 1. 待确认关键设计决策（Decision Register）

以下 7 项是架构边界或交互体验的核心决策，请确认默认推荐方案或提出调整意见：

| 编号 | 决策主题 | 推荐方案（默认） | 备选方案 | 影响范围 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **D1** | **双库自动分流边界** | `soul`、`user` 恒存全局库；`fact`/`lesson`/`topic`/`rules` 若 `project` 为 `"全局"`/`"global"`/空串存全局库，带具体项目名存工作区库；`project` 恒存工作区库；工具额外提供可选 `scope: "auto" \| "workspace" \| "global"` 覆盖 | 全部默认存工作区库，仅 `soul`/`user` 存全局库 | `store.mjs`、`tools.mjs`、`rules/AGENTS.md` | **已确认（采用推荐方案）** |
| **D2** | **反思触发机制**（因 AGY `PostToolUse` 不支持 `injectSteps`） | *(已修订，见 [INCIDENT-stop-hook-reflect.md](INCIDENT-stop-hook-reflect.md))* `PostToolUse` 过滤元工具并跨轮累计实质步数，`Stop` 直接放行 `{}` 并按 `reflectSteps`（15）/ `reflectTurns`（7）打标 `reflectPending`，于下一轮 `PreInvocation` 旁白注入反思提醒（默认 `reflectMode: "preinvocation"`，可选 `"stop"` / `"off"`） | 原版 `Stop` `decision:"continue"` 拦截续轮（因会导致 AGY 前端折叠长回复及 ACP/IM 回复污染，已降级为显式 opt-in） | `paths.mjs`、`hooks`、`reflect.mjs`、`session.mjs` | **已修订（迁移至 PreInvocation 延迟注入）** |
| **D3** | **MCP 工具 Eager vs Lazy 策略** | 高频 5 个工具（`memory_remember`、`memory_search`、`memory_read`、`memory_update`、`memory_project`）设 `eager: true` 直调省步数；低频 3 个（`memory_find_similar`、`memory_dream`、`memory_status`）保持 Lazy | 全部 8 个都设 `eager: true`，或全部保持 Lazy | `mcp_config.json`、Token 上下文开销 | **已确认（采用推荐方案）** |
| **D4** | **工作区目录归一化与懒创建** | 以 **Git Repo Root** 为工作区粒度（兼容 worktree，无 `.git` 时回退 `workspacePaths[0]`/`cwd`）；且仅在首次写入工作区记忆时才创建 `<gitRoot>/.hakimem/memory.db`，纯全局闲聊或只读不建空目录 | 严格按 `cwd` 分库，或 `SessionStart` 时立即建空 `.hakimem/memory.db` | `paths.mjs`、`db.mjs`、`trust.mjs` | **已确认（采用推荐方案）** |
| **D5** | **工作区信任门授权方式** | `/hakimem-trust` 设 `disable-model-invocation: true`（仅用户手动斜杠触发或执行本地 CLI），未信任时**仅暂停工作区库**，全局库（`soul`/`user`/全局准则）保持可用 | 未信任时连同全局库一并暂停，或允许模型通过 MCP 工具直接授予信任 | `trust.mjs`、`skills/hakimem-trust` | **已确认（采用推荐方案）** |
| **D6** | **首轮长期记忆快照的注入方式** | `SessionStart` 注入 `systemMessage`（不改写用户首条 prompt）；`PreInvocation` 从 Turn 2 起执行关键词命中 top-2；若遇无关键词或压缩后长对话，在 `memory_search` 中提供按已见排除补足 | 在 Turn 1 的 `PreInvocation` 也执行关键词命中 | `inject.mjs`、`hook.mjs` | **已确认（采用推荐方案）** |
| **D7** | **MCP 多工作区并发路由方式** | 由 `PreToolUse`（无参改写、`decision:"allow"`）写入短 TTL 上下文面包屑 `call-context.json`，MCP Server 按 `(toolName, argsHash)` 精确匹配 `conversationId` 与工作区，辅以 `latest-context.json` 与 `roots/list` 兜底 | 强制在每个 MCP 工具 schema 增加必填 `workspace` 参数让模型传参 | `session.mjs`、`hook.mjs`、`mcp-server.mjs` | **已确认（采用推荐方案）** |

---

## 2. 分阶段开发路线图（Phase 0 ~ Phase 5）

```mermaid
flowchart LR
    P0["Phase 0\n仓库与插件脚手架"] --> P1["Phase 1\n存储与检索核心"]
    P1 --> P2["Phase 2\nMCP Server 与工具"]
    P1 --> P3["Phase 3\nHooks 与注入反思"]
    P2 --> P4["Phase 4\nRules / Skills / 迁移"]
    P3 --> P4
    P4 --> P5["Phase 5\n严格校验与真机联调"]
```

### Phase 0：仓库初始化与插件脚手架
- **目标**：搭建符合 Antigravity 规范的零依赖 Node ESM 插件骨架与测试入口。
- **产出文件**：
  - `git init`、`.gitignore`（忽略 `.hakimem/`、`node_modules/`、`*.log`）
  - `package.json`（`"type": "module"`、`engines: { "node": ">=25.0.0" }`、`"test": "node --test tests/*.test.mjs"`）
  - `plugin.json`（完整标准元数据，严格符合 `schemas/v1/plugin.json`）
  - `assets/logo.svg`（1:1 简洁高对比图标，双主题清晰可读）
- **验收标准**：
  - `agy plugin validate --strict .` 对初始清单与图标检查无错误。

### Phase 1：存储、检索与双库路由核心引擎
- **目标**：实现与 `meow-memory` v0.33.4 行为对齐的底层数据、分词/BM25、信任门与双库调度引擎。
- **产出文件**：
  - `src/paths.mjs`：Git root 查找与 Windows 路径归一化、`HAKIMEM_HOME`、默认配置加载
  - `src/prompts.mjs` & `prompts/zh/*.md`：外置提示词读取器与全部中文文案模板
  - `src/db.mjs`：`node:sqlite` 封装、7 层表 DDL、ID 生成、连接自愈重连、`VACUUM INTO` 增量备份
  - `src/bm25.mjs`：NFKC + CJK bigram + `\p{L}\p{N}` + EN Porter stemmer、BM25 × 艾宾浩斯、`keywordHitScore`（`#122/#126`）、余弦相似度
  - `src/trust.mjs`：工作区信任门注册表、原子写、`created-empty` 自动登记
  - `src/session.mjs`：会话已见账本（`injected`/`searched`/`accessed`/`written`/`projectsQueried`/`currentProject`）、轮次状态机与上下文面包屑读写
  - `src/store.mjs`：双库打开/懒创建、写入自动路由、跨库 ID 定位与 `#62/#123` 歧义守卫、双库联合检索与项目视图合并
  - `tests/db.test.mjs`、`tests/bm25.test.mjs`、`tests/trust.test.mjs`、`tests/store.test.mjs`
- **验收标准**：
  - `node --test tests/db.test.mjs tests/bm25.test.mjs tests/trust.test.mjs tests/store.test.mjs` 全部通过。
  - 验证双库隔离（全局 `soul`/`user` 不落入工作区库）、懒创建（只读不建 `.hakimem/`）、短 ID 歧义拒绝、DF 3% 警告、Jaccard ≥0.8 去重合并。

### Phase 2：零依赖 MCP Server 与 8 个记忆工具
- **目标**：实现纯 Node stdio JSON-RPC 2.0 MCP Server 及完整记忆工具集。
- **产出文件**：
  - `src/mcp-stdio.mjs`：stdio JSON-RPC 2.0 传输层（`initialize`、`tools/list`、`tools/call`、`ping`）
  - `src/tools.mjs`：8 个工具（`memory_remember`、`memory_search`、`memory_read`、`memory_update`、`memory_project`、`memory_find_similar`、`memory_dream`、`memory_status`）及 `#24` 参数通道归一化
  - `scripts/mcp-server.mjs`：可执行入口，连接上下文桥与 `store.mjs`
  - `mcp_config.json`：配置 `memory` Server 与 5 个核心工具 `eager: true`
  - `tests/mcp.test.mjs`
- **验收标准**：
  - 子进程启动 `node scripts/mcp-server.mjs`，通过真实 stdin/stdout JSON-RPC 往返完成握手、`tools/list` 和全部 8 个工具端到端调用测试。

### Phase 3：Lifecycle Hooks 与注入/反思引擎
- **目标**：打通 `SessionStart`、`PreInvocation`、`PreToolUse`、`PostToolUse`、`Stop` 全链路，并保证极端容错。
- **产出文件**：
  - `src/inject.mjs`：首轮快照拼装（含 `#115` 硬边界）、次轮关键词命中注入、外部库一次性安全提示
  - `src/reflect.mjs`：连续步数反思条件判断与 `reflect.md` 渲染
  - `src/dream.mjs`：三轮清单收集（过滤稳定 `rules`）、三轮模板渲染与封存逻辑
  - `scripts/hook.mjs`：统一 Hook 分发入口（全局 `try/catch` 兜底、异常日志、恒返回合法 JSON + `exit 0`）
  - `hooks.json`：按 AGY 官方结构注册 5 个事件
  - `tests/hooks.test.mjs`、`tests/inject-reflect.test.mjs`
- **验收标准**：
  - 黑盒测试模拟连续输入（`SessionStart` → Turn 1 `PreInvocation` → 7 次 `PostToolUse` → `Stop` 触发 `continue` → Turn 2 `PreInvocation` 命中去重），验证重复调用 `PreInvocation` 不重复注入、未信任仓库只注全局库并提示一次、损坏输入/缺库/只读目录均 `exit 0` 平稳放行。

### Phase 4：Rules、Skills 与 DSH 迁移工具
- **目标**：补齐 `always_on` 静态规则、`/dream`、`/hakimem-trust`、`/hakimem-migrate` 技能及配套 CLI。
- **产出文件**：
  - `rules/AGENTS.md`（控制体积精炼，严格 ≤24 KB，常驻指引工具用法与写作准则）
  - `skills/dream/SKILL.md`
  - `skills/hakimem-trust/SKILL.md`（`disable-model-invocation: true`）
  - `skills/hakimem-migrate/SKILL.md`（`disable-model-invocation: true`）
  - `scripts/trust-cli.mjs`（`status` / `trust` / `untrust` / `list`）
  - `scripts/migrate-cli.mjs`（`--dry-run` / `--source` / `--workspace-only`，严格 `{ readOnly: true }`）
  - `tests/migrate.test.mjs`
- **验收标准**：
  - 构造含 `.dsh-meow/memory.db` 的临时测试库（含 `soul`/`user`/全局 `rules`/`project`/`fact`/`lesson`/`topic`），验证只读迁移分流准确、原库无任何修改与残余锁、重复导入幂等。

### Phase 5：全量验收与双端真机联调
- **目标**：通过 AGY 官方严格校验，并在本机实际挂载跑通桌面端与 CLI。
- **产出文件**：
  - `README.md`（安装方式、双库目录说明、命令清单、常见问题）
  - 全量测试通过报告
- **验收标准**：
  1. `node --test tests/*.test.mjs` 100% 通过；
  2. `agy plugin validate --strict .` 退出码 `0`（0 error, 0 warning）；
  3. 挂载至 `~/.gemini/config/plugins/hakimem`（`agy plugin install` 或 Windows NTFS Junction）后，`agy plugin list --json` 识别全部组件；
  4. 在新开会话中实测：首轮记忆注入、MCP 写入/检索、≥7 步触发 `Stop` 反思、`/dream` 三轮整理、外部预置库触发信任门提示及 `/hakimem-trust` 解锁。

---

## 3. 主要技术风险与规避措施

1. **Windows `cmd /c` 执行 Hook 路径/引号/编码问题**：
   - *规避*：Hook 命令统一采用 `node ./scripts/hook.mjs <event>`（依赖 `hooks.json` 自动以 `<plugin-root>` 为 `cwd` 的官方特性），避免路径空格与引号转义问题；脚本内显式指定 UTF-8 读写 `stdin`/`stdout`。
2. **`PreInvocation` 多步工具循环上下文膨胀**：
   - *规避*：严格通过 `awaitingNewTurn` 状态位锁定仅在每轮用户新消息首次模型调用时触发命中，且 `seen.injected` 永久去重。
3. **反思触发造成死循环或误吞回复**：
   - *规避*：默认 `reflectMode: 'preinvocation'` 下 `Stop` 恒返回 `{}` 不再拦截；仅当显式开启 `'stop'` 模式时校验 `terminationReason === 'NO_TOOL_CALL'`、`fullyIdle` 与 `!continuationActive` 并由 `reflect.md` 强制要求完整复述前文，注入/触发前立即清零计数。
4. **多窗口并发写入同一个 `global.db` 或 `memory.db` 锁冲突**：
   - *规避*：双库均开启 `WAL` + `busy_timeout = 5000` + `disk I/O|locked` 自动重连重放机制；会话账本按 `conversationId` 隔离存储。
