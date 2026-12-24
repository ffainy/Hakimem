<div align="center">
  <img src="./assets/logo.svg" alt="Hakimem Logo" width="112" height="112" />
  <h1>Hakimem</h1>
  <p><em>把聊过的默契、踩过的坑和项目脉络留下来，让每次新对话都不必从零开场。</em></p>
  <p><strong>简体中文</strong> · <a href="./README.en.md">English</a></p>
</div>

每次新开一页对话、或是切去另一个仓库干活时，最消磨兴致的事莫过于把自己的习惯、避坑规矩和项目来龙去脉再从头讲一遍。**Hakimem**（`Haki` + `mem`）想替你接住这部分记住它的事：像一个默默记事的小本子，把跨会话的个人偏好收进全局记忆，把具体仓库的架构取舍与待办隔在项目本地；平时的对话里，只在我真聊到相关话题时顺手把对应片段推到台前，隔了很久没回工作区也只轻轻提一句上次聊到哪——不抢戏、不刷屏，想梳理盘点时敲一句 `/dream`，旧记忆便会在夜里沉淀规整、妥帖备份。

---

## 它能给你带来什么

- **双库隔离不串味**：全局偏好与通用规矩存进 `~/.gemini/config/hakimem/global.db`，项目专属脉络则按 Git 根目录懒建在 `<gitRoot>/.hakimem/memory.db`，换仓不串记忆、全局经验可复用。
- **自动注入与关键词召回**：`SessionStart` 首轮静默铺好长期记忆快照与项目导引（不改写你的首条输入）；次轮起由 `PreInvocation` 按 BM25 与时间衰减自动捞出 Top-2 相关记忆并按会话去重。
- **零噪声时间感知**：只在跨会话开场或同会话静默超过阈值（默认 `120` 分钟）时附带一句轻提示，平时连续对话零刷屏、不打断节奏。
- **静默打标，延迟反思**：过滤 UI/流程元工具后跨轮累计实质步数与无记忆轮次，达阈值后在 `Stop` 静默打标、下一轮 `PreInvocation` 旁白提醒，既不吞正文也不强行卡停回复。
- **三把顺手技能**：`/dream` 三轮整理并用 `VACUUM INTO` 原子增量备份；`/hakimem-trust` 为外部仓库自带 `.hakimem/` 把好安全信任门；`/hakimem-migrate` 只读幂等迁移老版 `.dsh-meow/memory.db`。

---

## 安装与技术速览

- **环境要求**：Node.js `>= 25.0.0`（纯 ESM + 内置 `node:sqlite`，零外部依赖、零原生编译）。
- **校验、安装与测试**：

```bash
agy plugin validate --strict .   # 校验插件清单与组件
agy plugin install .             # 安装到本地 Antigravity 全局插件目录
npm test                         # 运行单元测试与集成测试
```

- **本地开发挂载**：在 `~/.gemini/config/plugins.json` 中直挂源码父目录（Windows 下 Antigravity Language Server 会跳过 NTFS Junction，勿用 `mklink /J`）：

```json
{
  "entries": [
    {
      "path": "G:/_dev",
      "include_only": ["Hakimem"]
    }
  ]
}
```

- **七层记忆与 MCP 工具**：分层模型涵盖 `soul` / `user` / `project`（`overview`、`structure`、`decisions`、`quotes`、`ops`、`todo`）/ `rules` / `fact` / `lesson` / `topic`。高频直调工具：`memory_remember`、`memory_search`、`memory_project`、`memory_read`、`memory_update`；按需加载工具：`memory_find_similar`、`memory_dream`、`memory_status`。
- **常用配置与环境变量**（`~/.gemini/config/hakimem/config.json`）：
  - `promptLang`（默认 `"zh"`；可选 `"en"` / `"auto"` 自动探测系统语言，也接受 `zh-CN`、`en-US` 等区域码并归一化）。控制注入框架词、工具描述/回执、反思与 `/dream` 提示词及 CLI 文案；语言包位于 `prompts/<lang>/`（当前含 `zh`、`en`），缺失文件或键会逐级回退到 `zh`。
  - `reflectMode`（默认 `"preinvocation"`，可选 `"stop"` / `"off"`）、`reflectTurns`（默认 `7`）、`reflectSteps`（默认 `15`）、`idleGapMinutes`（默认 `120`，`0` 为关闭）、`sessionGapNotice`（默认 `true`）。
  - 环境变量覆盖：`HAKIMEM_PROMPT_LANG`（优先级高于 `config.json` 的 `promptLang`）、`HAKIMEM_DISABLE_REFLECT=1`、`HAKIMEM_REFLECT_MODE=preinvocation|stop|off`、`HAKIMEM_DISABLE_TIME_SENSE=1`。
  - 说明：`rules/AGENTS.md` 与 `skills/*/SKILL.md` 属于 Antigravity 插件静态文件，目前固定为中文，不随 `promptLang` 切换。

---

## Credits

- 感谢 `meow-memory` 在记忆分层模型与自动化记忆流方面提供的早期设计灵感。Hakimem 在此基础上独立演进与持续维护。
