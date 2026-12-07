# Hakimem 🐱🧠

[简体中文](./README.md) · **English**

Native global cross-workspace memory plugin for Antigravity (App / CLI / IDE). Built on **Node.js ≥ 25 native `node:sqlite`** with zero external dependencies and zero native module compilation, providing persistent dual-layer SQLite memory across workspaces and sessions.

## Core Features

- **Dual-Layer SQLite Isolation**:
  - **Global Database** (`~/.gemini/config/hakimem/global.db`): Stores `soul`, `user`, and global `rules` / `fact` / `lesson` / `topic` entries.
  - **Workspace Database** (`<gitRoot>/.hakimem/memory.db`): Isolates project-specific memories per Git repository root, created lazily on first write.
- **Seven-Layer Memory Model**: `soul`, `user`, `project` (with 6 subcategories: `overview`, `structure`, `decisions`, `quotes`, `ops`, `todo`), `rules`, `fact`, `lesson`, and `topic`.
- **Automated Memory Flow (Lifecycle Hooks)**:
  - `SessionStart`: Automatically injects the long-term memory snapshot and project guide on the first turn (including last interaction time in this workspace or across sessions) without rewriting the user's opening prompt.
  - `PreInvocation`: Starting from Turn 2, recalls Top-2 relevant memories by keyword with per-session deduplication; attaches a single-line `[Time Sense]` return notice only when in-session idle time exceeds the threshold (default `120` minutes), keeping active chats noise-free.
  - `PreToolUse` / `PostToolUse` / `Stop`: Propagates workspace context automatically; filters UI/flow meta-tools and accumulates substantive steps and memory-less turns across turns, silently marking at `Stop` when thresholds are reached and prompting reflection on the next `PreInvocation` without collapsing or polluting responses.
- **Zero-Dependency Ready**: Pure Node.js ESM + built-in `node:sqlite` — no `npm install` or native compilation required.

## Requirements & Installation

- **Requirement**: Node.js `>= 25.0.0`

```bash
# Validate plugin manifest and all components
agy plugin validate --strict .

# Install to local Antigravity global plugins directory
agy plugin install .

# Run unit and integration tests
npm test
```

> **Local Development Mounting**: Mount the source directory directly via `entries` + `include_only` in `~/.gemini/config/plugins.json` (e.g. `G:/_dev` + `["Hakimem"]`) instead of copying files; Antigravity Language Server skips NTFS Junctions on Windows, so avoid `mklink /J`.

## Usage

### 1. Daily Conversations (Automatic)

Once enabled, no manual toggle is needed:
- New sessions automatically load your global long-term memories and current workspace guide on Turn 1;
- Subsequent turns automatically recall relevant historical memories by keywords;
- The agent uses built-in MCP tools as needed:
  - **Eager Tools**: `memory_remember`, `memory_search`, `memory_project`, `memory_read`, `memory_update`;
  - **Lazy Tools**: `memory_find_similar`, `memory_dream`, `memory_status`.

### 2. Built-in Skills

- `/dream`: Runs three-round memory consolidation (atomic memories / topics / project summary) and creates atomic incremental backups via `VACUUM INTO`.
- `/hakimem-trust`: Manages the security trust gate for pre-existing `.hakimem/` directories in external repositories (`disable-model-invocation: true`, manual invocation only).
- `/hakimem-migrate`: Performs read-only, idempotent import from legacy `.dsh-meow/memory.db` databases, routing entries into global and workspace databases automatically.

### 3. Reflection Configuration & Environment Variables

Customize automatic reflection and time sense via `~/.gemini/config/hakimem/config.json` or environment variables:

- `reflectMode` (default `"preinvocation"`):
  - `"preinvocation"`: Silently marks at `Stop` once thresholds are met and surfaces a reflection reminder in the next `PreInvocation` (recommended).
  - `"stop"`: Explicitly enables `Stop` hook continuation.
  - `"off"`: Disables automatic reflection reminders.
- `reflectTurns` (default `7`): Consecutive user turns without memory tool usage before triggering reflection.
- `reflectSteps` (default `15`): Cross-turn substantive non-memory tool calls before triggering reflection (automatically filters UI/flow meta-tools such as `update_focus`, `update_steps`, `enter_plan_mode`, `exit_plan_mode`, and `ask_question`).
- `idleGapMinutes` (default `120`): In-session idle minutes threshold for `[Time Sense]` return notice; set to `0` to disable.
- `sessionGapNotice` (default `true`): Whether `SessionStart` includes the last interaction timestamp for the workspace or globally.
- **Environment Overrides**: `HAKIMEM_DISABLE_REFLECT=1`, `HAKIMEM_REFLECT_MODE=preinvocation|stop|off` (takes precedence over `config.json`), `HAKIMEM_DISABLE_TIME_SENSE=1`.

## Credits

- Inspired in early design by `meow-memory`'s layered memory model and automated memory flow, and independently evolved and maintained thereafter.
