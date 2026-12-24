<div align="center">
  <img src="./assets/logo.svg" alt="Hakimem Logo" width="112" height="112" />
  <h1>Hakimem</h1>
  <p><em>Keep the shared context, hard-won lessons, and project threads so every new chat picks up naturally.</em></p>
  <p><a href="./README.md">简体中文</a> · <strong>English</strong></p>
</div>

Opening a fresh chat or switching over to another repository loses its charm fast when you have to repeat your habits, hard rules, and project backstory all over again. **Hakimem** (`Haki` + `mem`) quietly catches what ought to stay remembered: cross-workspace preferences live in your global store, while architecture decisions and open threads stay tucked inside each project's own database. In everyday conversation, only the matching fragments surface when the topic calls for them, and after a long pause away it offers just a single quiet reminder of when you last worked together — never stealing focus or flooding the prompt; whenever things pile up, `/dream` tidies the slate and snapshots a clean backup.

---

## What It Brings

- **Dual-Layer SQLite Isolation**: Global traits and universal rules live in `~/.gemini/config/hakimem/global.db`, while project-specific context is lazily created per Git root at `<gitRoot>/.hakimem/memory.db` — zero cross-project bleed, full reuse of global experience.
- **Automatic Injection & Keyword Recall**: `SessionStart` seeds Turn 1 with your long-term snapshot and workspace guide without touching your opening prompt; from Turn 2 onward, `PreInvocation` recalls Top-2 relevant entries via BM25 + recency decay with per-session deduplication.
- **Zero-Noise Time Sense**: Surfaces a one-line timestamp hint only at session start or after an in-session idle gap past `idleGapMinutes` (default `120`), staying completely silent during active back-and-forth chats.
- **Silent Marking, Deferred Reflection**: Filters UI/flow meta-tools while tracking substantive steps and memory-less turns across turns; once thresholds are met, it marks silently at `Stop` and nudges on the next `PreInvocation` without collapsing or hijacking replies.
- **Three Practical Skills**: `/dream` runs three-round memory consolidation with atomic `VACUUM INTO` backups; `/hakimem-trust` guards pre-existing `.hakimem/` folders in external repos; `/hakimem-migrate` performs read-only, idempotent import from legacy `.dsh-meow/memory.db` files.

---

## Installation & Technical Overview

- **Requirement**: Node.js `>= 25.0.0` (pure ESM + built-in `node:sqlite`, zero external dependencies, zero native compilation).
- **Validate, Install & Test**:

```bash
agy plugin validate --strict .   # Validate manifest and all components
agy plugin install .             # Install into local Antigravity plugins directory
npm test                         # Run unit and integration tests
```

- **Local Development Mounting**: Point `~/.gemini/config/plugins.json` directly at the parent directory (avoid `mklink /J` on Windows, as Antigravity Language Server skips NTFS Junctions):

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

- **Seven-Layer Model & MCP Tools**: Layers cover `soul` / `user` / `project` (`overview`, `structure`, `decisions`, `quotes`, `ops`, `todo`) / `rules` / `fact` / `lesson` / `topic`. Eager tools: `memory_remember`, `memory_search`, `memory_project`, `memory_read`, `memory_update`; lazy tools: `memory_find_similar`, `memory_dream`, `memory_status`.
- **Configuration & Env Overrides** (`~/.gemini/config/hakimem/config.json`):
  - `promptLang` (default `"zh"`; accepts `"en"`, `"auto"` to detect the system locale, and region codes such as `zh-CN` / `en-US` which are normalized). Controls injected labels, tool descriptions/receipts, reflection and `/dream` prompts, and CLI messages. Language packs live in `prompts/<lang>/` (currently `zh` and `en`); missing files or keys fall back to `zh` key by key.
  - `reflectMode` (default `"preinvocation"`, or `"stop"` / `"off"`), `reflectTurns` (default `7`), `reflectSteps` (default `15`), `idleGapMinutes` (default `120`, `0` disables), `sessionGapNotice` (default `true`).
  - Environment variables: `HAKIMEM_PROMPT_LANG` (overrides `promptLang` in `config.json`), `HAKIMEM_DISABLE_REFLECT=1`, `HAKIMEM_REFLECT_MODE=preinvocation|stop|off` (overrides `config.json`), `HAKIMEM_DISABLE_TIME_SENSE=1`.
  - Note: `rules/AGENTS.md` and `skills/*/SKILL.md` are static Antigravity plugin files and currently remain in Chinese; they do not follow `promptLang`.

---

## Credits

- Inspired in early design by `meow-memory`'s layered memory model and automated memory flow, and independently evolved and maintained thereafter.
