/**
 * Run the (memory-heavy) workspace-graph reindex in a SHORT-LIVED CHILD PROCESS.
 *
 * The parse (ts-morph = full TypeScript compiler + every file's text) builds a
 * multi-GB working-set. `Bun.gc(true)` drops the JS heap but Bun/mimalloc does
 * NOT return those pages to the OS, so the RSS stays high and can freeze the
 * machine. Running the work in a child that EXITS hands all of its memory back
 * to the OS the moment it terminates — the server process stays lean.
 *
 * The child is the same executable re-invoked with `--vsh-reindex-worker <json>`:
 *  - dev (running under `bun`):  [bun, <entry>, FLAG, json]
 *  - compiled binary (prod):     [<binary>, FLAG, json]
 * `index.ts` branches on the flag at the very top and runs only the worker.
 *
 * Runs are serialized (one child at a time) so peak RAM stays bounded even when
 * many workspaces are queued.
 */
import { reindexWorkspace, type ReindexInput, type ReindexReport } from "./reindex";

const WORKER_FLAG = "--vsh-reindex-worker";
const REPORT_MARKER = "__REINDEX_REPORT__";

/** If this process was spawned as a reindex worker, return its JSON payload. */
export function reindexWorkerPayload(): string | null {
  const i = process.argv.indexOf(WORKER_FLAG);
  const value = i >= 0 ? process.argv[i + 1] : undefined;
  return value && value !== "" ? value : null;
}

/** Entry for the child process: parse+index, print the report, exit. */
export async function runReindexWorker(json: string): Promise<never> {
  try {
    const input = JSON.parse(json) as ReindexInput;
    const report = await reindexWorkspace(input);
    process.stdout.write(REPORT_MARKER + JSON.stringify(report) + "\n");
    process.exit(0);
  } catch (err) {
    console.error("[reindex-worker] failed:", err instanceof Error ? err.stack : err);
    process.exit(1);
  }
}

function selfSpawnCommand(json: string): string[] {
  const execPath = process.execPath;
  const isBunRuntime = /(^|[\\/])bun(\.exe)?$/i.test(execPath);
  if (isBunRuntime) {
    // Dev: re-invoke bun with the entry script so index.ts's worker branch runs.
    const entry = (typeof Bun !== "undefined" && Bun.main) || process.argv[1];
    return [execPath, entry, WORKER_FLAG, json];
  }
  // Compiled binary: re-invoke itself.
  return [execPath, WORKER_FLAG, json];
}

// Serialize children so only one heavy parse is resident at a time.
let chain: Promise<unknown> = Promise.resolve();

export function reindexWorkspaceIsolated(
  input: ReindexInput,
  timeoutMs = 10 * 60 * 1000
): Promise<ReindexReport> {
  const run = async (): Promise<ReindexReport> => {
    const json = JSON.stringify(input);
    const proc = Bun.spawn(selfSpawnCommand(json), {
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    try {
      const [out, errText, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      if (code !== 0) {
        throw new Error(
          `reindex worker exited ${code}: ${errText.slice(-800) || "(no stderr)"}`
        );
      }
      const at = out.indexOf(REPORT_MARKER);
      if (at < 0) throw new Error("reindex worker produced no report");
      const line = out.slice(at + REPORT_MARKER.length).split("\n")[0].trim();
      return JSON.parse(line) as ReindexReport;
    } finally {
      clearTimeout(timer);
    }
  };
  const next = chain.then(run, run);
  chain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}
