IMPORTANT: This is a public repo. Therefore put nothing personal goes in this dir. no reaserch docs, audits, specs, plans, keys, passwords, personal dir etc. Instead put them one fodler up in personalFiles/. aka ../personalFiles/

# Visual Studio Harness — AI Agent Coding Harness

Monorepo with Bun workspaces. Runtime data lives in the sibling `data/` directory:

```
Visual Studio Harness/
  repoSorce/           # code only (backend, frontend, shared, scripts)
    start.sh           # dev entry point (sources .env for BUN_PATH)
  data/
    dev/               # dev runtime: config.json, sessions/, logs/
    prod/              # prod runtime: config.json, sessions/, logs/
    package/           # compiled binaries: VSH_vX.X.X-linux-x64, etc.
```

Commands (from repo root):
- `bun run dev` — run from source with hot reload (ports 3001 + 5173)
- `bun run build` — build single-file prod binary
- `bun run prod` — build + run the prod binary (port 3002)

Key rules:
- Never write runtime data into the repo dir
- No frontend storage; backend is source of truth
- Config is live-editable (fs.watch)
- MODE env var: dev or prod
- Prod is one executable with embedded frontend; data dir is next to the binary

## CONFIG SAFETY — NON-NEGOTIABLE (read before touching config/schema/installer)

**Incident: 2026-12-08 production config loss.** A feature patch (vox/dictation) made `dictation` a bare-required field in `ConfigFileSchema`. The existing production config predated the field, so `loadConfig()` threw, its `catch` returned a 2-field fallback, and `initConfigWatcher()` immediately called `saveConfig()` — silently overwriting the real config with the fallback. Only `config.json` was destroyed; all `mds/**`, `agents/*.json`, `tools/**`, notes/research/designs/audits, sessions and DBs survived. The exact pre-wipe file was not recoverable from btrfs (old metadata blocks reused); it was reconstructed from the newest prod backup, live agent files, DB prompt/history snapshots, logs, and the captured MCP/dictation blocks.

**DO NOT REPEAT THIS MISTAKE. This is a zero-tolerance rule.**

- NEVER add a bare-required config field. Every new field MUST ship with a schema default or an explicit `migrateConfig()` backfill, plus a test that loads a legacy fixture without that field.
- NEVER persist a fallback over a config that failed JSON/schema validation. Preserve the raw bytes as `config.json.corrupt-<timestamp>`, log loudly, and fail closed. A bad config must never be replaced with defaults.
- NEVER save `config.json` unconditionally on boot. Save only when migration actually changed the value; make saves atomic (temp + rename) and keep `config.json.prev`.
- ALWAYS back up before an installer update, an uninstall, or the first launch after a version/commit change: `<dataDir>/backups/<YYYY-MM-DD_HH-MM-SS>/` must contain `config.json`, `agents/`, `mds/`, `tools/`, `globalPerms.json`, `context-config.json`, notes/research/designs/audits, `session/`, `oauth/`, and a `manifest.json` (plus SQLite `VACUUM INTO` copies when space allows). Back up before seed merges too — seed data can overwrite colliding `mds/` files.
- NEVER allow a destructive update/uninstall to proceed after a failed backup without an explicit user override. For uninstall, write the backup outside the install dir so `rm -rf` cannot delete it.
- If you touch config loading, schema evolution, migrations, installer update/uninstall, or backups, read and follow:
  `../personalFiles/plans/2026-12-08-config-loss-prevention-and-backups.md`

The safety guards are implemented (2026-12-08, commits `b179741..12b9ca1`) with regression tests for legacy/missing `dictation`, invalid-config startup abort, unknown-key preservation, atomic saves, and backup/restore. Keep the tests green; do not weaken these guards.

Tools (V1):
- Native tools via AI SDK multi-step (plan: docs/superpowers/plans/2026-07-11-native-tools-implementation.md)
- Builtins: read, write, edit, apply_patch, grep, glob, bash, todowrite, todoread, skill, find_symbol, read_symbol, task
- Host deps (Fedora): `sudo dnf install ripgrep fd-find` (glob falls back to rg --files if fd missing)
- Env: `visual-studio-harness_WORKSPACE`, `visual-studio-harness_TOOLS_ENABLED=0`, `visual-studio-harness_TOOLS_TRUSTED=1` (auto-allow write/edit/bash/task)
- Skills dirs: `.visual-studio-harness/skills/`, `source/skills/`, `data/{mode}/skills/`


!IMPORTANT! Do NOT stop/restart the front or back. they are both hot reload and dont require manual restarting.
