import { describe, expect, test } from "bun:test";
import { NON_INTERACTIVE_PTY_ENV, buildPtySpawnOptions } from "./pty-env";

/**
 * Regression tests for the PTY non-interactive environment.
 *
 * Without these defaults a real-TTY shell auto-launches `less` for commands
 * like `git diff`, the pager hijacks the persistent shell, and every later
 * command is typed into the pager until the session wedges.
 */
describe("PTY non-interactive env", () => {
  test("points every common pager at cat so commands never block", () => {
    for (const key of ["PAGER", "GIT_PAGER", "GH_PAGER", "SYSTEMD_PAGER", "MANPAGER"]) {
      expect(NON_INTERACTIVE_PTY_ENV[key]).toBe("cat");
    }
  });

  test("disables interactive git credential prompts", () => {
    expect(NON_INTERACTIVE_PTY_ENV.GIT_TERMINAL_PROMPT).toBe("0");
  });

  test("spawn options wire the non-interactive env onto the shell", () => {
    const opts = buildPtySpawnOptions("/tmp/workspace");
    expect(opts.cwd).toBe("/tmp/workspace");
    expect(opts.shell).toBe("/bin/bash");
    expect(opts.args).toEqual(["-l"]);
    expect(opts.env).toBe(NON_INTERACTIVE_PTY_ENV);
    expect(opts.env.GIT_PAGER).toBe("cat");
  });

  test("env map is immutable", () => {
    expect(Object.isFrozen(NON_INTERACTIVE_PTY_ENV)).toBe(true);
  });
});
