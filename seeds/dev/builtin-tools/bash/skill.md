# bash — run a command on a persistent, private PTY shell

The `bash` tool runs shell commands on a **sticky, private** shell: a real PTY (a `/bin/bash` process) created lazily for the session and **kept alive across calls**. Use it for deterministic command execution (git, builds, `curl`, package installs, ...) — anything you run and read back.

## Reuse — the same session persists across calls

- All bash calls in a conversation share **one** persistent shell by default, so **environment variables and background state carry over** between calls (`export`, `cd`, jobs, a started dev server).
- **Not a fresh shell each time** — a command that only works in an already-set-up environment works on the second call too.
- A major benefit of this session model: because the shell is a **real TTY**, interactive tools that need one — **`ssh`, `sudo` prompts, REPLs** — work and stay connected across bash calls. A hung interactive command **times out gracefully** instead of destroying the session, so you can resume it on the next call.

## `id` — address a specific shell

The optional `id` parameter targets (or lazily creates) a distinct private shell.

- **Omit `id`** → reuse the session's default shell (env/state persist together).
- **Pass an `id`** → get an independent, nameable shell. Use a distinct `id` per concern (e.g. one for git, one for a long-running server) and keep using that same `id` to keep its state. Subsequent `bash` calls with the same `id` resume that exact shell's state.

Private shells are **never shown in the user's GUI** — this tool is invisible like a background terminal. (To give the user a visible interactive terminal, use the `shell` tool with `share: true`.)

## Lifecycle

- A bash shell is **auto-closed after inactivity** (default idle timeout: ~5 minutes). Re-using it resets the timer.
- No shell/caret management is needed — just keep calling `bash`; the session is created and torn down for you.

## Parameters

- `command` *(required)* — the shell command to run.
- `cwd` — working directory; defaults to the workspace.
- `id` — optional persistent-shell id (see above).
- `timeout_ms` — how long to wait; defaults to 30s (configurable 100ms–300s). On timeout the partial output is returned and the session is left intact.

## Safety

- Returns `exitCode` and the command's output.
- Commands matching the destructive-safety policy (e.g. `rm -rf /`, `mkfs`, `dd` over a device) are **blocked** and raise a sandbox error. Confirm destructive actions with the user first, and preface commands the user should review with a short `description`.
