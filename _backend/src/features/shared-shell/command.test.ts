import { describe, expect, test } from "bun:test";
import { runShellCommandResultOn } from "./command";
import type { ManagedLookup } from "./command";

/**
 * Regression tests for the automated (bash/private) command runner.
 *
 * A PTY is a real TTY, so `git diff`/`less`/`ssh` open a foreground process that
 * consumes stdin. The old runner wrote the exit sentinel immediately, so that
 * line was typed into the pager (never executed), the sentinel never appeared,
 * and every later command was swallowed — the shell "wedged". These tests pin
 * the fix: the sentinel is only written once the shell is back at a prompt, and a
 * stuck foreground process is interrupted on timeout instead of left trapping.
 */

const SHELL_ID = "s";

class FakeShell {
  buffer = "";
  written: string[] = [];
  interrupted = false;
  sentinelSeen: string | null = null;

  constructor(private responder: (data: string, shell: FakeShell) => void) {}

  append(s: string): void {
    this.buffer += s;
  }

  write(data: string): void {
    this.written.push(data);
    if (data === "\x03") this.interrupted = true;
    if (data.startsWith('echo "__VSH_EXIT:')) this.sentinelSeen = data;
    this.responder(data, this);
  }
}

function makeLookup(responder: (data: string, shell: FakeShell) => void) {
  const shell = new FakeShell(responder);
  const lookup: ManagedLookup = {
    get: (sid) =>
      sid === SHELL_ID ? { buffer: shell.buffer, cols: 120, rows: 40 } : undefined,
    write: (sid, data) => {
      if (sid === SHELL_ID) shell.write(data);
    },
  };
  return { shell, lookup };
}

/** Extract the marker from a written `echo "__VSH_EXIT:<marker>:$?"` line. */
function markerOf(data: string): string {
  const m = data.match(/__VSH_EXIT:([^:]+):\$\?/);
  if (!m) throw new Error(`no marker in ${JSON.stringify(data)}`);
  return m[1];
}

describe("runShellCommandResultOn", () => {
  test("captures clean output + exit code for a normal command", async () => {
    const { lookup } = makeLookup((data, sh) => {
      if (data === "echo hello\n") {
        setTimeout(() => sh.append("echo hello\nhello\n$ "), 30);
      } else if (data.startsWith('echo "__VSH_EXIT:')) {
        const marker = markerOf(data);
        setTimeout(
          () => sh.append(`echo "__VSH_EXIT:${marker}:$?"\n__VSH_EXIT:${marker}:0\n$ `),
          30,
        );
      }
    });

    const res = await runShellCommandResultOn(lookup, SHELL_ID, "echo hello", 800);
    expect(res.timedOut).toBe(false);
    expect(res.exitCode).toBe(0);
    expect(res.output).toBe("hello");
  });

  test("pager trap: interrupts, never writes sentinel, returns partial output", async () => {
    const { shell, lookup } = makeLookup((data, sh) => {
      if (data === "git --no-pager diff\n") {
        // A pager took the foreground: output stops, no shell prompt returns.
        setTimeout(() => sh.append("git --no-pager diff\nsome diff line\n(END)"), 30);
      } else if (data === "\x03") {
        setTimeout(() => sh.append("\n^C\n$ "), 10);
      }
    });

    const res = await runShellCommandResultOn(lookup, SHELL_ID, "git --no-pager diff", 500);
    expect(res.timedOut).toBe(true);
    expect(res.exitCode).toBeNull();
    expect(shell.interrupted).toBe(true);
    expect(shell.sentinelSeen).toBeNull();
    expect(res.output).toContain("some diff line");
    expect(res.output).not.toContain("__VSH_EXIT");
  });

  test("actively-producing command at deadline is not interrupted", async () => {
    let iv: ReturnType<typeof setInterval> | null = null;
    const { shell, lookup } = makeLookup((data, sh) => {
      if (data === "stream\n") {
        sh.append("stream\n");
        iv = setInterval(() => sh.append("."), 30);
      }
    });

    const res = await runShellCommandResultOn(lookup, SHELL_ID, "stream", 400);
    if (iv) clearInterval(iv);
    expect(res.timedOut).toBe(true);
    expect(shell.interrupted).toBe(false);
    expect(shell.sentinelSeen).toBeNull();
  });
});
