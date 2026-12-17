/**
 * Periodic resource diagnostics for diagnosing PC lag / freeze.
 *
 * Writes one file per process run to `{DATA_DIR}/logs/diagnostics-<ts>.log`
 * for BOTH dev and prod (independent of the console→file mirror, which is
 * prod-only). Sampling is intentionally low-overhead and fully guarded: a
 * failure to sample must never affect the app.
 *
 * Env:
 *   VSH_DIAGNOSTICS=0        disable entirely
 *   VSH_DIAG_INTERVAL_MS=5000 sampling cadence (default 5000)
 *
 * Captured per sample: process RSS/heap/external/arrayBuffers, process CPU%,
 * system CPU%, event-loop max lag, load average, system free/total mem, data
 * dir free/total + use%, DB/WAL/archive sizes, open FD count. GPU (best-effort
 * via nvidia-smi) every ~30s. Emits a `[DIAG][WARN]` burst line (with top
 * processes) when RSS/loop-lag/disk-free cross thresholds.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";

const PROBE_MS = 500;
const MAX_LOG_BYTES = 20 * 1024 * 1024;
const GPU_EVERY = 6; // samples (~30s at 5s cadence)

const mb = (b: number) => Math.round(b / 1e6);

function isoStamp(): string {
  const n = new Date();
  const p = (x: number, l = 2) => String(x).padStart(l, "0");
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}_${p(n.getHours())}-${p(n.getMinutes())}-${p(n.getSeconds())}`;
}

function fileBytes(path: string): number {
  try {
    return existsSync(path) ? statSync(path).size : 0;
  } catch {
    return 0;
  }
}

function readFdCount(): number {
  try {
    return readdirSync("/proc/self/fd").length;
  } catch {
    return -1;
  }
}

function sampleSystemCpu(prev: os.CpuInfo[]): { pct: number; cur: os.CpuInfo[] } {
  const cur = os.cpus();
  let idle = 0;
  let total = 0;
  for (let i = 0; i < cur.length && i < prev.length; i++) {
    const a = cur[i].times;
    const b = prev[i].times;
    idle += a.idle - b.idle;
    total +=
      a.user - b.user + a.nice - b.nice + a.sys - b.sys + a.idle - b.idle + a.irq - b.irq;
  }
  const pct = total > 0 ? Math.round(((total - idle) / total) * 100) : 0;
  return { pct, cur };
}

async function readGpu(): Promise<string> {
  // Best-effort; log unavailability explicitly (no silent fallback). Async spawn
  // so a slow nvidia-smi never blocks the event loop (F5).
  try {
    const proc = Bun.spawn(
      [
        "nvidia-smi",
        "--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu",
        "--format=csv,noheader,nounits",
      ],
      { stdout: "pipe", stderr: "ignore" }
    );
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (code === 0) {
      const line = out.trim().split("\n")[0];
      if (line) return `nvidia[util%,memUsed,total,temp]=${line}`;
    }
  } catch {
    /* binary not present */
  }
  return "unavailable(nvidia-smi)";
}

async function topProcs(): Promise<string> {
  try {
    const proc = Bun.spawn(
      ["bash", "-lc", "ps -eo pid,comm,%cpu,%mem --sort=-%cpu | head -6"],
      { stdout: "pipe", stderr: "ignore" }
    );
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (code === 0) return out.trim().replace(/\n/g, " | ");
  } catch {
    /* ignore */
  }
  return "n/a";
}

export interface ResourceLogger {
  file: string;
  stop: () => void;
}

export function startResourceLogger(dataDir: string, mode: string): ResourceLogger {
  const logDir = join(dataDir, "logs");
  const file = join(logDir, `diagnostics-${isoStamp()}.log`);

  if (process.env.VSH_DIAGNOSTICS === "0") {
    return { file, stop: () => {} };
  }

  try {
    mkdirSync(logDir, { recursive: true });
  } catch {
    /* best-effort; appendFileSync below will no-op on failure */
  }
  const intervalMs = Math.max(1000, Number(process.env.VSH_DIAG_INTERVAL_MS) || 5000);
  const liveDb = join(dataDir, "visual-studio-harness.db");
  const archiveDb = join(dataDir, "visual-studio-harness.archive.db");

  let stopped = false;
  let bytes = 0;
  let capped = false;
  let sample = 0;

  const write = (line: string) => {
    if (bytes >= MAX_LOG_BYTES) {
      if (!capped) {
        capped = true;
        try {
          appendFileSync(file, `[DIAG] log capped at ${mb(MAX_LOG_BYTES)} MB — further samples suppressed\n`);
        } catch {
          /* ignore */
        }
      }
      return;
    }
    try {
      appendFileSync(file, line + "\n");
      bytes += Buffer.byteLength(line) + 1;
    } catch {
      /* ignore */
    }
  };

  // One-time environment snapshot.
  write(
    `[DIAG] start t=${new Date().toISOString()} mode=${mode} dataDir=${dataDir} ` +
      `pid=${process.pid} platform=${process.platform} arch=${process.arch} ` +
      `bun=${typeof Bun !== "undefined" ? Bun.version : "?"} ` +
      `cores=${os.cpus().length} totalMem=${mb(os.totalmem())}MB intervalMs=${intervalMs}`
  );

  // Event-loop lag probe (detects JS-thread blocking / freeze).
  let lastProbe = Date.now();
  let maxLag = 0;
  const probe = () => {
    if (stopped) return;
    const now = Date.now();
    const lag = now - lastProbe - PROBE_MS;
    if (lag > maxLag) maxLag = lag;
    lastProbe = now;
    setTimeout(probe, PROBE_MS);
  };
  setTimeout(probe, PROBE_MS);

  let prevCpu = process.cpuUsage();
  let prevSys = os.cpus();
  const startUptime = process.uptime();

  let sampling = false;
  const tick = async () => {
    if (stopped || sampling) return; // don't overlap while awaiting async probes
    sampling = true;
    try {
      sample++;
      const mem = process.memoryUsage();
      const curCpu = process.cpuUsage(prevCpu);
      prevCpu = process.cpuUsage();
      const procCpu = Math.round(((curCpu.user + curCpu.system) / 1000 / intervalMs) * 100);
      const sys = sampleSystemCpu(prevSys);
      prevSys = sys.cur;

      let disk = "n/a";
      let diskAvailMB = Number.POSITIVE_INFINITY;
      try {
        const fs = statfsSync(dataDir);
        const avail = Number(fs.bavail) * Number(fs.bsize);
        const total = Number(fs.blocks) * Number(fs.bsize);
        diskAvailMB = mb(avail);
        const usedPct = total > 0 ? Math.round(((total - avail) / total) * 100) : 0;
        disk = `${diskAvailMB}/${mb(total)}MB(${usedPct}%)`;
      } catch {
        /* ignore */
      }

      const dbMB = mb(fileBytes(liveDb));
      const walMB = mb(fileBytes(liveDb + "-wal"));
      const archMB = mb(fileBytes(archiveDb));
      const load = os.loadavg().map((n) => n.toFixed(2)).join(",");
      const freeMB = mb(os.freemem());
      const totalMemMB = mb(os.totalmem());
      const rssMB = mb(mem.rss);

      const gpu = sample % GPU_EVERY === 0 ? await readGpu() : "-";

      const warn =
        rssMB > 2048 || maxLag > 1000 || diskAvailMB < 1024 || sys.pct > 95;
      const line =
        `${warn ? "[DIAG][WARN] " : "[DIAG] "}t=${new Date().toISOString()} ` +
        `up=${Math.round(process.uptime() - startUptime)}s rss=${rssMB}MB ` +
        `heap=${mb(mem.heapUsed)}/${mb(mem.heapTotal)}MB ext=${mb(mem.external)}MB ab=${mb(mem.arrayBuffers)}MB ` +
        `cpu=${procCpu}% sysCpu=${sys.pct}% loop=${maxLag}ms load=${load} ` +
        `mem=${freeMB}/${totalMemMB}MB disk=${disk} fd=${readFdCount()} ` +
        `db=${dbMB}MB wal=${walMB}MB arch=${archMB}MB gpu=${gpu}`;
      write(line);
      if (warn) write(`[DIAG][WARN-PROCS] top: ${await topProcs()}`);
      maxLag = 0;
    } catch (err) {
      write(`[DIAG] sample error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      sampling = false;
    }
  };

  const timer = setInterval(tick, intervalMs);
  // Never keep the process alive solely for diagnostics.
  (timer as unknown as { unref?: () => void }).unref?.();
  tick();

  return {
    file,
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
