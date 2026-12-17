/**
 * Environment defaults + spawn options for every PTY shell.
 *
 * A PTY is a real TTY, so tools like `git` (log/diff/show), `man`, `gh` and
 * `systemctl` auto-launch an interactive pager (`less`). That pager takes over
 * the foreground, so the command never returns; because the shell is
 * persistent, every later command is then typed into the pager instead of the
 * shell and the session wedges until it times out. Pointing the pagers at `cat`
 * keeps their output inline so commands terminate normally.
 *
 * This does not disable deliberate interactivity: tools that don't page (e.g.
 * `ssh`) are unaffected, and a user can still opt into paging explicitly
 * (`git --paginate ...`, `less file`).
 */
export const NON_INTERACTIVE_PTY_ENV: Readonly<Record<string, string>> = Object.freeze({
  PAGER: "cat",
  GIT_PAGER: "cat",
  GH_PAGER: "cat",
  SYSTEMD_PAGER: "cat",
  MANPAGER: "cat",
  // Fail loudly instead of blocking on a username/password prompt when git has
  // no cached credentials for a remote.
  GIT_TERMINAL_PROMPT: "0",
});

/** Options passed to the PTY host `create` message. A type alias (not an
 *  interface) so it is assignable to the host's `Record<string, unknown>`. */
export type PtySpawnOptions = {
  shell: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env: Readonly<Record<string, string>>;
};

/**
 * Build the spawn options for a new interactive shell. Kept pure so the
 * non-interactive env wiring is unit-testable without spawning a real PTY.
 */
export function buildPtySpawnOptions(cwd: string): PtySpawnOptions {
  return {
    shell: "/bin/bash",
    args: ["-l"],
    cwd,
    cols: 80,
    rows: 24,
    env: NON_INTERACTIVE_PTY_ENV,
  };
}
