export interface ManagedLookup {
  get: (id: string) => { buffer: string; cols: number; rows: number } | undefined;
  write: (id: string, data: string) => void;
}

export interface ShellCommandResult {
  output: string;
  timedOut: boolean;
}

/** Command result that also carries the captured exit code (private/bash path). */
export interface ShellCommandResultWithExit extends ShellCommandResult {
  exitCode: number | null;
}

export function stripAnsi(s: string): string {
  return s
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\r/g, "");
}

function bufferEndsOnPrompt(buffer: string): boolean {
  const last = stripAnsi(buffer).split("\n").pop() ?? "";
  return /[$#]\s*$/.test(last);
}

function extractCommandOutput(buffer: string, startIndex: number): string {
  const raw = stripAnsi(buffer.slice(startIndex));
  const nl = raw.indexOf("\n");
  const afterEcho = nl === -1 ? "" : raw.slice(nl + 1);
  const lines = afterEcho.split("\n");
  if (lines.length > 0 && /[$#]\s*$/.test(lines[lines.length - 1] ?? "")) {
    lines.pop();
  }
  return lines.join("\n").trim();
}

/** Write only `command\n`. Wait until buffer grows, ends on a prompt, and is still.
 *  Used for interactive (shared) shells where the prompt is visible. */
export async function runShellCommandOn(
  lookup: ManagedLookup,
  id: string,
  command: string,
  timeoutMs: number
): Promise<ShellCommandResult> {
  const m = lookup.get(id);
  if (!m) throw new Error(`Shell ${id} not running`);

  if (m.cols === 80 && m.rows === 24) {
    const until = Date.now() + 400;
    while (Date.now() < until) {
      const cur = lookup.get(id);
      if (!cur || cur.cols !== 80 || cur.rows !== 24) break;
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  const live = lookup.get(id);
  if (!live) throw new Error(`Shell ${id} not running`);
  const startIndex = live.buffer.length;
  lookup.write(id, `${command}\n`);

  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    let lastLen = startIndex;
    let stillAt = 0;
    const poll = setInterval(() => {
      const buffer = lookup.get(id)?.buffer ?? "";
      if (buffer.length !== lastLen) {
        lastLen = buffer.length;
        stillAt = Date.now();
      }
      const settled = Date.now() - stillAt >= 150;
      if (buffer.length > startIndex && settled && bufferEndsOnPrompt(buffer)) {
        clearInterval(poll);
        resolve({ output: extractCommandOutput(buffer, startIndex), timedOut: false });
        return;
      }
      if (Date.now() > deadline) {
        clearInterval(poll);
        resolve({ output: extractCommandOutput(buffer, startIndex), timedOut: true });
      }
    }, 50);
  });
}

/** Parse `__VSH_EXIT:<marker>:<code>` from a command transcript, stripping the
 *  echoed command line and the exit-sentinel line from the returned output. */
function extractExitResult(raw: string, marker: string): { output: string; exitCode: number | null } {
  const lines = stripAnsi(raw).split("\n");
  let exitCode: number | null = null;
  let exitLineIdx = -1;
  const re = new RegExp(`__VSH_EXIT:${marker}:(-?\\d+)\\s*$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (m) {
      exitCode = parseInt(m[1], 10);
      exitLineIdx = i;
      break;
    }
  }
  // Drop the echoed command line (index 0) and the exit-sentinel line.
  const out = lines.slice(1, exitLineIdx === -1 ? lines.length : exitLineIdx);
  return { output: out.join("\n").trim(), exitCode };
}

/** Write `command` then an exit-code sentinel, resolving when the sentinel
 *  appears in the PTY buffer (or on timeout with partial output). Does not rely
 *  on a visible prompt, so it works on non-interactive/private shells, and a
 *  hung interactive command (e.g. ssh) times out without killing the session. */
export async function runShellCommandResultOn(
  lookup: ManagedLookup,
  id: string,
  command: string,
  timeoutMs: number
): Promise<ShellCommandResultWithExit> {
  const m = lookup.get(id);
  if (!m) throw new Error(`Shell ${id} not running`);

  if (m.cols === 80 && m.rows === 24) {
    const until = Date.now() + 400;
    while (Date.now() < until) {
      const cur = lookup.get(id);
      if (!cur || cur.cols !== 80 || cur.rows !== 24) break;
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  const live = lookup.get(id);
  if (!live) throw new Error(`Shell ${id} not running`);
  const startIndex = live.buffer.length;
  const marker = `__VSH_EXIT_${Date.now()}_${Math.random().toString(36).slice(2, 8)}__`;
  lookup.write(id, `${command}\n`);
  lookup.write(id, `echo "__VSH_EXIT:${marker}:$?"\n`);

  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const poll = setInterval(() => {
      const buffer = lookup.get(id)?.buffer ?? "";
      const tail = buffer.slice(startIndex);
      const exit = extractExitResult(tail, marker);
      if (exit.exitCode !== null) {
        clearInterval(poll);
        resolve({ output: exit.output, exitCode: exit.exitCode, timedOut: false });
        return;
      }
      if (Date.now() > deadline) {
        clearInterval(poll);
        // Surface partial interactive output (e.g. ssh) on timeout.
        resolve({ output: extractExitResult(tail, marker).output, exitCode: null, timedOut: true });
      }
    }, 50);
  });
}

export type { ShellCommandResult as Result, ShellCommandResultWithExit as ResultWithExit };
