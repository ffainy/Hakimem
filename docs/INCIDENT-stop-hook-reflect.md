# 事故复盘与根因分析：`[hakimem-reflect]` Stop Hook 拦截导致助手正式回复被前端折叠隐藏

> 状态：**已修复**（采用方案 1A：`reflectMode` 默认切换为 `'preinvocation'`，并同步修补 `scripts/hook.mjs` 跨轮计数与 lazy 工具判定 Bug）  
> 关联项目：`hakimem`（`G:\_dev\Hakimem`）  
> 关联历史记忆：
> - `0mxab6y3m-c066b2d097c048b88bd272e316`（2026-12-05 19:08，`[global | lesson]`：AGY Stop hook 拦截后前端折叠拦截前长回复）
> - `0mxakgp1n-49f0d2aa610147d8b12a97de55`（2026-12-05 23:27，`[ws | lesson]`：Stop 反思续轮在 `agy acp + cc-connect` 会拼进 QQ 回复）

---

## 一、事故摘要（Incident Summary）

- **发生时间**：2026-12-06 00:00 – 00:14（UTC+8）
- **发生环境**：Google Antigravity 桌面端，会话 ID `fbf5916e-ffbd-4d80-a2e9-a0eb899428ce`，工作区 `g:\_dev\agy_plugin_discussion`
- **直接影响**：同一会话内**连续两次**正常任务完成后，用户完全看不到助手输出的正式答复，聊天界面只显示 `hakimem` 反思续轮后的一句简短记忆确认语，严重干扰正常交互与关键提醒触达：
  1. **事故 1（00:00）**：用户请求评估 GitHub 插件 `eosglyph/agy-claude-studio`。助手完成源码/文档调研并输出完整评测报告后，触发 `[hakimem-reflect]` Stop Hook 拦截；模型进入反思续轮，调用 `mcp_hakimem_memory_memory_remember` 写入记忆后，仅回复「已将本次……风控审计与……共存要点记入工作区记忆……」。**评测报告正文被 AGY 前端折叠隐藏**，用户以为助手“看完没汇报”。
  2. **事故 2（00:06）**：用户要求「先禁用 `agy-capsule`，然后安装 `agy-claude-studio`，如需要重启 AGY 就提醒我」。助手完成全部操作并输出包含插件状态、笔记更新与**必须重启 Antigravity** 的完整汇报后，再次触发 `[hakimem-reflect]` Stop Hook 拦截；执行模型在续轮调用 `mcp_hakimem_memory_memory_remember` 后，仅回复「已将本轮……本机插件状态变更记入工作区记忆……」。**不仅操作结果隐藏，连“需要重启 Antigravity”的关键提醒也完全被吞掉**。
- **关联影响（已知同源问题）**：
  - 同日稍早（19:08）已发生过同类隐藏正文事故（`0mxab6y3m`）；
  - 在 `agy acp + cc-connect`（QQ 机器人 IM 桥接）链路下，Stop 反思续轮输出的文本会被拼接到最终 IM 回复中发给用户（`0mxakgp1n`）。

---

## 二、触发链路还原（Timeline & Mechanism）

```text
用户发送任务请求
  └─▶ 助手执行多步工具调用（update_focus / update_steps / run_command / read_file / edit_file ...）
        └─▶ 每次工具调用后触发 PostToolUse (hooks.json L30-40, matcher: "*")
              └─▶ scripts/hook.mjs (L98-115) 累加 consecutiveNonMemorySteps 与 maxConsecutiveSteps
  └─▶ 助手生成面向用户的完整正式长回复，准备结束当前回合
        └─▶ 宿主触发 Stop Hook (hooks.json L42-48 -> scripts/hook.mjs L202-242)
              └─▶ 满足 reason === 'NO_TOOL_CALL' && fullyIdle && !continuationActive
                  && maxConsecutiveSteps >= reflectTurns (默认 7) && !lastIsMem && reflectedTurnSeq !== turnSeq
                    └─▶ 返回 {"decision":"continue","reason":"[hakimem-reflect]\n..."}
  └─▶ AGY 桌面端前端将拦截前已输出的正式长回复折叠收起
  └─▶ 模型进入反思续轮，按 prompts/zh/reflect.md 写入记忆后输出简短收尾确认
  └─▶ 用户界面最终只可见“已记入记忆”的简短确认，正式答复丢失
```

---

## 三、五层根因分析（Root Cause Analysis）

### 根因 1：AGY 宿主 UI 折叠机制与 `docs/PLAN.md` D2 方案存在固有冲突
- AGY 桌面端在 `Stop` Hook 返回 `decision: "continue"` 拦截回合后，会把拦截前助手已经输出的正式长回复折叠隐藏，只把续轮结束时的最后一段输出作为主界面最终可见答复。
- `docs/PLAN.md` 第 14 行决策 **D2** 采用 `Stop` Hook 拦截续轮来驱动反思；这一机制在 AGY 桌面端会导致“前文折叠吞正文”，在 `agy acp + cc-connect` 下又会导致“反思确认被拼进 QQ 回复”，属于触发载体层面的结构性冲突。

### 根因 2：`prompts/zh/reflect.md` 提示词反向诱导简短收尾
- `prompts/zh/reflect.md` 第 28 行明确指示：
  > 「如果你认为没有什么重要信息，不需要添加和更新记忆，**直接收尾答复即可**，无需强行调用任何工具。」
- 整份 `prompts/zh/reflect.md` **完全未提及** AGY 会在 Stop Hook 拦截后隐藏/折叠先前正文，也没有要求模型在完成记忆操作后**必须完整重新输出先前给用户的答复正文**。
- 模型在续轮上下文里收到 `[hakimem-reflect] 记忆反思任务` 后，会自然把本轮定位为“后台记忆收尾轮”，在调用完 `memory_remember` 后只输出一行确认语，从而亲手把原正文掩盖掉。

### 根因 3：`PostToolUse` 记步口径严重失真，且存在历史峰值判定 Bug
1. **无差别计步导致单轮极易达到阈值（`reflectTurns: 7`）**：
   - `hooks.json` L30-40 将 `PostToolUse` 绑定到 `"matcher": "*"`，`src/paths.mjs` L18 默认 `reflectTurns: 7`。
   - `scripts/hook.mjs` L98-115 对**所有**非记忆工具调用一律执行 `s.consecutiveNonMemorySteps += 1`。
   - 这导致大量非实质工作步数被计入：例如 `update_focus`、`update_steps`、`exit_plan_mode` 等 UI/流程元工具，以及同一轮内模型并行发起的多个只读调用（每条并行工具调用都触发一次 `PostToolUse`）。哪怕是一次只做两三件事的普通提问，单轮也极易突破 7 次工具调用，在**单轮结束时当场触发 Stop 拦截**（背离了「多轮对话中间隔一段时间再反思」的初衷）。
2. **判定条件误用历史峰值 `maxConsecutiveSteps` 而非当前值 `consecutiveNonMemorySteps`**：
   - `scripts/hook.mjs` L108-112 在重置前记录历史峰值 `s.maxConsecutiveSteps`，而 L217 判定却写为：
     ```js
     s.maxConsecutiveSteps >= threshold &&
     !lastIsMem &&
     s.reflectedTurnSeq !== s.turnSeq
     ```
   - 这意味着即使助手在本轮中途调用过 `memory_*` 工具把 `consecutiveNonMemorySteps` 清零为 `0`，只要之前曾出现过 `>= 7` 的峰值且最后一次工具调用不是 `memory_*`，该轮结束时仍然会触发反思拦截。
   - （参考对比：`docs/DESIGN.md` L255 文档写的是 `consecutiveNonMemorySteps >= reflectTurns`，实现代码与设计文档也不一致。）

### 根因 4：Plan / Execute 双模型架构放大了“仅回确认句”概率
- 在 AGY Plan → Execute 流程中，规划阶段的只读检索、`exit_plan_mode` 与执行阶段的 `update_steps` / `update_focus` / 命令执行共享同一个 `conversationId` 账本（`src/session.mjs`），极易跨过阈值。
- 并且执行模型（Execution Model）严格遵循字面指令执行，面对 `prompts/zh/reflect.md` 的「直接收尾答复即可」时，几乎必然只输出一句极简确认，而不会主动复述上一阶段（或拦截前）的完整报告。

### 根因 5：历史教训层级错配，未进入首轮强约束或代码修复
- 2026-12-05 19:08 记入的教训 `0mxab6y3m-c066b2d097c048b88bd272e316` 虽准确描述了「AGY Stop hook 拦截后，拦截前的助手长回复会被前端折叠隐藏；hook 续写收尾时须重新输出完整答复正文」，但：
  1. 它以 `level: lesson` 存储，仅在用户消息命中关键词（如 `Stop hook`、`折叠`）时才由 `PreInvocation` 召回；日常提问不会提及这些词，因此后续轮次里助手完全收不到这条提示；
  2. 该经验未回流修改 `prompts/zh/reflect.md` 与 `scripts/hook.mjs`，导致同日内反复踩中同一颗雷。

---

## 四、复现条件与验证要点

1. 打开任意无记忆相关关键词的日常对话（不触发 `0mxab6y3m` 召回）。
2. 发送一个会触发 ≥ 7 次工具调用的任务（包含 `update_focus`、`update_steps`、`read_file`、`run_command` 等，末步不要调用 `memory_*`）。
3. 助手在首段生成完整长回复后准备结束回合，即可稳定观察到 `scripts/hook.mjs Stop` 返回 `{"decision":"continue","reason":"[hakimem-reflect]..."}`，以及前端将先前长回复折叠、仅保留续轮简短确认的现象。

---

## 五、正式修复方案建议（供切换至 `G:\_dev\Hakimem` 后拍板）

### 方案一：架构级根治——取消或默认禁用 `Stop` 拦截续轮（强烈推荐优先评估）

既然 AGY 桌面端的 `Stop` `decision: "continue"` 天生会折叠前文、且在 ACP/IM 链路会污染最终回复，建议重新审视 `docs/PLAN.md` **D2** 决策：

- **选项 1A（延迟到下一轮 `PreInvocation` 注入提醒，零吞正文、零额外输出轮次）**：
  - `PostToolUse` 达阈值时，仅在 `sessions/<id>.json` 打标 `reflectPending = true`；
  - `Stop` Hook **直接放行（返回 `{}`）**，绝不拦截助手向用户展示的正式答复；
  - 当用户发出下一条消息时，`PreInvocation` 检测到 `reflectPending === true`，在 `injectSteps[0].systemMessage.systemMessage` 中附带一段精简的「[hakimem-reflect] 记忆反思提醒」并清除标记，让模型在下一轮自然顺带补记上一段重要记忆。
  - **优点**：彻底消除前端折叠吞回复；彻底消除额外续轮对用户答复节奏和 ACP/IM 链路的干扰；无需模型重复输出两遍长正文（省 token）。
  - **权衡**：反思从“当轮即时”变为“下轮顺带”；若会话到此彻底结束不再发下一条消息，则靠 `/dream` 或后续对话兜底（也可在阈值达到时结合桌面通知/状态提示）。

- **选项 1B（彻底关闭自动 Stop 续轮）**：
  - 将自动反思改为可选项且默认关闭（`reflectEnabled: false`），依靠 `rules/AGENTS.md` 提示重要决策随手写入 + `/dream` 三轮整理。

### 方案二：若仍需保留 `Stop` Hook 拦截（必须同步完成以下四项加固）

1. **修正 `prompts/zh/reflect.md`（与对应英文模板如有）**：
   - 在顶部和末尾加入强约束：**「重要：AGY 会在 Stop Hook 拦截后折叠隐藏你之前输出的回复正文，用户最终只能看到本续轮的最后一段输出。如果你在被拦截前已经生成了给用户的答复正文、操作结果或提醒，请在完成记忆工具调用后，务必将完整正文（或合并后的完整答复）重新输出一遍，严禁只回复“已记入记忆”等简短确认！」**
   - 删改第 28 行易引起误解的「直接收尾答复即可」措辞。
   - **注意**：即使加上此约束，仍存在模型重复输出两遍长文、双倍消耗输出 token 的代价，且依赖模型不漏遵守指令。
2. **修复 `scripts/hook.mjs` 与 `src/paths.mjs` 记步口径与判定 Bug**：
   - 将 `scripts/hook.mjs` L217 的 `s.maxConsecutiveSteps >= threshold` 修正为 `s.consecutiveNonMemorySteps >= threshold`（与 `docs/DESIGN.md` 对齐）；
   - 过滤纯 UI / 流程控制元工具（`update_focus`、`update_steps`、`enter_plan_mode`、`exit_plan_mode`、`ask_question` 等），不计入有效工作步数；
   - 评估改按「用户交互轮次（`turnSeq` 增量）+ 实质工具调用」混合计步，并调高默认阈值，避免单轮长操作动辄当场拦截。
3. **增加开关与通道隔离**：
   - 在 `src/paths.mjs` 配置中新增 `reflectEnabled`（或支持 `reflectMode: 'stop' | 'preinvocation' | 'off'`）及环境变量开关（如 `HAKIMEM_DISABLE_REFLECT=1`），便于 `agy acp` / IM 通道或用户按需关闭。
4. **同步更新测试、文档与旧记忆**：
   - 更新 `tests/hooks.test.mjs` 覆盖新判定逻辑、元工具过滤与开关控制；
   - 更新 `docs/DESIGN.md` 与 `docs/PLAN.md` D2 决策记录；
   - 视最终采用方案一还是方案二，将记忆 `0mxab6y3m-c066b2d097c048b88bd272e316` 与 `0mxakgp1n-49f0d2aa610147d8b12a97de55` 标记为 `stale` / `archived` 或升级为有效准则。

---

## 六、进入 `G:\_dev\Hakimem` 后的待决策清单

1. **核心架构拍板**：彻底弃用 `Stop` `decision: "continue"`（采用方案一 1A「延迟到下轮 `PreInvocation`」或 1B「默认关闭」），还是保留并加固 `Stop` 拦截（方案二）？
2. **计步口径确认**：`PostToolUse` 是否过滤元工具，并是否改按「轮次 + 实质变更」计数？
3. **ACP / IM 隔离方式**：通过环境变量（如 `HAKIMEM_DISABLE_REFLECT=1`）还是进程/宿主特征识别自动跳过？

---

## 七、修复落地摘要（2026-12-06）

核查源码时额外确认两项连带 Bug 并一并修复：
1. **跨轮计数被每轮清零**：原 `scripts/hook.mjs` 在每次新轮次 `PreInvocation` 与正常 `Stop` 时都将 `consecutiveNonMemorySteps` 归零，导致多轮短对话永不触发、单轮长操作却频频当场被拦。现改为仅在调用记忆工具或实际注入/触发反思后清零，并同时追踪 `consecutiveNonMemoryTurns`（默认阈值 `7`）与过滤元工具后的 `consecutiveNonMemorySteps`（默认阈值 `15`）。
2. **`lastIsMem` 漏判 Lazy MCP 记忆工具**：原 `Stop` 调用 `isMemoryToolCall(s.lastToolName, {})` 时未保留 `args`，导致末步通过 `call_mcp_tool` 调用 `memory_dream` / `memory_find_similar` / `memory_status` 时被误判为非记忆工具。现改为在 `PostToolUse` 实时记录布尔值 `lastToolWasMemory` 与 `turnUsedMemory`。

主要改动：
- `src/paths.mjs`：新增 `reflectSteps: 15`、`reflectMode: 'preinvocation'`（支持 `'preinvocation' | 'stop' | 'off'`）及 `resolveReflectMode`（支持 `HAKIMEM_DISABLE_REFLECT=1` 与 `HAKIMEM_REFLECT_MODE`）。
- `src/session.mjs` & `src/reflect.mjs`：移除 `maxConsecutiveSteps` 历史峰值字段，新增 `consecutiveNonMemoryTurns` / `lastToolWasMemory` / `turnUsedMemory` / `reflectPending`，新增 UI/流程元工具过滤表 `IGNORED_META_TOOLS` 与 `shouldScheduleReflect`。
- `scripts/hook.mjs`：默认 `preinvocation` 模式下 `Stop` 永远返回 `{}` 放行并在达标时打标 `reflectPending`，于下一轮 `PreInvocation` 将精简旁白版 `prompts/zh/reflect-preinvocation.md` 与命中记忆合并注入；`prompts/zh/reflect.md` 同步加固防折叠复述约束以保护显式开启 `stop` 模式的场景。
