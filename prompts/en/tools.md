# hakimem tool descriptions (key-value lines: `- key: value`; the first ASCII colon+space is the separator, value is preserved verbatim; two leading spaces continue a value.)

### memory_remember

- memory_remember.description: Save one piece of information worth remembering across sessions into the memory store (SQLite, split by level, dual-layer isolation: soul/user and global rules/fact/lesson/topic go to the global DB automatically; project-specific content goes to the current workspace DB). Required parameters: content (the content) / project (ownership: "global" or a project name; comma-separated for multiple projects) / importance (importance assessment); recommended: keywords (8-13 search keywords). If this new memory overturns/replaces an old memory, pass replaces (array of old memory ids); after writing, the old entries are automatically archived and refuted_by is recorded. Missing required parameters raise an error prompting you to fill them in. Level categories: soul=AI's own traits (rarely used); user=basic user info and preferences; project=project info (project name such as hakimem/dsh); rules=design principles/behavioral guidelines (global rules use project "global" with importance>=2 to be fully injected on the first turn; project-specific rules use the project parameter and are injected with memory_project; the rest go through retrieval); fact=small atomic facts (one direct sentence, <=60 chars); lesson=lessons learned (always record corrections here); topic=topics (recommended to use a goal sentence and retrieve via keywords). Hard rule: when the user introduces a project's design philosophy/framework/decision rationale, the content MUST keep the user's original wording, not a paraphrase or summary. Highly similar entries are automatically merged (updated instead of added). On success the tool returns a confirmation; no need to call it again.
- memory_remember.param.content: Content to remember; for fact/lesson use one sentence <=60 chars; for topic <=300 chars; keep the user's exact wording for quotes.
- memory_remember.param.level: Memory level, default fact.
- memory_remember.param.project: Required. Project name (must be a concrete project name when level=project); for globally applicable information use "global"; for multiple projects use comma-separated names, e.g. "dsh,hakimem".
- memory_remember.param.subcategory: Project subcategory: overview=goal summary/structure=project structure/decisions=technical decisions/quotes=user quotes/ops=deployment & data/todo=in progress.
- memory_remember.param.goal: Topic goal sentence (recommended when level=topic, e.g. "Finish the hakimem dual-DB engine").
- memory_remember.param.importance: Importance (number only, no upper limit; default 1 or 2; 3 and above is a rare tier exempt from time decay, and inflating it means permanently dominating retrieval: 4=fatal red line/security/privacy/financial loss, 3=critical long-term hard constraint, 2=user decision/important lesson/global rule, 1=ordinary fact or progress; do not inflate).
- memory_remember.param.corrected: Whether the content is a user correction (when level=lesson).
- memory_remember.param.keywords: Optional, manually specified keywords (8-13 search keywords recommended; auto-extracted when omitted). When provided, pass a JSON string array, e.g. ["login", "auth"].
- memory_remember.param.replaces: Optional, list of old memory ids this memory supersedes/overturns (JSON string array or comma-separated string); after a successful write, old entries are automatically archived and refuted_by is written to point to the new entry.
- memory_remember.param.scope: Optional storage-location override (auto=default routing by rules / workspace=force current workspace DB / global=force cross-workspace global DB).

### memory_search

- memory_search.description: Search memories in the memory store (BM25 × recency weight; by default searches both the global DB and the current workspace DB). query is required and cannot be empty — pass the keywords/sentence you want to find, e.g. memory_search({query: "memory plugin deployment"}); to browse a project overview use memory_project (no query needed), do not call this tool with an empty query. Result composition: default top 10 = the top 5 by relevance taken directly (excluding nothing, including injected/searched/created-this-session memories) + the next 5 from lower ranks skipping already-injected/searched memories (to guarantee new information). Default search scope=fact+lesson+topic+rules; level accepts comma-separated multi-select (e.g. fact,lesson); pass level=project to view a project overview. Results are returned as top-k by relevance then re-sorted by memory timestamp (old→new, to help judge evolution and conflicts).
- memory_search.param.query: Search keywords/sentence (required, cannot be empty; e.g. "memory plugin deployment").
- memory_search.param.level: Limit levels, comma-separated multi-select: fact/lesson/topic/rules/project/soul/user (default fact,lesson,topic,rules).
- memory_search.param.project: Filter by project name (comma-separated multi-select, OR semantics, e.g. "dsh,hakimem"; "global"/unlabeled entries are always included).
- memory_search.param.status: Filter by status (comma-separated multi-select: active/archived/stale/all; archived is excluded by default, pass status="all" to review history or restore; stale todos are treated as done).
- memory_search.param.days: Only memories created within the last N days (by creation time).
- memory_search.param.k: Max number of results (1-50, default 10).
- memory_search.param.content_max: Truncate each content to this length, 0=full text (default 300).
- memory_search.param.explain: Explainable search toggle (default false). When true, each hit includes sub-score explain.
- memory_search.param.scope: Search scope: all (default, both DBs) / workspace (workspace DB only) / global (global DB only).

### memory_find_similar

- memory_find_similar.description: Find memories with similar content by memory id across both DBs (bigram term-frequency vector cosine) — for deduplication, conflict finding, and judging whether a memory has near-duplicates. Only searches entries created in other sessions and not yet seen in this session (not injected/not searched).
- memory_find_similar.param.id: Base memory id (full id or first 12-char prefix).
- memory_find_similar.param.k: Number of results (1-20, default 5).
- memory_find_similar.param.content_max: Truncate each content to this length, 0=full text (default 200).

### memory_read

- memory_read.description: Read the full content of a memory by id across both DBs (including scope/keywords/importance/status/last updated/last verified/superseded refuted_by/editHistory and other metadata).
- memory_read.param.id: Memory id (full id or unique prefix from an injected block or memory_search result).

### memory_update

- memory_update.description: Update a memory in the memory store (content/importance/status/project ownership/topic goal/keywords, etc.), automatically routed back to the DB it belongs to. status values: active / stale (finished: todo done, topic goal reached → stale is treated as done) / archived (invalidated archive: excluded from default retrieval and injection, content kept searchable and restorable; use for outdated/wrong/duplicate/superseded entries).
- memory_update.param.id: Memory id.
- memory_update.param.content: New content (for topic rewrite: cause-process-development-result <=300 chars).
- memory_update.param.status: New status.
- memory_update.param.importance: New importance (default 1-2; 3+ is the decay-exempt rare tier; entries found to be inflated to 3+ without being critical should be lowered back to 2).
- memory_update.param.goal: New goal sentence (topic).
- memory_update.param.project: New project name (project/fact/lesson/rules/topic); use "global" for global information; comma-separate multiple projects; pass an empty string to clear ownership (unlabeled).
- memory_update.param.keywords: Manually specify keywords (proactively fix/supplement when inaccurate; omit or pass an empty array to leave keywords unchanged). Pass a JSON string array, e.g. ["login", "auth"].
- memory_update.param.refuted_by: Optional, id of the new entry that overturns/supersedes this memory (pass full id or unique short prefix; pass "" to clear the pointer).

### memory_project

- memory_project.description: Retrieve the full injected section of a project from the memory store (plain text, grouped by subcategory, all non-outdated entries at once; automatically merges entries for this project from the current workspace DB and the global DB). project is required: which project's information do you want? Calling without it raises an error — decide the project name first. Rules: project rules are placed first; within a group sorted by memory timestamp old→new; todo subcategory outputs "Done:" (last 5 completed) + "To do list:"; each memory includes full id, last updated timestamp, and original text.
- memory_project.param.project: Project name (the memory guide at the start of the session lists all user projects; pick from it).

### memory_dream

- memory_dream.description: Consolidate memories of this session (dream): action="prepare" collects entries newly created or seen in this session and generates a three-round consolidation list (atomic memories / topic / project summary); after consolidation call action="finish" to seal memory timestamps, record dream_log, and run an incremental backup.
- memory_dream.param.action: Action: prepare (prepare consolidation list, default) or finish (finish sealing and backup).
- memory_dream.param.summary: Consolidation summary note for action="finish".

### memory_status

- memory_status.description: Inspect the current workspace normalized path, trust-gate state, global and workspace DB entry statistics, and session state; pass action="backup" to run an atomic incremental backup immediately (VACUUM INTO).
- memory_status.param.action: inspect (default, inspect status) or backup (run incremental backup now).

### privacy

- privacy.line: Privacy red line: content/keywords/goal must not contain secret keys, tokens, passwords, or other sensitive information verbatim; omit that part and record the rest as usual.
