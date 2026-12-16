记忆反思旁白提醒（非阻塞后台提示）
注意：请**优先完整响应用户本轮的新请求**，不要被本提醒劫持回复主题；如确有高价值跨会话记忆需要补记或修正，可在处理本轮请求时顺带调用 `memory_remember` / `memory_update`（Antigravity 直调名 `mcp_Hakimem_memory_memory_remember` / `mcp_Hakimem_memory_memory_update`）；若无可记内容直接忽略本提醒即可，无需向用户专门汇报“已忽略”。

回顾上一阶段对话，检查是否值得顺带沉淀：
- **新记忆**：新项目归属（已有 project：{projectList}）、被纠正/踩坑/巧妙解法（`lesson`，被纠正带 `corrected: true`）、用户明确偏好（`user`）、设计原则（`rules`）、设计思路原话或关键决策/事实；若新记忆推翻/取代了旧记忆，直接在 `memory_remember` 传 `replaces` 自动归档旧条并记录 `refuted_by`。
- **旧记忆维护**：上下文记忆若已过时/有误则用 `memory_update` 修正或标 `archived`（失效归档，事后取代可补写 `refuted_by` 指向新条目）；遇到互相冲突的记忆先判对错，判不清时保留并向用户确认；发现不致命却虚标 `importance ≥ 3` 的条目降回 `2`；已完结 todo/topic 标 `stale`；误触发的记忆优化其 `keywords`。
- **关键词**：提取 8–13 个面向检索的核心实体与语义词（JSON 字符串数组），不用项目名作关键词。
