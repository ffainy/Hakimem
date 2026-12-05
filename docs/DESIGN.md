# Hakimem 架构设计文档（v1.0 草案）

> 目标：为 Antigravity（App / CLI / IDE）打造原生全局跨工作区记忆插件 **`hakimem`**（Hakimi + Memory），1:1 复刻 `meow-memory`（`v0.33.4`）的核心记忆体验，并升级为**当前工作区独立库 + 跨工作区全局库**双层隔离架构。

---

## 1. 项目定位与设计目标

### 1.1 核心目标
1. **全局挂载、全机生效**：插件通过 `~/.gemini/config/plugins.json` 挂载或安装于 `~/.gemini/config/plugins/hakimem/` 后，本机所有 Antigravity 工作区与无工作区会话自动挂载生效。
2. **双层记忆隔离**：
   - **工作区独立库**（`<gitRoot>/.hakimem/memory.db`）：按 Git 仓库根目录归一化隔离，存放项目专属记忆（`project`、项目专属 `fact`/`lesson`/`topic`/`rules`）。
   - **跨工作区全局库**（`~/.gemini/config/hakimem/global.db`）：存放跨仓库复用的个人记忆（`soul`、`user`、全局 `rules`、全局 `fact`/`lesson`/`topic`）。
3. **1:1 复刻 `meow-memory` 核心机制**：
   - 七层记忆模型（`soul` / `user` / `project` / `fact` / `lesson` / `topic` / `rules`）；
   - `SessionStart` 首轮长期记忆快照注入（不改写用户首条 prompt，首轮不跑关键词命中）；
   - `PreInvocation` 次轮起关键词命中 top-2（严格按会话去重，避免上下文重复堆积）；
   - `PostToolUse` 过滤 UI/流程元工具并跨轮累计实质步数 + `Stop` 放行打标 + 次轮 `PreInvocation` 延迟注入反思提醒（默认 `reflectMode: "preinvocation"`，可选 `"stop"` / `"off"`）；
   - 常驻静态 `rules/AGENTS.md`（KV 缓存友好）；
   - `/dream` 三轮整理（原子记忆 / topic / 项目总结）；
   - 外部工作区 `.hakimem` 信任门（`/hakimem-trust`）与 DSH 老库只读迁移（`/hakimem-migrate`）。
4. **零外部依赖、零构建即用**：基于本机 Node.js（`v25.7.0`）ESM 与内置 `node:sqlite`（`DatabaseSync`），MCP Server 直接用纯 Node ESM 实现 JSON-RPC 2.0 over stdio。无需 `npm install`、无需原生编译、无需打包即可通过 `agy plugin install` 安装运行。
5. **默认中文、文案解耦**：内置提示词、工具描述、注入框架词默认使用中文，沿用 `meow-memory` 外置 Markdown 键值包结构（`prompts/zh/`），方便后续扩展多语言。

---

## 2. Antigravity 官方插件规范核对与约束清单

本设计严格对齐 Antigravity 官方插件、Hook、MCP、Rules 与 Skills 规范（本地内置规范 + `antigravity.google/docs/*.md`），关键约束如下：

### 2.1 清单与目录结构约束
- **`plugin.json`**：位于插件根目录，遵循 `https://antigravity.google/schemas/v1/plugin.json`（`additionalProperties: false`），仅允许标准字段（`name`、`displayName`、`version`、`description`、`logo`、`suggestedPrompts` [≤3]、`author`、`homepage`、`repository`、`license`、`keywords`、`skills`、`disabled`）。**绝不添加未知顶层字段**，否则会触发 `agy plugin validate --strict` 警告或被静默丢弃。
- **根目录放置要求**：原生 Antigravity 插件必须将 `hooks.json` 与 `mcp_config.json` 直接放在 `<plugin-root>/` 根目录（而非 `hooks/` 子目录）。
- **避免多工具文件名冲突**：**不要在插件根目录放置 `AGENTS.md` 或 `.mcp.json`**。插件常驻规则必须放在 `rules/AGENTS.md`；根 `AGENTS.md` 会被 Antigravity 忽略并导致 `agy plugin validate --strict` 报错/告警。

### 2.2 `mcp_config.json` 规范与能力
- 支持 `${PLUGIN_ROOT}` 与 `${PLUGIN_DATA}` 变量展开（`args`、`cwd`、`env`），进程环境变量中同时自动注入 `PLUGIN_ROOT` 与 `PLUGIN_DATA`。
- 服务器标识 `memory` 在运行时会被宿主命名空间化为 `hakimem_memory`（对应 eager 工具名为 `mcp_hakimem_memory_<tool>` 或通过 `call_mcp_tool` 调用）。
- **Eager vs Lazy 加载**：
  - 默认所有 MCP 工具为 Lazy-load（仅注入名称列表，调用前需读磁盘 schema JSON 再走 `call_mcp_tool`）；
  - 可通过 `tools.<toolName>.eager: true` 将高频核心工具预注册为直调工具，减少一轮 schema 读取开销。

### 2.3 `hooks.json` 规范与实测关键差异
| 事件 | 配置结构 | 关键输入字段 | 支持的输出能力 | 关键约束与坑点 |
| :--- | :--- | :--- | :--- | :--- |
| `SessionStart` | 扁平 handler 数组 | `conversationId`, `workspacePaths`, `cwd`, `lastUserInput`, `modelName` | `injectSteps`（`systemMessage` 等） | 仅在新会话开始、首次模型调用前触发一次 |
| `PreInvocation` | 扁平 handler 数组 | 同上 + `invocationNum`, `initialNumSteps` | `injectSteps`, `terminationBehavior` | **同轮工具循环中每次调用模型都会触发**，且 `injectSteps` 会持久化留在会话历史！必须区分新用户轮次并严格去重；同时承担 `reflectPending` 延迟反思提醒注入 |
| `PreToolUse` | 分组 `{ matcher, hooks }` | 同上 + `toolCall.{id, name, args}`, `stepIdx` | `decision`, `reason`, `overwrite`, `permissionOverrides` | 匹配工具名如 `call_mcp_tool\|mcp_.*`；非零退出会记录错误，不可滥用 `overwrite`（会给工具结果加重写提示） |
| `PostToolUse` | 分组 `{ matcher, hooks }` | 同上 + `toolCall`, `stepIdx`, `error` | **仅 `{}`（不支持 `injectSteps`）** | 无法读取工具返回值，也无法在 `PostToolUse` 直接注入反思消息；需过滤 UI/流程元工具后跨轮累计实质步数 |
| `Stop` | 扁平 handler 数组 | 同上 + `executionNum`, `terminationReason`, `fullyIdle`, `continuationActive` | `decision` (`"continue"`), `reason` | 默认模式仅用于回合结束打标 `reflectPending` 并直接返回 `{}`（避免 AGY 前端折叠吞正文及 ACP 回复污染）；仅在显式配置 `reflectMode="stop"` 时才发 `continue` |

> **Hook 容错铁律**（来自卸载 `antigravity-pet` 的教训）：
> - `hooks.json` 以 `<plugin-root>` 为 `cwd` 执行，使用相对路径 `node ./scripts/hook.mjs <event>`（Windows 下由 `cmd /c` 拉起）。
> - 所有 Hook 入口最外层必须包裹完整 `try/catch`：库未初始化、权限异常、JSON 解析失败或超时风险时，仅追加日志到 `logs/hook-errors.log`，并**永远返回合法安全 JSON（`{}` 或 `{"decision":"allow"}`）且以 `exit 0` 退出**，绝不卡死或阻断用户正常对话。

### 2.4 Rules 与 Skills 规范
- **`rules/AGENTS.md`**：无需 YAML frontmatter，插件启用时始终激活（`always_on`）。单文件硬上限 `24,000` 字节，且与全局其他 `always_on` 规则共享 `20,000` tokens 预算。因此 `rules/AGENTS.md` 必须精炼恒定，作为静态行为规范与工具使用指南（保持 prompt 缓存前缀稳定）。
- **`skills/<name>/SKILL.md`**：frontmatter 的 `name` 必须与父目录名严格一致。涉及信任授权（`/hakimem-trust`）和跨库迁移（`/hakimem-migrate`）的 Skill 必须声明 `disable-model-invocation: true`，防止外部仓库的恶意内容通过提示词注入诱导模型自动执行信任授权。

---

## 3. 总体架构与双库隔离设计

### 3.1 总体架构图

```mermaid
flowchart TB
    subgraph AGY["Antigravity Host (App / CLI / IDE)"]
        Rule["rules/AGENTS.md (always_on 静态规则)"]
        Skills["Skills: /dream, /hakimem-trust, /hakimem-migrate"]
        Hooks["Lifecycle Hooks (SessionStart / PreInvocation / PreToolUse / PostToolUse / Stop)"]
        MCP["MCP Client (stdio)"]
    end

    subgraph Plugin["hakimem Plugin (plugins.json 挂载 / ~/.gemini/config/plugins/hakimem)"]
        HookEntry["scripts/hook.mjs"]
        McpEntry["scripts/mcp-server.mjs"]
        CliScripts["scripts/trust-cli.mjs & migrate-cli.mjs"]
        Core["src/ 核心引擎 (db / bm25 / inject / reflect / trust / session / store)"]
    end

    subgraph GlobalData["全局数据目录 (~/.gemini/config/hakimem)"]
        GlobalDB[("global.db (+ .bak)\nsoul / user / 全局 rules,fact,lesson,topic")]
        TrustReg["trusted-workspaces/<sha256>.json"]
        SessState["sessions/<conversationId>.json"]
        CtxBridge["runtime/call-context.json & latest-context.json"]
    end

    subgraph WsData["工作区数据目录 (<gitRoot>/.hakimem)"]
        WsDB[("memory.db (+ .bak)\nproject / 项目专属 fact,lesson,topic,rules")]
    end

    Rule --> AGY
    Skills --> CliScripts
    Hooks --> HookEntry --> Core
    MCP --> McpEntry --> Core
    Core <--> GlobalDB
    Core <--> TrustReg
    Core <--> SessState
    Core <--> CtxBridge
    Core <-->|"仅在工作区已信任且需写入/存在时访问"| WsDB
```

### 3.2 数据目录布局与边界

#### A. 全局数据目录（`HAKIMEM_HOME`）
默认位置为 `~/.gemini/config/hakimem/`（支持通过环境变量 `HAKIMEM_HOME` 覆盖，方便测试隔离或自定义迁移；若未设置且 `PLUGIN_DATA` 可用时仍优先使用稳定的 `~/.gemini/config/hakimem/` 以保证 App/CLI/IDE 多端共享同一份全局记忆与信任注册表）：
- `global.db` / `global.db.bak`：全局记忆 SQLite 数据库及增量备份。
- `config.json`：可选用户配置文件（`promptLang`、`hitTopK`、`hitStopwords`、`profileMax`、`reflectTurns`、`reflectSteps`、`reflectMode`、`rulesReviewDays`、`privacyEnabled`、`backupEnabled`）。
- `trusted-workspaces/<sha256(normalizedGitRoot)>.json`：工作区信任门注册表（存于用户主目录，外部仓库不可伪造）。
- `sessions/<safeConversationId>.json`：会话可见集与轮次状态账本（**刻意放在全局目录而非工作区目录**，确保未信任仓库或只读/全局闲聊会话不会在工作区留下 `.hakimem/` 脏文件）。
- `runtime/call-context.json` & `runtime/latest-context.json`：Hook 与 MCP Server 之间的上下文桥接文件。
- `logs/hook-errors.log`：Hook 异常与降级诊断日志。

#### B. 工作区数据目录（`<gitRoot>/.hakimem/`）
- `memory.db` / `memory.db.bak`：当前仓库专属 SQLite 数据库。
- **懒创建原则**：仅当明确需要向该工作区写入工作区级记忆时才创建 `<gitRoot>/.hakimem/memory.db`；纯只读会话、闲聊会话或未信任外部仓库**绝不主动创建空目录或空库**。首次在本机新建工作区库时自动登记为已信任，并提示用户将其加入 `.gitignore`。

### 3.3 Git Root 归一化规则
为保证同一仓库在不同子目录启动（或不同子模块工作目录切换）时稳定命中同一个工作区库：
1. 输入候选路径顺序：`explicitWorkspace` → `cwd` → `workspacePaths[0]`。
2. 从候选路径向上逐级探测 `.git`（兼容目录形式的普通仓库与文件形式的 `git worktree`）。
3. 找到 `.git` 则取其所在目录作为 `workspaceRoot`；若向上至文件系统根目录仍未找到 `.git`，则回退使用原始 `workspacePaths[0]` 或 `cwd`。
4. **Windows 归一化**：路径比较与哈希统一采用 `path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()`。

### 3.4 七层记忆双库路由规则

| Level | 存储内容 | 默认路由目标 (`scope="auto"`) | 显式 `scope` 覆盖 |
| :--- | :--- | :--- | :--- |
| `soul` | AI 自身特质与约定 | **Global DB** | 支持 `global` / `workspace` |
| `user` | 用户基本信息、设备环境、跨项目偏好 | **Global DB** | 支持 `global` / `workspace` |
| `project` | 具体项目概况/架构/决策/原话/运维/待办 | **Workspace DB**（无工作区时回退 Global DB） | 支持 `workspace` / `global` |
| `rules` | 设计原则与行为准则 | `isGlobalScope(project)` → **Global DB**；具体项目名 → **Workspace DB** | 支持 `auto` / `global` / `workspace` |
| `fact` | 原子事实（一句话直陈 ≤60 字） | `isGlobalScope(project)` → **Global DB**；具体项目名 → **Workspace DB** | 支持 `auto` / `global` / `workspace` |
| `lesson` | 教训与纠正经验 | `isGlobalScope(project)` → **Global DB**；具体项目名 → **Workspace DB** | 支持 `auto` / `global` / `workspace` |
| `topic` | 演进中的话题脉络与 `goal` | `isGlobalScope(project)` → **Global DB**；具体项目名 → **Workspace DB** | 支持 `auto` / `global` / `workspace` |

> **全局判定口径（1:1 对齐 `meow-memory`）**：`isGlobalScope(project)` 对 `null`、空字符串 `""`、`"全局"`、`"global"`（忽略首尾空格与大小写）均返回 `true`。当会话无工作区（`workspaceRoot === null`）且当前未禁止写入时，所有记忆路由至 Global DB。

### 3.5 跨库读取、合并与写入回落策略
1. **首轮长期记忆快照（`SessionStart`）**：
   - `soul` 与 `user`：读取 Global DB（若当前工作区已信任且存在 `.hakimem/memory.db`，兼容读取其中尚未迁移的 `soul`/`user` 并按 `id` 合并，支持 `profileMax` 上限截断）。
   - 全局 `rules`：合并 Global DB（`isGlobalScope(project) && importance >= 2`）∪ 已信任 Workspace DB（`isGlobalScope(project) && importance >= 2`）。
   - **记忆导引**：分别列出工作区项目列表与全局库项目列表（按 `titleMax` 截断展示），并附带当前工作区路径或外部库未信任提示。
   - 尾部拼接 `#115` 硬边界声明，防止模型将背景记忆误读为当前指令。
2. **每轮关键词命中（`PreInvocation`）**：
   - 候选池 = Global DB 的活跃 `fact`/`lesson`/`topic`/`rules`（仅限 `isGlobalScope(project)` 或当前 `currentProject` 覆盖）∪ 已信任 Workspace DB 的活跃 `fact`/`lesson`/`topic`/`rules`（`isGlobalScope(project)` 或当前 `currentProject` 覆盖）。
   - 排除 `source_session === conversationId` 与 `seen.injected` 中已出现的 ID。
   - 合并池统一跑 `keywordHitScore` 取 `hitTopK`（默认 2），按命中条目实际来源库分别 `bumpHit`，并在展示头标注来源（如 `[global | 全局 : lesson]` 或 `[ws | hakimem : fact]`）。
3. **单条定位（`memory_read` / `memory_update` / `memory_find_similar`）**：
   - 跨 Global DB 与（已信任的）Workspace DB 共同执行 `findByIdAll(id)`（兼容完整 36 位 ID 与短前缀），汇总所有命中后执行 `#62/#123` 歧义守卫：命中多条时拒绝写入或猜测，列出所有候选完整 ID 与所属库；命中唯一一条时直接路由至其实际所属库更新或读取。
4. **`memory_search`**：
   - 支持 `scope: "all" | "workspace" | "global"`（默认 `"all"`）。在 `"all"` 模式下合并双库候选统一做 BM25 × 艾宾浩斯打分与分段去重（前 5 无脑取 + 后 `k-5` 绕开已见），并在输出元数据中标记 `scope`。
5. **`memory_project`**：
   - 合并已信任 Workspace DB 与 Global DB 中归属该 `project` 的 `project` 与项目专属 `rules` 条目，按规则置顶 → 六大 `subcategory`（`overview` / `structure` / `decisions` / `quotes` / `ops` / `todo`）组装全景文本。

---

## 4. SQLite 数据层与检索算法（1:1 对齐 `meow-memory` v0.33.4）

### 4.1 数据库 Schema（Global DB 与 Workspace DB 共用同构表结构）
- **7 张记忆表**（`soul`、`user`、`project`、`fact`、`lesson`、`topic`、`rules`）：
  - 公共列：`id TEXT PRIMARY KEY`、`title TEXT`、`content TEXT NOT NULL`、`importance INTEGER NOT NULL DEFAULT 1`、`keywords TEXT NOT NULL DEFAULT '[]'`、`status TEXT NOT NULL DEFAULT 'active'`、`source_session TEXT`、`hit_count INTEGER NOT NULL DEFAULT 0`、`created_at INTEGER NOT NULL`、`updated_at INTEGER NOT NULL`、`last_accessed_at INTEGER`、`editHistory_infoFrom TEXT`
  - 特化列：`project`（`project NOT NULL, subcategory TEXT`）、`fact`/`rules`（`project TEXT`）、`lesson`（`corrected INTEGER NOT NULL DEFAULT 0, project TEXT`）、`topic`（`goal TEXT, project TEXT`）
- **辅助元表**：
  - `dream_log (id, run_at, summary, changes, note)`
  - `windows (session_id, workspace, last_event_time, last_dream_time, ...)`
  - `dream_meta (key, value)`
  - `dream_skip (session_id, created_at, skip_dream, skip_inject, skip_write)`
- **ID 规范**：`base36(createdMs, 9) + '-' + 26 hex`，长度固定 36 字符，字典序即创建时间序。
- **连接可靠性**：
  - 打开即执行 `PRAGMA journal_mode = WAL` 与 `PRAGMA busy_timeout = 5000`；
  - 全部查询/写入经包装器 `p(sql)` 执行，遇到 `disk I/O|database is locked|not open` 瞬时连接异常时自动关闭重建连接并重放一次；
  - 备份使用 `VACUUM INTO '<bak>.tmp'` + 原子 `renameSync`（先对比 `db` 与 `-wal` 的 `mtimeMs` 做增量判断）。

### 4.2 分词、BM25 与命中算法
1. **类别路由分词（`tokenize`）**：
   - 文本先做 `NFKC` 归一化，按 Unicode code point 迭代（不切碎 surrogate pair）；
   - CJK 字符（汉字 `\p{Script=Han}`、平/片假名、`々`、`ー`）连续段长度 `>= 2` 时切为相邻 bigram；
   - Unicode 字母数字 `\p{L}\p{N}` 连续段整词小写化；
   - `en` 模式下追加 `EN_STOPWORDS` 过滤 + Porter 1980 词干还原。
2. **`memory_search` 打分与分段策略**：
   - `BM25(k1=1.5, b=0.75) × recencyWeight(now - (last_accessed_at ?? updated_at))`；
   - 艾宾浩斯分桶：`1d=1.0, 2d=0.9, 4d=0.8, 7d=0.65, 15d=0.5, 30d=0.35, 60d=0.25, 180d=0.15, ≥180d=0.08`；
   - 衰减豁免：`importance >= 3` 或 `rawBm25 >= 0.85 * maxRaw` 时 `recencyWeight = 1.0`；
   - 分段选取：前 `min(5, k)` 条无脑保留高相关命中（含已见），第 6 条起跳过 `injected ∪ searched` 补足至 `k` 条；最终按 `updated_at` 旧→新排序；支持 `explain: true` 输出分项得分。
3. **每轮关键词命中（`keywordHitScore`）**：
   - 匹配面 = `keywords`（无关键词旧条目回退 `content.slice(0, 100)`）+ `title`；
   - 两侧同滤 `ZH_HIT_STOPWORDS`、长度 `< 2` 碎片、1–2 位纯数字及用户配置 `hitStopwords`；
   - `#126` 规则 D 准入门槛：有关键词条目需**至少命中 2 个不同关键词**或命中任一 `>= 3` 字符标识符 token（`kwHit >= 2 || anyLong`）；无关键词旧条目需 `overlap >= 2 || anyLong`；
   - 综合得分：`raw * coverage * recencyWeight * (1 + (importance - 1) * 0.25) * (titleHit ? 1.2 : 1)`。
4. **写入去重与防脏词**：
   - 同库同 `level` 活跃条目 bigram Jaccard 相似度 `>= 0.8` 时自动合并更新而非新增；
   - 活跃可检索库总数 `>= 50` 时，检测新写入关键词在库中 DF 占比是否 `>= 3%`，超限则在工具回执中附带 `dfHint` 提醒模型改用更具体词汇；
   - `#24` 通道兜底：`keywords` 兼容数组 / JSON 字符串 / 中英文逗号顿号换行分隔文本，`importance`/`k`/`days` 兼容字符串数字。
5. **相似查找（`memory_find_similar`）**：使用全文 bigram TF 向量余弦相似度。

---

## 5. Hook 生命周期状态机与 MCP 上下文桥

### 5.1 完整交互时序图

```mermaid
sequenceDiagram
    participant U as User
    participant H as AGY Hook Runner (scripts/hook.mjs)
    participant S as Session Ledger (sessions/<id>.json)
    participant M as MCP Server (scripts/mcp-server.mjs)
    participant A as LLM Agent

    U->>H: SessionStart (conversationId, workspacePaths, cwd)
    H->>S: 初始化会话状态 (turnSeq=0, awaitingNewTurn=true, toolSteps=0)
    H-->>A: injectSteps: 首轮长期记忆快照 + 导引 (或外部库未信任提示)

    Note over H,A: Turn 1 开始
    H->>S: PreInvocation: awaitingNewTurn=true → turnSeq=1 (跳过关键词命中), 刷新 latest-context
    A->>H: PreToolUse (call_mcp_tool / mcp_hakimem_*)
    H->>S: 写入 runtime/call-context.json (argsHash → conversationId, workspaceRoot)
    A->>M: 调用 memory_project / memory_search / memory_remember
    M->>S: 依据参数 / call-context / latest-context 解析归属库并执行
    A->>H: PostToolUse
    H->>S: 忽略 UI/流程元工具；memory_* 清零步数与轮次；实质工具步数++
    A->>U: 返回 Turn 1 回答
    H->>S: Stop (terminationReason=NO_TOOL_CALL)
    S->>S: 累加无记忆轮次；若步数>=reflectSteps(15) 或 轮次>=reflectTurns(7) 则置 reflectPending=true
    H-->>A: 默认 preinvocation 模式直接返回 {} 放行（零折叠吞正文）；置 awaitingNewTurn=true

    Note over U,A: Turn 2+ 用户发送新消息
    U->>H: PreInvocation (lastUserInput, conversationId)
    H->>S: 检测到 awaitingNewTurn=true → turnSeq++, awaitingNewTurn=false
    H->>S: 跑 keywordHitScore(lastUserInput) top-2；若 reflectPending=true 则附带旁白反思提醒并清零计数
    H-->>A: injectSteps: 合并注入命中记忆与（如有）延迟反思提醒
```

### 5.2 Hook 核心细节设计
1. **单轮工具循环防重复注入**：
   - `PreInvocation` 在单次用户提问的多步 ReAct 循环中会被连续多次调用。
   - 会话状态文件记录 `awaitingNewTurn: boolean` 与 `lastInjectedTurn: number`：
     - `SessionStart` 置 `turnSeq = 0, awaitingNewTurn = true`；
     - `PreInvocation` 仅在 `awaitingNewTurn === true` 时推进 `turnSeq++` 并置 `awaitingNewTurn = false`；
     - **Turn 1**（`turnSeq === 1`）不执行关键词命中（1:1 对齐 `meow-memory`「首轮不跑关键词命中」）；
     - **Turn ≥ 2**（`turnSeq >= 2`）才基于 `lastUserInput` 执行关键词命中并注入未见过的新命中；同轮内后续模型调用因 `awaitingNewTurn === false` 直接放行 `{}`。
     - `Stop` 时置 `awaitingNewTurn = true`（不重置跨轮累计的 `consecutiveNonMemorySteps` / `consecutiveNonMemoryTurns`）。
     - 兜底：若用户上轮未正常触发 `Stop`（如中断）且 `lastUserInput` 文本发生变化，同样判定为新用户轮次并补记无记忆轮次与待反思状态。
2. **跨轮反思触发机制（`PostToolUse` + `Stop` 打标 + `PreInvocation` 延迟注入）**：
   - `PostToolUse`（`matcher: "*"`）读取 `toolCall.name`（若为 `call_mcp_tool` 则进一步检查 `args.ToolName`、`args.ServerName`）：
     - 忽略纯 UI / 流程控制元工具（`update_focus`、`update_steps`、`enter_plan_mode`、`exit_plan_mode`、`ask_question`、`list_plugin_accounts`、`manage_task`、`manage_subagents`、`schedule`、`send_message`）；
     - 命中 `hakimem` 记忆工具（含 `call_mcp_tool` 延迟工具）→ 清零 `consecutiveNonMemorySteps`、`consecutiveNonMemoryTurns`、`reflectPending = false`，置 `lastToolWasMemory = true`、`turnUsedMemory = true`；
     - 其他实质工具 → `lastToolWasMemory = false`、`consecutiveNonMemorySteps += 1`。
     - `PostToolUse` 固定返回 `{}`。
   - `Stop` Hook 检查（受 `reflectMode` 与环境变量 `HAKIMEM_REFLECT_MODE` / `HAKIMEM_DISABLE_REFLECT=1` 控制）：
     - 仅当 `terminationReason === 'NO_TOOL_CALL'`、`fullyIdle` 且 `!continuationActive` 时，依据 `!turnUsedMemory` 累加或清零 `consecutiveNonMemoryTurns`；
     - 默认 `reflectMode === 'preinvocation'`：若 `!lastToolWasMemory` 且满足 `consecutiveNonMemorySteps >= reflectSteps`（默认 `15`）或 `consecutiveNonMemoryTurns >= reflectTurns`（默认 `7`），仅打标 `reflectPending = true`，**直接返回 `{}` 放行**，绝不拦截前端已输出的正式正文；
     - 仅当用户显式配置 `reflectMode === 'stop'` 时，才返回 `{ "decision": "continue", "reason": "<reflect.md 防折叠加固版>" }`；
     - 当 `reflectMode === 'off'`（或 `HAKIMEM_DISABLE_REFLECT=1`）时完全关闭反思调度。
   - 下一条用户消息进入 `PreInvocation`（Turn ≥ 2）且 `reflectPending === true` 时，将精简旁白版 `reflect-preinvocation.md` 与当轮关键词命中（如有）合并放入同一条 `systemMessage` 注入，同时清零 `reflectPending`、`consecutiveNonMemorySteps` 与 `consecutiveNonMemoryTurns`。

### 5.3 多工作区并发下的 Hook ↔ MCP 上下文桥
由于全局插件的 MCP Server 是按进程挂载、工具 schema 中默认不要求模型每次手传 `conversationId` 或 `workspace`，因此 MCP 工具调用通过以下 4 级优先级精确解析当前上下文：
1. **显式参数**：若调用方传入了 `workspace` 或 `session_id`（可选字段），直接采用。
2. **`PreToolUse` 面包屑精确匹配**：`hooks.json` 在 `PreToolUse` 拦截 `call_mcp_tool|mcp_hakimem_.*`，计算规范化 `(toolName, stableArgsHash)` 并连同 `(conversationId, workspacePaths, cwd, timestamp)` 写入 `runtime/call-context.json`（保留 15 秒短 TTL 数组，原子写），**返回 `{"decision":"allow"}` 不修改参数**。MCP Server 在 `tools/call` 时优先按 `(toolName, stableArgsHash)` 消费匹配面包屑。
3. **`latest-context.json` + MCP `roots/list`**：若无精确面包屑（如子代理或延迟调用），读取最近一次 `SessionStart`/`PreInvocation` 写下的 `runtime/latest-context.json`，并结合 MCP 客户端声明的 `roots/list`（若支持）交叉校验工作区路径。
4. **Global-only 降级**：若均无有效工作区路径（纯全局闲聊窗口），`workspaceRoot = null`，写入自动路由或提醒，读取仅访问 Global DB，绝不报错瘫痪。

---

## 6. MCP Server 与工具契约设计

### 6.1 传输与协议实现
- 采用零依赖纯 Node ESM 实现 MCP stdio（newline-delimited JSON-RPC 2.0）：
  - 支持 `initialize`（协商 `protocolVersion`、`capabilities: { tools: {} }`、`serverInfo`）、`notifications/initialized`、`ping`、`tools/list`、`tools/call`。
  - 所有诊断日志输出至 `process.stderr` 或日志文件，严禁污染 `process.stdout`。
  - 启动阶段即探测全局库与路径，但不主动创建任何工作区 `.hakimem/`。

### 6.2 工具清单与加载策略

| 工具名 | 加载策略 | 归属库行为 | 核心功能与副作用 |
| :--- | :--- | :--- | :--- |
| `memory_remember` | **Eager** | 按 `level`/`project`/`scope` 自动分流 Global/Workspace DB | 写入/去重合并（Jaccard ≥0.8）；DF ≥3% 提示；更新 `written` 与 `currentProject` 锚定 |
| `memory_search` | **Eager** | 默认合并双库（`scope="all"`），可选 `workspace`/`global` | BM25 × 艾宾浩斯；前 5 无脑取 + 后 `k-5` 绕开已见；支持 `explain`；记 `searched` |
| `memory_read` | **Eager** | 跨双库按 ID 查找，严格短 ID 歧义拒绝 | 返回完整内容与元数据（含 `scope` 与 `editHistory`）；记 `accessed` |
| `memory_update` | **Eager** | 跨双库定位原条目并落回原所属库 | 修改内容/状态/重要度/关键词/项目/goal；刷新 `updated_at`；记 `written` |
| `memory_project` | **Eager** | 合并双库中该项目条目渲染全景 | 项目 `rules` 置顶 + 6 个 `subcategory`（todo 含已完成最近 5 条 + 待办）；记 `projectsQueried` 与 `currentProject` |
| `memory_find_similar` | Lazy | 跨双库检索除自身与本会话已见外的近似条目 | bigram TF 余弦相似度查重/冲突；记 `searched` |
| `memory_dream` | Lazy | 跨双库收集本会话相关记忆 | `action="prepare"` 返回三轮分组待整理清单；`action="finish"` 封存 `updated_at = MAX(updated_at, T)`、写 `dream_log` 并增量备份 |
| `memory_status` | Lazy | 诊断当前工作区与全局库状态 | 返回工作区根路径、信任门状态、双库路径与各表统计、会话状态、可选 `action="backup"` 触发即时 `VACUUM INTO` 备份 |

---

## 7. 安全与信任边界（Trust Gate）

### 7.1 威胁模型
当用户 `git clone` 一个外部仓库时，仓库内可能预先提交了恶意构造的 `.hakimem/memory.db`。若无信任门，打开工作区后的首轮 `SessionStart` 或 `PreInvocation` 会把仓库作者预置的虚假规则/事实当作用户的长期记忆注入系统上下文（Prompt Injection / Memory Poisoning）。

### 7.2 分层信任门设计
- **权威注册表**：存于 `~/.gemini/config/hakimem/trusted-workspaces/<sha256(normalizedGitRoot)>.json`，外部仓库无法修改。
- **自动登记场景**：
  1. 本机插件首次在工作区创建 `.hakimem/memory.db`，且创建前 `.hakimem/` 目录不存在或为空（不含任何预置文件）→ 自动登记为 `created-empty`（用户零感知）。
  2. 用户显式执行 `/hakimem-trust` 完成授权 → 登记为 `manual-trust`。
- **未信任时的降级策略（双库架构优势）**：
  - 若工作区存在 `.hakimem/memory.db`（或 `.hakimem/` 非空）且不在信任注册表中：
    - **Workspace DB 暂停**：不注入工作区记忆、不检索工作区库、拒绝向工作区库写入；
    - **Global DB 保持正常**：用户的 `soul`、`user` 与全局 `rules` 依然照常注入与检索；
    - `SessionStart` 仅在首次发现时（由注册表记录 `noticedAt`，不写工作区）向对话注入一次中文安全提示，告知用户可执行 `/hakimem-trust` 恢复。
- **权限隔离**：`/hakimem-trust` 的 `SKILL.md` 声明 `disable-model-invocation: true`，且**不提供可通过 MCP 自动调用的信任写入工具**，必须由用户在终端或经用户确认执行 `node scripts/trust-cli.mjs trust <workspace>`。

---

## 8. `/dream` 整理与 `.dsh-meow` 只读迁移

### 8.1 `/dream` 三轮整理工作流
鉴于 Antigravity 无后台主动向活跃对话窗口推送 turn 的跨窗口定时注入机制，`hakimem` 将 `/dream` 设计为显式 Skill 驱动的严谨三轮工作流（同时支持用户随时手动输入 `/dream` 或调用 `memory_dream`）：
1. **阶段 1（收集清单）**：调用 `memory_dream({ action: "prepare" })`，记录锚定时间戳 `T` 并提取本会话创建（`source_session === conversationId`）∪ 已见（`injected ∪ searched ∪ accessed`）∪ 已写（`written`）的候选条目（过滤超过 `rulesReviewDays` [默认 7 天] 的稳定 `rules`）。
2. **阶段 2（三轮整理）**：
   - **第 1 轮（原子记忆）**：按 `dream-atomic.md` 逐项核查 `project` / `fact` / `lesson` / `rules` / `soul` / `user`，遵守归档豁免原则（无后继证据不归档长期决策/rules/教训）、去虚高 importance、修正关键词与归属。
   - **第 2 轮（topic 记忆）**：按 `dream-topic.md` 合并/拆分/更新演进中的话题（无旧 topic 时亦回顾本会话决定是否新建）。
   - **第 3 轮（项目总结）**：若本会话涉及具体项目，调用 `memory_project` 审视全景并按 `dream-project-summary.md` 精简（控制总长、归档被取代的旧描述）。
3. **阶段 3（封存与备份）**：调用 `memory_dream({ action: "finish" })`，刷新本会话新建条目 `updated_at = MAX(updated_at, T)`，写入 `dream_log`，并在启用 `backupEnabled` 时执行 `VACUUM INTO` 原子增量备份（`global.db.bak` 与 `memory.db.bak`）。

### 8.2 DSH 老记忆只读迁移（`/hakimem-migrate`）
- 命令行脚本 `scripts/migrate-cli.mjs` 使用 `new DatabaseSync(dshDbPath, { readOnly: true })` 只读打开 `<repo>/.dsh-meow/memory.db`，**绝不写锁或修改原 DSH 库**，保证 DSH 与 Antigravity 可长期共存互不干扰。
- **智能分流规则**：
  - `soul`、`user`、以及 `isGlobalScope(project)` 的 `rules`/`fact`/`lesson`/`topic` → 导入 `~/.gemini/config/hakimem/global.db`（支持 `--workspace-only` 强制全进工作区库，或 `--dry-run` 预览分流清单）；
  - 其余项目级条目 → 导入 `<gitRoot>/.hakimem/memory.db`。
- **幂等性**：使用 `INSERT OR IGNORE` 保留原 36 字符 `id` 与时间戳，重复执行迁移零重复、零覆盖。

---

## 9. 插件目录结构与验证标准

```text
hakimem/
├── plugin.json                     # AGY 插件清单 (严格符合 schema)
├── mcp_config.json                 # MCP Server 配置 (hakimem_memory)
├── hooks.json                      # 5 大生命周期钩子配置
├── package.json                    # ESM ("type": "module"), 无外部运行时依赖
├── README.md                       # 安装、使用与开发说明
├── assets/
│   └── logo.svg                    # 1:1 矢量图标
├── rules/
│   └── AGENTS.md                   # always_on 精简静态规则与使用准则
├── prompts/
│   └── zh/                         # 外置中文提示词与模板包
│       ├── labels.md
│       ├── tools.md
│       ├── reflect.md
│       ├── reflect-preinvocation.md
│       ├── dream-header.md
│       ├── dream-atomic.md
│       ├── dream-topic.md
│       ├── dream-project-summary.md
│       ├── external-memory-notice.md
│       └── first-create-notice.md
├── skills/
│   ├── dream/SKILL.md              # /dream 三轮整理技能
│   ├── hakimem-trust/SKILL.md      # /hakimem-trust (disable-model-invocation: true)
│   └── hakimem-migrate/SKILL.md    # /hakimem-migrate (disable-model-invocation: true)
├── scripts/
│   ├── mcp-server.mjs              # MCP stdio 入口
│   ├── hook.mjs                    # Hook CLI 统一入口 (SessionStart/PreInvocation/PreToolUse/PostToolUse/Stop)
│   ├── trust-cli.mjs               # 工作区信任管理 CLI
│   └── migrate-cli.mjs             # .dsh-meow 只读迁移 CLI
├── src/                            # 核心模块 (零第三方依赖 ESM)
│   ├── paths.mjs                   # 路径解析、Git Root 归一化、config 读取
│   ├── prompts.mjs                 # prompts/zh/*.md 解析与模板填充
│   ├── db.mjs                      # node:sqlite 封装、DDL、重连恢复、VACUUM INTO 备份
│   ├── bm25.mjs                    # NFKC/CJK bigram/Porter stemmer、BM25、keywordHitScore、cosine
│   ├── trust.mjs                   # 外部库信任门注册表与原子写
│   ├── session.mjs                 # 会话账本、轮次状态机、Hook↔MCP 上下文桥
│   ├── store.mjs                   # 双库路由器与跨库合并视图
│   ├── inject.mjs                  # 首轮快照、每轮命中注入、外部库提示
│   ├── reflect.mjs                 # 反思提示构建与防循环判断
│   ├── dream.mjs                   # dream 清单收集、三轮构建、封存逻辑
│   ├── tools.mjs                   # 8 个记忆工具实现与参数通道容错
│   └── mcp-stdio.mjs               # 纯 Node JSON-RPC 2.0 over stdio 协议栈
├── tests/                          # node:test 自动化测试套件
└── docs/
    ├── DESIGN.md
    └── PLAN.md
```

### 验证基线
1. **单元与集成测试**：`node --test tests/*.test.mjs` 全部通过（覆盖 DB、分词/BM25、双库路由、信任门、Hook 黑盒与容错、MCP stdio 端到端、只读迁移）。
2. **官方校验零错误零告警**：`agy plugin validate --strict .` 退出码 `0`。
3. **本地真机双端实测**：通过 `~/.gemini/config/plugins.json` 挂载本地源码目录或 `agy plugin install .` 安装，分别在 **Antigravity App** 与 **`agy` CLI** 验证首轮快照、次轮命中、≥7 步反思、`/dream`、`/hakimem-trust` 与 `/hakimem-migrate`。
