import type {
  DictationConfig,
  DictationEngineState,
  DictationFinal,
  DictationSession,
} from "../../../../_shared/types";

/**
 * The flag list and the wire shapes of the `vox serve` API.
 *
 * Every configured value becomes exactly one flag: the child is never asked to
 * fill a gap from a config file of its own.
 */

export class DictationError extends Error {
  constructor(
    message: string,
    readonly status: number = 500,
    readonly code: string = "dictation_error",
  ) {
    super(message);
    this.name = "DictationError";
  }
}

export interface VoxHealth {
  ok: boolean;
  state: string;
  detail: string;
  error: string;
  model_loaded: boolean;
  session: VoxSession | null;
}

export interface VoxSession {
  session_id: string;
  state: string;
  detail: string;
  pending: number;
  speech: boolean;
  started_at: number;
  error: string;
  finals: VoxFinal[];
}

export interface VoxFinal {
  seq: number;
  text: string;
  actions: { kind: string; value?: string }[];
  decode_s: number;
  note: string;
}

export function buildServeArgs(cfg: DictationConfig, token: string, extra: string[] = []): string[] {
  return [
    "serve",
    "--host", "127.0.0.1",
    "--port", String(cfg.port),
    "--token", token,
    "--cache-dir", cfg.cacheDir,
    "--engine", cfg.engine,
    "--model", cfg.model,
    "--device", cfg.device,
    "--language", cfg.language,
    "--quantization", cfg.quantization,
    "--compute-type", cfg.computeType,
    "--beam-size", String(cfg.beamSize),
    "--sample-rate", String(cfg.sampleRate),
    "--channels", String(cfg.channels),
    "--input-device", cfg.inputDevice,
    "--blocksize", String(cfg.blocksize),
    "--rms-threshold", String(cfg.rmsThreshold),
    "--silence-timeout-s", String(cfg.silenceTimeoutS),
    "--min-utterance-s", String(cfg.minUtteranceS),
    "--max-utterance-s", String(cfg.maxUtteranceS),
    "--noise-gate-factor", String(cfg.noiseGateFactor),
    "--noise-window-s", String(cfg.noiseWindowS),
    "--decode-workers", String(cfg.decodeWorkers),
    "--voice-commands", String(cfg.voiceCommands),
    "--vad-enabled", String(cfg.vadEnabled),
    "--vad-batch-size", String(cfg.vadBatchSize),
    "--vad-threshold", String(cfg.vadThreshold),
    "--vad-min-silence-ms", String(cfg.vadMinSilenceMs),
    "--vad-speech-pad-ms", String(cfg.vadSpeechPadMs),
    "--vad-max-speech-s", String(cfg.vadMaxSpeechS),
    "--load-policy", cfg.alwaysReady ? "on-start" : "on-demand",
    "--idle-exit-s", cfg.alwaysReady ? "0" : String(cfg.idleExitSeconds),
    ...extra,
  ];
}

export function toEngineState(state: string): DictationEngineState {
  switch (state) {
    case "loading":
      return "loading";
    case "ready":
      return "ready";
    case "failed":
      return "failed";
    case "idle":
      return "idle";
    default:
      return "stopped";
  }
}

export function toSession(session: VoxSession): DictationSession {
  return {
    sessionId: session.session_id,
    state: session.state as DictationSession["state"],
    detail: session.detail,
    pending: session.pending,
    speech: session.speech,
    startedAt: session.started_at,
    error: session.error,
    finals: session.finals.map(toFinal),
  };
}

function toFinal(final: VoxFinal): DictationFinal {
  return {
    seq: final.seq,
    text: final.text,
    actions: final.actions.map((action) => ({
      kind: action.kind as DictationFinal["actions"][number]["kind"],
      value: action.value,
    })),
    decodeS: final.decode_s,
    note: final.note,
  };
}
