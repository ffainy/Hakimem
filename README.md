# Hakimem 🐱🧠

Antigravity（App / CLI / IDE）原生全局跨工作区记忆插件，灵感与核心机制 1:1 对齐 `meow-memory`（`v0.33.4`），并基于 **Node.js ≥ 25 内置 `node:sqlite`** 实现**零外部依赖、零原生模块编译**与**双层库隔离**。

## 核心特性

- **双层 SQLite 隔离**：
  - **跨工作区全局库**（`~/.gemini/config/hakimem/global.db`）：存放 `soul`、`user`、全局 `rules`/`fact`/`lesson`/`topic`。
  - **当前工作区独立库**（`<gitRoot>/.hakimem/memory.db`）：按 Git 仓库根目录归一化隔离，首次写入工作区记忆时才懒创建。
- **七层记忆模型**：`soul` / `user` / `project`（6 子类）/ `fact` / `lesson` / `topic` / `rules`。
- **完整生命周期自动化**：
  - `SessionStart`：注入首轮长期记忆快照与项目导引（不改写用户首条 prompt）。
  - `PreInvocation`：Turn 2 起按用户消息跑 `keywordHitScore` top-2 命中，按会话永久去重，不堆积上下文。
  - `PreToolUse` + `PostToolUse` + `Stop` + `PreInvocation`：无侵入透传工作区上下文；过滤 UI/流程元工具后跨轮累计实质步数/无记忆轮次，默认在 `Stop` 放行打标并于下一轮 `PreInvocation` 旁白注入反思提醒（不折叠正文、不污染 IM 回复）。
- **内置 Skills**：
  - `/dream`：三轮记忆整理（原子记忆 / topic / 项目总结）并执行 `VACUUM INTO` 原子增量备份。
  - `/hakimem-trust`：外部仓库 `.hakimem` 安全信任门管理（`disable-model-invocation: true`）。
  - `/hakimem-migrate`：从老仓库 `.dsh-meow/memory.db` 只读导入，智能分流全局库与工作区库。

## 安装与校验

```bash
# 校验插件清单与全部组件
agy plugin validate --strict .

# 外部用户安装到本地 Antigravity 全局插件目录
agy plugin install .

# 运行单元测试与集成测试
npm test
```

> **本地开发挂载方式**：推荐直接在 `~/.gemini/config/plugins.json` 中通过 `entries` + `include_only` 指向本仓库所在的父目录（例如 `G:/_dev` + `["Hakimem"]`）直挂源码，无需复制文件；Windows 下 Antigravity Language Server 会跳过 NTFS Junction，请勿使用 `mklink /J`。

## 反思配置与环境变量

可通过 `~/.gemini/config/hakimem/config.json` 或环境变量调整反思行为：

- `reflectMode`（默认 `"preinvocation"`）：
  - `"preinvocation"`：达阈值后在 `Stop` 静默打标，下一轮用户消息 `PreInvocation` 旁白附带反思提醒（推荐，零吞正文）。
  - `"stop"`：显式启用 `Stop` Hook 拦截续轮（已加固 `reflect.md` 防折叠复述提醒）。
  - `"off"`：关闭自动反思提醒。
- `reflectTurns`（默认 `7`）：连续未调用记忆工具的用户轮次阈值。
- `reflectSteps`（默认 `15`）：跨轮累计的实质非记忆工具步数阈值（自动过滤 `update_focus` / `update_steps` / `enter_plan_mode` / `exit_plan_mode` / `ask_question` 等 UI/流程元工具）。
- 环境变量覆盖：`HAKIMEM_DISABLE_REFLECT=1`（强制关闭）或 `HAKIMEM_REFLECT_MODE=preinvocation|stop|off`（优先级高于 `config.json`，适合 `agy acp` / CI 通道隔离）。

## 目录说明

- 详细架构设计：[docs/DESIGN.md](docs/DESIGN.md)
- 开发路线与决策记录：[docs/PLAN.md](docs/PLAN.md)
