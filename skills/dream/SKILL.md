---
name: dream
description: >-
  Run a three-round memory consolidation (/dream) for the current session across global and workspace Hakimem databases.
  Use when the user runs /dream or asks to consolidate, review, clean up, or archive session memories.
---

# /dream — 三轮记忆整理流程

按以下三步顺序执行，不要跳过检查，也不要直接编造清单外的记忆 ID：

## 第一步：收集整理清单
调用 `memory_dream` 工具（在 Antigravity 中先读取 schema 后通过 `call_mcp_tool`，`ServerName: "hakimem_memory"`, `ToolName: "memory_dream"`, `Arguments: {"action": "prepare"}`）。
工具会锚定当前封存时间戳 `T`，收集本会话新建、注入、检索、查阅与写入的跨库条目，并输出三轮整理指令。

## 第二步：逐轮整理与更新
严格对照工具返回的三轮清单与指导原则，调用 `memory_update` / `memory_remember`（直调工具名 `mcp_hakimem_memory_memory_update` / `mcp_hakimem_memory_memory_remember`）以及第 3 轮的 `memory_project`（`mcp_hakimem_memory_memory_project`）完成修改：
1. **第 1 轮（原子记忆）**：逐条核查 `project` / `fact` / `lesson` / `rules` / `soul` / `user`：
   - 已完成 todo 标 `status="stale"`；已被新方案取代或明确作废的条目设 `status="archived"`；
   - 长期 `decisions`、`rules` 与稳定教训遵守**归档豁免原则**（无后继推翻或取代证据不归档）；
   - 修正虚高的 `importance`、不准确的 `keywords`（8–13 个具体词）与错误的 `project` 归属。
2. **第 2 轮（topic 记忆）**：更新演进中的话题脉络，合并同主题碎片或拆分庞杂 topic；若本会话有值得长期追踪的新事件且尚无 topic，新建 `level="topic"`（含 `goal`）。
3. **第 3 轮（项目总结）**：若清单涉及具体项目，逐一调用 `memory_project` 检查全景；若过于冗长或混杂旧描述，精简沉淀为新的 `project` 条目并归档被取代的旧条目。

## 第三步：封存与备份
全部整理修改完成后，通过 `call_mcp_tool` 调用 `hakimem_memory` 的 `memory_dream`（`Arguments: {"action": "finish", "summary": "..."}`），统一刷新本会话新建条目时间戳为 `MAX(updated_at, T)`、写入 `dream_log`，并触发双库原子增量备份。

完成后向用户简洁汇报本轮新增、更新、完结（stale）和归档（archived）的数量与主要整理结论。
