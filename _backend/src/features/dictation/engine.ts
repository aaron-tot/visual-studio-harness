import { spawn, spawnSync, type Subprocess } from "bun";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type {
  DictationConfig,
  DictationDevice,
  DictationModel,
  DictationProbe,
  DictationSession,
  DictationStatus,
} from "../../../../_shared/types";
import {
  DictationError,
  buildServeArgs,
  toEngineState,
  toSession,
  type VoxHealth,
  type VoxSession,
} from "./wire";

/**
 * Supervises the `vox serve` child process.
 *
 * The child owns the microphone and the model; this side owns the process and
 * the settings. Everything the child is told arrives as a flag, so the two can
 * never disagree about what is running.
 */

const TOKEN_HEADER = "X-Vox-Token";
const HEALTH_POLL_MS = 250;
const STARTUP_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 20_000;
const TAIL_LINES = 40;
const TOKEN_BYTES = 24;

/** A per-process shared secret; the child is told it on the command line. */
function newEngineToken(): string {
  return randomBytes(TOKEN_BYTES).toString("hex");
}

export class DictationEngine {
  private child: Subprocess | null = null;
  private readonly sharedSecret = newEngineToken();
  private stderrTail: string[] = [];
  private startedArgs = "";
  private starting: Promise<void> | null = null;
  private exitError = "";
  private timing: { startMs: number | null; finalMs: number | null } = { startMs: null, finalMs: null };

  constructor(private readonly readConfig: () => DictationConfig) {}

  // ------------------------------------------------------------------ status
  async status(): Promise<DictationStatus> {
    const cfg = this.readConfig();
    const base: DictationStatus = {
      enabled: cfg.enabled,
      state: this.exitError ? "failed" : "stopped",
      detail: this.exitError || "engine stopped",
      error: this.exitError,
      modelLoaded: false,
      pid: this.child?.pid ?? null,
      session: null,
      timing: { ...this.timing },
    };
    if (!this.child) return base;
    try {
      const health = await this.call<VoxHealth>("/health");
      return {
        ...base,
        state: toEngineState(health.state),
        detail: health.detail,
        error: health.error,
        modelLoaded: health.model_loaded,
        session: health.session ? toSession(health.session) : null,
      };
    } catch (error) {
      const detail = this.tail() || String(error);
      return { ...base, state: "failed", error: detail, detail };
    }
  }

  async probe(enginePathOverride?: string): Promise<DictationProbe> {
    const saved = this.readConfig();
    const cfg = enginePathOverride ? { ...saved, enginePath: enginePathOverride } : saved;
    this.assertExecutable(cfg.enginePath);
    const result = spawnSync({
      cmd: [cfg.enginePath, ...buildServeArgs(cfg, this.sharedSecret, ["--probe"])],
      timeout: PROBE_TIMEOUT_MS,
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = result.stdout.toString().trim();
    const line = stdout.split("\n").filter(Boolean).pop() ?? "";
    if (!line) {
      const stderr = result.stderr.toString().trim();
      throw new DictationError(
        `probe produced no report: ${stderr || `exit code ${result.exitCode}`}`,
        502,
        "probe_failed",
      );
    }
    const probe = JSON.parse(line) as DictationProbe;
    if (!probe.ok) throw new DictationError(probe.error ?? "probe failed", 502, "probe_failed");
    return probe;
  }

  // ---------------------------------------------------------------- lifecycle
  async ensureRunning(): Promise<void> {
    const cfg = this.readConfig();
    if (!cfg.enabled) throw new DictationError("dictation is disabled in settings", 409, "disabled");
    if (this.starting) return this.starting;
    const args = buildServeArgs(cfg, this.sharedSecret);
    if (this.child && args.join(" ") === this.startedArgs) return;
    if (this.child) this.stop();
    this.starting = this.spawnAndWait(cfg.enginePath, args);
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    this.startedArgs = "";
    child?.kill();
  }

  async close(): Promise<void> {
    this.stop();
  }

  /** Restart only when a setting that shapes the flags changed. */
  async reconcile(): Promise<void> {
    if (!this.child) return;
    const cfg = this.readConfig();
    if (buildServeArgs(cfg, this.sharedSecret).join(" ") !== this.startedArgs) this.stop();
  }

  // ------------------------------------------------------------------ engine
  async loadModel(): Promise<DictationStatus> {
    await this.ensureRunning();
    await this.call("/model/load", "POST");
    return this.status();
  }

  async unloadModel(): Promise<DictationStatus> {
    if (this.child) await this.call("/model/unload", "POST");
    return this.status();
  }

  async models(): Promise<DictationModel[]> {
    await this.ensureRunning();
    const body = await this.call<{ models: DictationModel[] }>("/models");
    return body.models;
  }

  async devices(): Promise<DictationDevice[]> {
    await this.ensureRunning();
    const body = await this.call<{ devices: DictationDevice[] }>("/devices");
    return body.devices;
  }

  // ----------------------------------------------------------------- sessions
  async startSession(): Promise<DictationSession> {
    const began = Date.now();
    await this.ensureRunning();
    const body = await this.call<VoxSession>("/session", "POST");
    this.timing.startMs = Date.now() - began;
    return toSession(body);
  }

  async getSession(id: string): Promise<DictationSession> {
    return this.noteTiming(toSession(await this.call<VoxSession>(`/session/${id}`)));
  }

  async stopSession(id: string, discard = false): Promise<DictationSession> {
    const body = discard
      ? await this.call<VoxSession>(`/session/${id}`, "DELETE")
      : await this.call<VoxSession>(`/session/${id}/stop`, "POST");
    return this.noteTiming(toSession(body));
  }

  // ------------------------------------------------------------------ private
  private noteTiming(session: DictationSession): DictationSession {
    if (session.finals.length > 0) {
      this.timing.finalMs = Math.max(0, Date.now() - Math.round(session.startedAt * 1000));
    }
    return session;
  }

  private async spawnAndWait(enginePath: string, args: string[]): Promise<void> {
    this.assertExecutable(enginePath);
    this.exitError = "";
    this.stderrTail = [];
    const child = spawn({ cmd: [enginePath, ...args], stdout: "pipe", stderr: "pipe", env: { ...process.env } });
    this.child = child;
    this.startedArgs = args.join(" ");
    void this.pump(child);
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        const detail = this.tail() || `exit code ${child.exitCode}`;
        this.child = null;
        this.exitError = `vox serve exited during startup: ${detail}`;
        throw new DictationError(this.exitError, 502, "engine_exited");
      }
      try {
        await this.call<VoxHealth>("/health");
        return;
      } catch {
        await Bun.sleep(HEALTH_POLL_MS);
      }
    }
    this.stop();
    this.exitError = `vox serve did not become healthy within ${STARTUP_TIMEOUT_MS / 1000}s`;
    throw new DictationError(this.exitError, 504, "engine_timeout");
  }

  private async pump(child: Subprocess): Promise<void> {
    const stream = child.stderr;
    if (!stream || typeof stream === "number") return;   // not piped
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) this.push(line);
      }
      if (buffer) this.push(buffer);
    } catch {
      /* the pipe closes when the child dies */
    } finally {
      await child.exited;
      if (this.child === child) {
        this.child = null;
        this.startedArgs = "";
        this.exitError =
          child.exitCode === 0 ? "" : `vox serve exited (code ${child.exitCode}): ${this.tail()}`;
      }
    }
  }

  private push(line: string): void {
    if (!line.trim()) return;
    this.stderrTail.push(line);
    if (this.stderrTail.length > TAIL_LINES) this.stderrTail.shift();
  }

  private tail(): string {
    return this.stderrTail.slice(-5).join(" | ");
  }

  private assertExecutable(path: string): void {
    if (!path.trim()) {
      throw new DictationError(
        "no dictation engine path is configured (Settings → Dictation → Engine path)",
        400,
        "engine_missing",
      );
    }
    if (!existsSync(path)) {
      throw new DictationError(
        `dictation engine not found: ${path} (set it in Settings → Dictation)`,
        400,
        "engine_missing",
      );
    }
  }

  private async call<T>(path: string, method: string = "GET"): Promise<T> {
    if (!this.child) {
      throw new DictationError("the dictation engine is not running", 409, "engine_stopped");
    }
    const cfg = this.readConfig();
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${cfg.port}${path}`, {
        method,
        headers: { [TOKEN_HEADER]: this.sharedSecret },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new DictationError(`vox did not answer: ${String(error)}`, 502, "engine_unreachable");
    }
    const text = await response.text();
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!response.ok) {
      throw new DictationError(
        String(body.error ?? `vox returned ${response.status}`),
        response.status === 409 ? 409 : 502,
        String(body.code ?? "engine_error"),
      );
    }
    return body as T;
  }
}
