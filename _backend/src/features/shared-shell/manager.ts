/** Shared-shell manager: per-session shell lifecycle over the node-pty host,
 *  with WS broadcast to the GUI and a rolling transcript buffer. */
import { statSync } from "node:fs";
import { broadcastToAll } from "../../ws/configPush";
import { ptyHost } from "./pty-client";
import type { Shell, ShellSnapshot } from "./types";
import { validateSnapshot, fetchHostSnapshot, formatShellOutput } from "./snapshot";
import type { ShellOutputOptions } from "./snapshot";
import { runShellCommandOn, runShellCommandResultOn } from "./command";
import type { ShellCommandResult, ShellCommandResultWithExit } from "./command";
import { buildPtySpawnOptions } from "./pty-env";
export type { ShellCommandResult, ShellCommandResultWithExit, ShellOutputOptions };

const OUTPUT_MAX_BYTES = 2 * 1024 * 1024; // rolling buffer cap
const MAX_SHELLS_PER_SESSION = 20;

interface ManagedShell {
  shell: Shell;
  buffer: string;
  cols: number;
  rows: number;
  /** Last activity (ms) — feeds the idle auto-close sweeper. */
  lastActivity: number;
  /** Last rendered xterm snapshot, persisted for GUI restore. */
  snapshot?: ShellSnapshot;
}

const shellsById = new Map<string, ManagedShell>();
const shellsBySession = new Map<string, Map<string, ManagedShell>>();
let hostReady: Promise<void> | null = null;

function ensureHost(): Promise<void> {
  if (!hostReady) {
    hostReady = ptyHost.connect().catch((err) => {
      hostReady = null;
      throw err;
    });
  }
  return hostReady;
}

function makeShellId(): string {
  return `shell-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function emitCreated(shell: Shell): void {
  if (!shell.share) return;
  broadcastToAll({ type: "shell:created", payload: { shell } });
}

function onHostData(msg: { id: string; data?: string }): void {
  const m = shellsById.get(msg.id);
  if (!m || msg.data === undefined) return;
  m.lastActivity = Date.now();
  const prevLen = m.buffer.length;
  m.buffer += msg.data;
  if (Buffer.byteLength(m.buffer, "utf8") > OUTPUT_MAX_BYTES) {
    m.buffer = m.buffer.slice(-OUTPUT_MAX_BYTES);
  }
  if (!m.shell.share) return;

  broadcastToAll({
    type: "shell:output",
    payload: { id: msg.id, sessionId: m.shell.sessionId, data: msg.data },
  });
}

function onHostExit(msg: { id: string; exitCode?: number; signal?: number | null }): void {
  const m = shellsById.get(msg.id);
  if (!m) return;
  m.shell.status = "stopped";
  shellsById.delete(msg.id);
  shellsBySession.get(m.shell.sessionId)?.delete(msg.id);
  if (!m.shell.share) return;
  broadcastToAll({
    type: "shell:closed",
    payload: { id: msg.id, sessionId: m.shell.sessionId },
  });
}

function onHostCreated(msg: { id: string; pid?: number }): void {
  const m = shellsById.get(msg.id);
  if (m) m.shell.status = "running";
}

function onHostError(msg: { id: string; message?: string }): void {
  const m = shellsById.get(msg.id);
  if (m) m.shell.status = "error";
  if (!m?.shell.share) return;
  broadcastToAll({
    type: "shell:updated",
    payload: { id: msg.id, sessionId: m?.shell.sessionId, status: "error", message: msg.message },
  });
}

// Wire host events once (module-level is safe; pty-host is a singleton).
ptyHost.on("data", onHostData);
ptyHost.on("exit", onHostExit);
ptyHost.on("created", onHostCreated);
ptyHost.on("error", onHostError);

export async function createShell(opts: {
  sessionId: string;
  name?: string;
  cwd?: string;
  id?: string;
  share?: boolean;
}): Promise<Shell> {
  await ensureHost();

  const sessionId = opts.sessionId?.trim();
  if (!sessionId) throw new Error("sessionId is required to create a shell");

  // Resolve + validate cwd up-front so an invalid spawn fails loudly.
  const cwd = opts.cwd?.trim() || process.cwd();
  try {
    const st = statSync(cwd);
    if (!st.isDirectory()) throw new Error("not a directory");
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`cannot create shell in cwd "${cwd}": ${reason}`);
  }

  const sessionMap = shellsBySession.get(sessionId) ?? new Map();
  if (sessionMap.size >= MAX_SHELLS_PER_SESSION) {
    throw new Error(`Too many shells for this session (max ${MAX_SHELLS_PER_SESSION})`);
  }

  const id = opts.id ?? makeShellId();
  const share = opts.share ?? false;
  const shell: Shell = {
    id,
    name: opts.name ?? `Shell ${sessionMap.size + 1}`,
    sessionId,
    status: "starting",
    cwd,
    createdAt: Date.now(),
    share,
  };

  shellsById.set(id, { shell, buffer: "", cols: 80, rows: 24, lastActivity: Date.now() });
  sessionMap.set(id, shellsById.get(id)!);
  shellsBySession.set(sessionId, sessionMap);

  // Neutralize auto-pagers/interactive prompts so a rolling command can never
  // hijack the persistent shell (see pty-env.ts).
  ptyHost.create(id, buildPtySpawnOptions(cwd));

  emitCreated(shell);
  return shell;
}

export function writeToShell(id: string, data: string): void {
  const m = shellsById.get(id);
  if (!m) throw new Error(`Shell ${id} not running`);
  m.lastActivity = Date.now();
  ptyHost.write(id, data);
}

export function resizeShell(id: string, cols: number, rows: number): void {
  const m = shellsById.get(id);
  if (!m) throw new Error(`Shell ${id} not running`);
  if (!Number.isInteger(cols) || cols < 1 || !Number.isInteger(rows) || rows < 1) {
    throw new Error("cols and rows must be positive integers");
  }
  m.cols = cols;
  m.rows = rows;
  m.lastActivity = Date.now();
  ptyHost.resize(id, cols, rows);
}

export function closeShell(id: string): void {
  ptyHost.kill(id);
  const m = shellsById.get(id);
  if (m) {
    const { share } = m.shell;
    shellsBySession.get(m.shell.sessionId)?.delete(id);
    shellsById.delete(id);
    if (!share) return;
    broadcastToAll({
      type: "shell:closed",
      payload: { id, sessionId: m.shell.sessionId },
    });
  }
}

export function listShells(sessionId: string): Shell[] {
  const sessionMap = shellsBySession.get(sessionId);
  if (!sessionMap) return [];
  return [...sessionMap.values()].map((m) => ({ ...m.shell }));
}

export async function runShellCommand(
  id: string,
  command: string,
  { timeoutMs = 30000 }: { timeoutMs?: number } = {}
): Promise<ShellCommandResult> {
  return runShellCommandOn(
    { get: (sid) => shellsById.get(sid), write: writeToShell },
    id,
    command,
    timeoutMs
  );
}

/** Run to completion and return output + exit code (private/bash path). */
export async function runShellCommandResult(
  id: string,
  command: string,
  { timeoutMs = 30000 }: { timeoutMs?: number } = {}
): Promise<ShellCommandResultWithExit> {
  return runShellCommandResultOn(
    { get: (sid) => shellsById.get(sid), write: writeToShell },
    id,
    command,
    timeoutMs
  );
}

export async function getShellOutput(id: string, opts?: ShellOutputOptions): Promise<string> {
  const m = shellsById.get(id);
  if (!m) return "";
  return formatShellOutput(id, m.buffer, opts, false);
}

export async function getShellOutputRaw(id: string, opts?: ShellOutputOptions): Promise<string> {
  const m = shellsById.get(id);
  if (!m) return "";
  return formatShellOutput(id, m.buffer, opts, true);
}

/** Store the last rendered xterm snapshot for exact GUI restore on refresh. */
export function setShellSnapshot(id: string, snap: ShellSnapshot): void {
  const m = shellsById.get(id);
  if (!m) throw new Error(`Shell ${id} not running`);
  m.snapshot = validateSnapshot(snap);
}

/** Headless xterm snapshot from the PTY host. Frontend persist is fallback only. */
export async function getShellSnapshot(id: string): Promise<ShellSnapshot | null> {
  const m = shellsById.get(id);
  if (!m) return null;
  return (await fetchHostSnapshot(id)) ?? m.snapshot ?? null;
}

/** Look up a shell by id, only if it belongs to `sessionId` (per-session scoping). */
export function getShellForSession(sessionId: string, id: string): Shell | undefined {
  const m = shellsById.get(id);
  if (!m || m.shell.sessionId !== sessionId) return undefined;
  return { ...m.shell };
}

export function closeAllShellsForSession(sessionId: string): void {
  const sessionMap = shellsBySession.get(sessionId);
  if (!sessionMap) return;
  for (const id of [...sessionMap.keys()]) {
    ptyHost.kill(id);
    const shared = shellsById.get(id)?.shell.share ?? false;
    shellsById.delete(id);
    if (!shared) continue;
    broadcastToAll({
      type: "shell:closed",
      payload: { id, sessionId },
    });
  }
  shellsBySession.delete(sessionId);
}

export function closeAllShells(): void {
  const ids = [...shellsById.keys()];
  for (const id of ids) {
    ptyHost.kill(id);
    const m = shellsById.get(id);
    if (m?.shell.share) {
      broadcastToAll({
        type: "shell:closed",
        payload: { id, sessionId: m.shell.sessionId },
      });
    }
  }
  shellsById.clear();
  shellsBySession.clear();
  ptyHost.close();
}

/** Idle tracking snapshot for the auto-close sweeper (manager-agnostic callers). */
export function getShellsIdleInfo(): Array<{
  id: string;
  sessionId: string;
  share: boolean;
  lastActivity: number;
}> {
  const out: Array<{ id: string; sessionId: string; share: boolean; lastActivity: number }> = [];
  for (const [id, m] of shellsById) {
    out.push({ id, sessionId: m.shell.sessionId, share: m.shell.share, lastActivity: m.lastActivity });
  }
  return out;
}
