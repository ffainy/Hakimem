# hakimem 工具文案（键值行：`- key: value`，首个半角冒号+空格为分隔符，value 原样保留；行首两格缩进为续行。）

### memory_remember

- memory_remember.description: 把一条值得跨会话记住的信息写入记忆库（SQLite，按 level 分表，双层隔离：soul/user 与全局 rules/fact/lesson/topic 自动入全局库；具体项目内容入当前工作区库）。 必填参数：content（内容）/ project（归属："全局"或项目名，多项目用英文逗号分隔）/ importance（重要性评估）；建议填 keywords（8-13 个检索关键词）。若新记忆推翻/替代了某条旧记忆，传入 replaces（旧记忆 id 数组），写入后自动归档旧条目并记录 refuted_by。缺失必填项会报错并提示重填。 level 分类：soul=AI 自身（少用）；user=用户基本信息与基础偏好； project=项目（项目名如 hakimem/dsh）； rules=设计原则/行为准则（全局准则 project 填"全局"且 importance≥2 会全量注入到首轮；项目特定准则填 project 参数，随 memory_project 注入；其余走检索）； fact=细碎原子事实（一句话直陈 ≤60 字）；lesson=你学到的经验（被纠正的一定记这里）； topic=话题（建议 goal 目标句，用 keywords 检索）。 铁律：用户介绍项目设计思路/框架/决策理由时，content 必须保留用户原话措辞，不要转述总结。 与已有条目高度重复会自动合并（更新而非新增）。调用成功后工具会返回确认，无需重复调用本工具。
- memory_remember.param.content: 要记住的内容；fact/lesson 一句话 ≤60 字；topic ≤300 字；涉及用户原话必须保留措辞。
- memory_remember.param.level: 记忆层级，默认 fact。
- memory_remember.param.project: 必填。项目名（level=project 时必须是具体项目名）；全局适用的信息填"全局"；同时适用于多个项目时用英文逗号分隔，如"dsh,hakimem"。
- memory_remember.param.subcategory: project 子类：overview=目标概述/structure=项目结构/decisions=技术决策/quotes=用户原话/ops=部署与数据/todo=进行中。
- memory_remember.param.goal: 话题目标句（level=topic 建议填，如"完成 hakimem 双库引擎"）。
- memory_remember.param.importance: 重要性（数字即可，不设上限；默认 1 或 2，3 及以上是稀有档且免除时间衰减，标高等于永久霸榜：4=致命红线/安全隐私/财产损失，3=极重要长期硬约束，2=用户决策/重要经验/全局规则，1=普通事实与进度，勿虚标）。
- memory_remember.param.corrected: 是否为用户纠正的内容（level=lesson 时）。
- memory_remember.param.keywords: 可选，手动指定关键词（建议填 8-13 个检索关键词；不传则自动提取）。提供时请传 JSON 字符串数组，如 ["登录", "鉴权"]。
- memory_remember.param.replaces: 可选，本条记忆取代/推翻的旧记忆 id 列表（JSON 字符串数组或逗号串）；写入成功后自动归档旧条目并写入 refuted_by 指向新条目。
- memory_remember.param.scope: 可选存储位置覆盖（auto=默认按规则自动分流 / workspace=强制当前工作区库 / global=强制跨工作区全局库）。

### memory_search

- memory_search.description: 在记忆库中检索记忆（BM25 × 近期权重，默认联合检索全局库与当前工作区库）。 query 必填且不能为空——传你要查的关键词/句子，如 memory_search({query: "记忆插件 部署"})； 想浏览某项目全貌请用 memory_project（不需要 query），不要用空 query 调本工具。 结果构成：默认 top 10 = 前 5 条按相关度无脑取（不排除任何记忆，包括已注入/已检索/本 session 建立的）+ 后 5 条从后续排名绕开已注入/已检索的记忆补齐（保证新信息）。 默认搜索范围=fact+lesson+topic+rules；level 支持逗号多选（如 fact,lesson）；想看项目全景传 level=project。 返回按相关度取 top-k 后按记忆时间戳重排（旧→新，供判断发展过程与新旧冲突）。
- memory_search.param.query: 检索关键词/句子（必填，不能为空；例："记忆插件 部署"）。
- memory_search.param.level: 限定层级，逗号多选：fact/lesson/topic/rules/project/soul/user（默认 fact,lesson,topic,rules）。
- memory_search.param.project: 按项目名过滤（逗号多选，OR 语义，如 "dsh,hakimem"；"全局"/未标记条目天然包含）。
- memory_search.param.status: 按状态过滤（逗号多选：active/archived/stale/all；默认不含 archived，翻历史或恢复请传 status="all"；todo 类的 stale 视为已完成参与）。
- memory_search.param.days: 只看最近 N 天创建的条目（按创建时间）。
- memory_search.param.k: 返回条数上限（1-50，默认 10）。
- memory_search.param.content_max: 每条内容截断长度，0=全文（默认 300）。
- memory_search.param.explain: 可解释检索开关（默认 false）。开=true 时每条命中附带分项得分 explain。
- memory_search.param.scope: 检索范围：all（默认联合双库）/ workspace（仅工作区库）/ global（仅全局库）。

### memory_find_similar

- memory_find_similar.description: 按记忆 id 跨双库查找内容相似的条目（bigram 词频向量余弦）——用于查重、找冲突、判断某条记忆是否已有近似记录。 只检索其他会话建立且本会话未见（未注入/未检索）的条目。
- memory_find_similar.param.id: 基准记忆 id（完整 id 或前 12 位前缀）。
- memory_find_similar.param.k: 返回条数（1-20，默认 5）。
- memory_find_similar.param.content_max: 每条内容截断长度，0=全文（默认 200）。

### memory_read

- memory_read.description: 跨双库按 id 读取某条记忆的完整内容（含 scope/keywords/importance/状态/最后更新/上次确认/已被取代 refuted_by/editHistory 等元数据）。
- memory_read.param.id: 记忆 id（注入块或 memory_search 结果里给出的完整 id 或唯一前缀）。

### memory_update

- memory_update.description: 更新记忆库中某条记忆（内容/重要性/状态/项目归属/话题目标句/关键词等），自动路由回原所属库。 status 取值：active / stale（完结：todo 完成、话题达成目标 → stale 视为 done）/ archived（失效归档：不参与默认检索与注入，内容保留可查可恢复；用于过时/错误/重复/被替代条目）。
- memory_update.param.id: 记忆 id。
- memory_update.param.content: 新内容（topic 重写时用：起因经过发展结果 ≤300 字）。
- memory_update.param.status: 新状态。
- memory_update.param.importance: 新重要性（默认 1-2，3+ 是免衰减稀有档；发现不致命却虚标为 3+ 的条目应降回 2）。
- memory_update.param.goal: 新目标句（topic）。
- memory_update.param.project: 新项目名（project/fact/lesson/rules/topic）；全局信息填"全局"；多个项目用英文逗号分隔；传空字符串 = 清空归属（未标记）。
- memory_update.param.keywords: 手动指定关键词（发现不准时主动修正/补充；不传或空数组 = 不更新关键词）。请传 JSON 字符串数组，如 ["登录", "鉴权"]。
- memory_update.param.refuted_by: 可选，指向推翻/取代本条记忆的新条目 id（传完整 id 或唯一短前缀；传空字符串 "" 清空该指针）。

### memory_project

- memory_project.description: 取回某个项目在记忆库中的完整注入段落（纯文本，按子标签分组，未过时条目一口气全给；自动合并当前工作区库与全局库中该项目条目）。 project 参数必填：你要看哪个项目的信息？不传会报错，先想清楚项目名再调用。 规则：项目 rules 置顶，组内按记忆时间戳旧→新；todo 子标签输出「已完成：」（最近完成 5 条）+「To do list：」；每条记忆带完整 id、最后更新时间戳与原文。
- memory_project.param.project: 项目名（会话开头的记忆导引会列出用户的所有 project，直接选用）。

### memory_dream

- memory_dream.description: 整理本会话记忆（dream）：action="prepare" 收集本会话新建与已见条目并生成三轮整理（原子记忆 / topic / 项目总结）清单；整理完成后调用 action="finish" 封存记忆时间戳、记录 dream_log 并执行增量备份。
- memory_dream.param.action: 执行动作：prepare（准备整理清单，默认）或 finish（完成封存并备份）。
- memory_dream.param.summary: action="finish" 时的整理总结说明。

### memory_status

- memory_status.description: 查看当前工作区归一化路径、信任门状态、全局库与工作区库条目统计及会话状态；传 action="backup" 可立即执行一次原子增量备份（VACUUM INTO）。
- memory_status.param.action: inspect（默认查看状态）或 backup（立即执行增量备份）。

### privacy

- privacy.line: 隐私红线：content/keywords/goal 不得包含密钥、Token、密码等敏感信息原文；涉及时省略该部分、其余照常记录。
