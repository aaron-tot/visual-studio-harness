import { userInfo } from "node:os";

const PATH_KEY = "PATH";

/**
 * Merge one or more PATH-style strings into a single PATH value.
 * Empties are skipped, duplicate entries are dropped, and the first occurrence
 * wins (input order is preserved).
 */
export function mergePathValues(
  values: Array<string | undefined | null>
): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!value) continue;
    for (const dir of value.split(":")) {
      if (!dir || seen.has(dir)) continue;
      seen.add(dir);
      out.push(dir);
    }
  }
  return out.join(":");
}

function resolveLoginShell(): string | null {
  if (process.env.SHELL) return process.env.SHELL;
  try {
    return userInfo().shell || null;
  } catch {
    return null;
  }
}

let cachedLoginPath: string | null | undefined;

/**
 * Resolve the user's login-shell PATH by running `<shell> -lc 'printf %s "$PATH"'`.
 * Profile/rc files run by a login shell populate PATH with toolchains (nvm, asdf,
 * …) that a GUI-launched harness would otherwise be missing. Cached per process.
 *
 * Returns null (and logs) when the shell or its PATH cannot be resolved; callers
 * then keep using the process PATH, i.e. today's behaviour.
 */
export function defaultLoginPath(): string | null {
  if (cachedLoginPath !== undefined) return cachedLoginPath;

  const shell = resolveLoginShell();
  if (!shell) {
    console.warn(
      "[mcp] Could not determine login shell ($SHELL / userInfo); spawned servers use the process PATH only."
    );
    cachedLoginPath = null;
    return null;
  }

  try {
    const proc = Bun.spawnSync([shell, "-lc", 'printf %s "$PATH"'], {
      env: process.env,
      stdout: "pipe",
      stderr: "ignore",
    });
    const out = proc.stdout ? proc.stdout.toString().trim() : "";
    if (proc.exitCode !== 0 || !out) {
      console.warn(
        `[mcp] Login-shell PATH resolution failed (${shell} exit ${proc.exitCode}); spawned servers use the process PATH only.`
      );
      cachedLoginPath = null;
      return null;
    }
    cachedLoginPath = out;
    return out;
  } catch (err) {
    console.warn(
      "[mcp] Login-shell PATH resolution error; spawned servers use the process PATH only:",
      err
    );
    cachedLoginPath = null;
    return null;
  }
}

export interface BuildSpawnEnvOptions {
  baseEnv: Record<string, string | undefined>;
  overrides?: Record<string, string>;
  resolveLoginPath?: () => string | null;
}

/**
 * Build the environment for a spawned MCP stdio server.
 *
 * PATH = merge(loginShellPath, baseEnv.PATH) so CLI tools resolve even when the
 * harness was launched with a minimal PATH. Any explicit `overrides` (a server's
 * `env`, including `env.PATH`) are applied last and therefore take precedence,
 * keeping existing per-server configuration authoritative.
 */
export function buildSpawnEnv(opts: BuildSpawnEnvOptions): Record<string, string> {
  const { baseEnv, overrides = {} } = opts;
  const loginPath = (opts.resolveLoginPath ?? defaultLoginPath)();

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value === "string") env[key] = value;
  }
  env[PATH_KEY] = mergePathValues([loginPath ?? undefined, baseEnv.PATH]);
  for (const [key, value] of Object.entries(overrides)) env[key] = value;

  return env;
}
