# Hakimem 🐱🧠

**简体中文** · [English](./README.en.md)

Antigravity（App / CLI / IDE）原生全局跨工作区记忆插件。基于 **Node.js ≥ 25 内置 `node:sqlite`** 实现，零外部依赖、零原生模块编译，通过双层 SQLite 隔离为不同工作区与跨会话对话提供长期记忆能力。

## 核心特性

- **双层 SQLite 隔离**：
  - **跨工作区全局库**（`~/.gemini/config/hakimem/global.db`）：存放 `soul`、`user` 及全局 `rules` / `fact` / `lesson` / `topic`。
  - **工作区独立库**（`<gitRoot>/.hakimem/memory.db`）：按 Git 仓库根目录隔离项目专属记忆，首次写入时懒创建。
- **七层记忆模型**：`soul` / `user` / `project`（含 `overview`、`structure`、`decisions`、`quotes`、`ops`、`todo` 6 个子类）/ `rules` / `fact` / `lesson` / `topic`。
- **自动记忆流（Lifecycle Hooks）**：
  - `SessionStart`：会话首轮自动注入长期记忆快照与项目导引（含上次在本工作区或跨会话的互动时间），不改写用户首条输入。
  - `PreInvocation`：次轮起根据用户消息按关键词召回 Top-2 相关记忆，按会话去重；仅当同会话静默超过阈值（默认 `120` 分钟）时才附带单行 `【时间感知】` 回归提示，平时连续对话零刷屏。
  - `PreToolUse` / `PostToolUse` / `Stop`：自动透传工作区上下文；过滤 UI/流程元工具后跨轮累计实质步数与无记忆轮次，达阈值后默认在 `Stop` 静默打标并于下一轮 `PreInvocation` 旁白提醒反思（不折叠正文、不污染回复）。
- **零依赖即装即用**：纯 Node.js ESM + 内置 `node:sqlite`，无需 `npm install` 或原生编译。

## 环境要求与安装

- **环境要求**：Node.js `>= 25.0.0`

```bash
# 校验插件清单与全部组件
agy plugin validate --strict .

# 安装到本地 Antigravity 全局插件目录
agy plugin install .

# 运行单元测试与集成测试
npm test
```

> **本地开发挂载方式**：推荐直接在 `~/.gemini/config/plugins.json` 中通过 `entries` + `include_only` 指向本仓库所在的父目录（例如 `G:/_dev` + `["Hakimem"]`）直挂源码，无需复制文件；Windows 下 Antigravity Language Server 会跳过 NTFS Junction，请勿使用 `mklink /J`。

## 使用方式

### 1. 日常对话（自动生效）

插件启用后无需额外手动开关：
- 新会话首轮会自动加载个人长期记忆与当前工作区导引；
- 后续轮次会自动按关键词召回相关历史记忆；
- Agent 可按需调用内置 MCP 工具完成读写与检索：
  - **高频直调工具**：`memory_remember`（写入）、`memory_search`（检索）、`memory_project`（读取项目全景）、`memory_read`（按 ID 精读）、`memory_update`（更新/归档）；
  - **按需加载工具**：`memory_find_similar`（查重）、`memory_dream`（整理辅助）、`memory_status`（双库状态与备份）。

### 2. 内置命令（Skills）

- `/dream`：执行三轮记忆整理（原子记忆 / topic / 项目总结），并通过 `VACUUM INTO` 生成原子增量备份。
- `/hakimem-trust`：管理外部仓库自带 `.hakimem/` 目录的安全信任门（禁止模型自动调用，需手动触发）。
- `/hakimem-migrate`：以只读方式导入已有 `.dsh-meow/memory.db` 中的历史记忆，并自动分流至全局库与工作区库。

### 3. 反思配置与环境变量

可通过 `~/.gemini/config/hakimem/config.json` 或环境变量调整自动反思行为：

- `reflectMode`（默认 `"preinvocation"`）：
  - `"preinvocation"`：达阈值后在 `Stop` 静默打标，下一轮用户消息 `PreInvocation` 旁白附带反思提醒（推荐，不吞正文）。
  - `"stop"`：显式启用 `Stop` Hook 拦截续轮。
  - `"off"`：关闭自动反思提醒。
- `reflectTurns`（默认 `7`）：连续未调用记忆工具的用户轮次阈值。
- `reflectSteps`（默认 `15`）：跨轮累计的实质非记忆工具步数阈值（自动过滤 `update_focus` / `update_steps` / `enter_plan_mode` / `exit_plan_mode` / `ask_question` 等 UI/流程元工具）。
- `idleGapMinutes`（默认 `120`）：同会话内触发 `【时间感知】` 长静默回归提示的分钟阈值，设为 `0` 可关闭。
- `sessionGapNotice`（默认 `true`）：是否在 `SessionStart` 记忆导引中附带上次在本工作区/跨会话互动时间。
- **环境变量覆盖**：`HAKIMEM_DISABLE_REFLECT=1`（强制关闭反思）、`HAKIMEM_REFLECT_MODE=preinvocation|stop|off`（优先级高于 `config.json`，适合 `agy acp` / CI 通道隔离）、`HAKIMEM_DISABLE_TIME_SENSE=1`（强制关闭时间感知提示）。

## Credits

- 感谢 `meow-memory` 在记忆分层模型与自动化记忆流方面提供的早期设计灵感。Hakimem 在此基础上独立演进与持续维护。
