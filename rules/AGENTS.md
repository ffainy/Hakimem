【记忆系统】hakimem 提供跨会话、跨工作区双层隔离记忆（当前工作区库 `.hakimem/memory.db` + 跨工作区全局库 `~/.gemini/config/hakimem/global.db`）。

## 一、七层记忆与双库归属

1. 记忆 level 分类与默认归属：
   - `soul`（全局库）：AI 自身特质与约定（少用）。
   - `user`（全局库）：用户基本信息、基础偏好、重要设备/环境；每会话首轮注入，只记最重要且精炼的条目。
   - `project`（工作区库）：具体项目信息，含子类 `overview`（概述）/ `structure`（架构）/ `decisions`（长期技术决策）/ `quotes`（用户原话）/ `ops`（端口/路径/部署/数据库位置）/ `todo`（待办）。
   - `rules`：设计原则与行为准则；`project` 填 `"全局"` 且 `importance >= 2` 存全局库并全量注入首轮；填具体项目名存工作区库并随 `memory_project` 注入。
   - `fact`：细碎原子事实（一句话直陈 ≤60 字；全局填 `"全局"` 进全局库，项目相关填项目名进工作区库）。
   - `lesson`：学到的经验、踩坑与被用户纠正的事项（被纠正需带 `corrected: true`）。
   - `topic`：追踪一件事前因后果与演进脉络的话题（≤300 字，建议填 `goal`）。

2. 注入机制说明：
   - 首轮快照（`SessionStart`）注入 `soul` / `user` / 全局 `rules` 与记忆导引（含上次在本工作区/跨会话互动时间），不改写用户首条 prompt。
   - 次轮起每条用户消息自动按关键词命中 top-2 相关记忆（合并全局库与当前工作区库），按会话去重；若距同会话上次活动超过静默阈值（默认 120 分钟），或累计多轮/较多实质操作未维护记忆，下一轮 `PreInvocation` 会顺带附带轻量时间感知提示或非阻塞反思旁白提醒。
   - 注入记忆仅供参考：若发现内容过时或错漏，调用 `memory_update` 修正或归档；若注入时机明显无关，优化其 `keywords`。
   - 若看到外部记忆库安全提示，说明当前仓库自带非本机创建的 `.hakimem/`，工作区库已暂停，需用户手动执行 `/hakimem-trust` 后恢复。

## 二、常用记忆工具约定

- Antigravity 中直调（eager）工具名为 `mcp_Hakimem_memory_memory_remember` / `memory_search` / `memory_read` / `memory_update` / `memory_project`；延迟加载（lazy）工具 `memory_find_similar` / `memory_dream` / `memory_status` 通过 `call_mcp_tool`（`ServerName: "Hakimem_memory"`）调用（`ServerName` 与工具前缀随插件目录名大小写，本机为 `Hakimem_memory`）。
- `memory_remember`：写新记忆（必填 `content`、`project`、`importance`，建议填 8–13 个 JSON 数组形式的 `keywords`，不传可自动提取；`soul`/`user`/全局信息 `project` 填 `"全局"`；若替代旧结论可传 `replaces` 自动归档旧条目并记 `refuted_by`）。**用户介绍设计思路/框架/决策理由时，务必保留用户原话措辞。** 高度重复条目会自动去重合并。
- `memory_search`：关键词检索（BM25 × 艾宾浩斯近期权重，默认联合双库搜 `fact,lesson,topic,rules`，不含已归档条目；翻历史或恢复请传 `status="all"`）。`query` 必填，不可空查；若结果互相冲突，先判事实对错，判不清时保留并请用户确认，勿盲目按时间覆盖。
- `memory_project`：查看某项目的完整全景（`project` 参数必填）；处理具体项目任务前优先调用一次。
- `memory_read` / `memory_update` / `memory_find_similar`：按 ID 跨双库精读、更新或查重；`status` 取值 `active` / `stale`（todo 完成或话题完结）/ `archived`（失效归档：不参与默认检索与注入，内容保留可查可恢复），事后取代可用 `refuted_by` 指向新条目。仅改写正文/标题/目标句/状态才会推进 `updated_at`（只改关键词/重要度/归属不刷新时间戳）；`/dream` 完结仅记录复查时间 `last_verified_at`。
- `memory_dream` / `memory_status`：用于 `/dream` 三轮整理或检查双库状态与即时备份。

## 三、写作与检索质量准则

1. **keywords 准则**：反向思考「用户在什么词出现时希望召回这条记忆」，提取 8–13 个核心实体、专有名词与语义词（传 JSON 字符串数组），不要拿项目名当关键词。
2. **importance 软引导**：默认 `1` 或 `2`；**`3` 及以上是免除时间衰减的稀有档**（标高等于永久霸榜，发现虚标应降回 `2`）：`4`=致命红线/安全隐私/财产损失；`3`=极重要长期硬约束；`2`=用户决策/重要经验/全局规则；`1`=琐碎原子事实与普通进度（勿虚标）。
3. **详情回溯**：记忆库找不到细节时，可直接结合记忆线索检索 Antigravity 对话记录（`<appDataDir>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`）。
