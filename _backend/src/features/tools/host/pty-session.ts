/* Unified shell session (bash-tool path).
 *
 * The `bash` tool's "persistent per-session bash" now runs on the SAME PTY
 * layer as the shared-shell feature: a private (share:false) node-pty shell is
 * lazily created per session (addressed by an id, default = sessionId) and kept
 * alive across calls. Env and interactive state (e.g. an ssh connection) persist
 * between calls, the shell is a real TTY, and a hung command times out without
 * destroying the session — the caller can resume it via the same shell id.
 *
 * Public API is unchanged from the old pipe-based implementation so the `bash`
 * tool, folder-store ctx, and session-abort wiring keep working.
 */
import { truncateText, DEFAULT_BASH_MAX_BYTES } from "../format";
import { createShell, getShellForSession, getShellsIdleInfo, runShellCommandResult, closeShell } from "../../shared-shell/manager";
import type { Shell } from "../../shared-shell/types";

export interface BashRunOpts {
  sessionId: string;
  /** Explicit private-shell id (default: sessionId). Lets callers fork/name
   *  multiple bash shells and resume a specific one across calls. */
  id?: string;
  cwd: string;
  command: string;
  timeoutMs: number;
  abortSignal?: AbortSignal;
}

/** Get (or lazily create) the persistent PRIVATE PTY shell for `id`, scoped to
 *  the session. Invisible to the GUI and reusable across bash calls. */
async function getOrCreatePrivateShell(opts: { sessionId: string; id: string; cwd?: string }): Promise<Shell> {
  const existing = getShellForSession(opts.sessionId, opts.id);
  if (existing) {
    if (existing.share) throw new Error(`Shell ${opts.id} is shared — manage it with the shared-shell tool`);
    return existing;
  }
  return createShell({ sessionId: opts.sessionId, id: opts.id, cwd: opts.cwd, share: false });
}

function closeAllPrivateShells(): void {
  for (const info of getShellsIdleInfo()) {
    if (info.share) continue;
    try {
      closeShell(info.id);
    } catch {
      /* best-effort close */
    }
  }
}

export async function runInPersistentBash(opts: BashRunOpts): Promise<{ output: string; exitCode: number | null }> {
  const id = opts.id?.trim() || opts.sessionId;
  try {
    const shell = await getOrCreatePrivateShell({ sessionId: opts.sessionId, id, cwd: opts.cwd });
    const res = await runShellCommandResult(shell.id, opts.command, { timeoutMs: opts.timeoutMs });
    return { output: truncateText(res.output, DEFAULT_BASH_MAX_BYTES).text, exitCode: res.exitCode };
  } catch (err) {
    return { output: err instanceof Error ? err.message : String(err), exitCode: null };
  }
}

export function killBashSession(sessionId: string): void {
  try {
    closeShell(sessionId);
  } catch {
    /* best-effort close */
  }
}

export function killAllBashSessions(): void {
  closeAllPrivateShells();
}
