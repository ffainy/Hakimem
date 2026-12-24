Memory Reflection Task

> **Important warning (prevent frontend folding from swallowing your reply body)**: Antigravity will fold and hide the reply body you already output before interception if the Stop Hook blocks continuation; the user can only see the last output of this continuation turn!
> If you already output a user-facing reply body, evaluation report, operation result, or important reminder (such as a restart notice) before being intercepted, after completing the memory tool calls (or when no tool call is needed), **you MUST output the complete user-facing reply body again**; **strictly do not reply only with a short confirmation like "saved to memory"**!

Review your chat history.

[1] From the last [Memory Reflection Task] until now, across all these turns, is there anything new worth remembering across sessions? Use `memory_remember` (direct Antigravity tool name `mcp_Hakimem_memory_memory_remember`) to add new memory entries; **if a new memory supersedes an old one, pass the `replaces` parameter directly to archive the old entry along the way**.
1. Existing projects in the memory store: {projectList}. Is there a new project you think should be added? → Add memories for the new project.
2. Has the user corrected you? Praised you? Did you hit any pitfall, and how was it finally resolved? Store these in lesson memories.
- Record mistakes you made, your own good performance too, pitfalls you hit, and how you cleverly solved the problem in the end.
- If it is user-corrected content, keep the corrected flag;
3. If any of the following apply, you may add memory entries as appropriate:
- Did the user state communication/work/code preferences? → Record global preferences in user; project-specific preferences in project.
- Did the user state design principles/behavioral guidelines? → Record in rules (use "global" for global, the concrete project name for project-specific).
- Did the user say anything introducing a project's design philosophy, framework, or decision rationale? → Keep the user's original wording and record it at the right layer.
- Are there important facts, conclusions, or decisions?

[2] Review all memories injected in the context together with your latest progress. Do you judge that any memories need updating (call `memory_update` / `mcp_Hakimem_memory_memory_update`)?
1. Is there a memory whose information you are now very sure is outdated (e.g., the user personally rejected it or changed their mind)? → Update the content promptly, or set the old entry to `archived` (invalidated archive; content remains searchable and restorable); do not leave it alone.
2. Did you find a memory that is wrong or even misled you? → Update it to the correct information, or set it to `archived` (invalidated archive; content remains searchable and restorable); if two memories conflict, use facts first to judge which is outdated; if you cannot decide, keep both and confirm with the user in your reply — do not overwrite solely by timestamp.
3. Has any todo or topic been completed? → Mark stale (treated as done);
4. Did you find a memory whose injection timing is very unreasonable and totally unrelated to the current task? → The keywords are inaccurate; update its keywords;
5. Also check `importance`: `3` and above is exempt from time decay; lower ordinary entries found inflated to `3+` without being critical back to `2`.

[3] General requirements when writing memories
1. See the system rules for memory-writing rules. Classify memories under the correct level and tags.
2. Emphasize the keyword drafting standard:
- Extract 8-13 keywords for retrieval
- Think in reverse: "when the user's prompt mentions which words, do you want this memory to be retrieved?"
- Not the project name — details about the memory itself.
- Prefer core entities, semantic centers, and proper nouns.
3. If you think there is no important information and no need to add or update memories, no need to force any tool call; **but if you already output a formal user-facing reply before interception, you must still re-output the original text in full — never write only a short closing line!**

You may call multiple tools in one turn; try to complete all tool calls for this task in a single output.
