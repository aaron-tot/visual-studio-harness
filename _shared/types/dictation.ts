/**
 * Dictation (speech-to-text) settings and wire types.
 *
 * The transcriber is the local `vox serve` process; these settings are the only
 * source of truth for it — every value is passed to the child as a flag, and
 * nothing is defaulted in code.
 */

export interface DictationConfig {
  /** Master switch. Off removes the mic button from the composer entirely. */
  enabled: boolean;
  /** Absolute path to the vox executable. Never resolved from PATH. */
  enginePath: string;
  /** Loopback port the engine binds. */
  port: number;
  engine: "parakeet" | "whisper";
  model: string;
  device: "cpu" | "cuda";
  /** "" means autodetect. */
  language: string;
  quantization: "int8" | "fp32";
  computeType: string;
  beamSize: number;
  inputDevice: string;
  sampleRate: number;
  channels: number;
  blocksize: number;
  decodeWorkers: number;
  silenceTimeoutS: number;
  minUtteranceS: number;
  maxUtteranceS: number;
  noiseGateFactor: number;
  noiseWindowS: number;
  rmsThreshold: number;
  voiceCommands: boolean;
  vadEnabled: boolean;
  vadBatchSize: number;
  vadThreshold: number;
  vadMinSilenceMs: number;
  vadSpeechPadMs: number;
  vadMaxSpeechS: number;
  /** Model cache; the engine also writes its log here. */
  cacheDir: string;
  /** true: engine and model stay resident for instant dictation. */
  alwaysReady: boolean;
  /** Only used when alwaysReady is false: exit the engine after this long idle. */
  idleExitSeconds: number;
  /** true: submitting a message stops dictation. false: it keeps dictating into the composer. */
  stopOnSend: boolean;
}

/**
 * The dictation section written into a brand-new config file: the same values
 * the vox project ships, with dictation switched off until a user points
 * `enginePath` at their engine. Never applied to a config that already exists.
 */
export const DEFAULT_DICTATION: DictationConfig = {
  enabled: false,
  enginePath: "",
  port: 8912,
  engine: "parakeet",
  model: "nemo-parakeet-tdt-0.6b-v3",
  device: "cuda",
  language: "",
  quantization: "int8",
  computeType: "int8",
  beamSize: 5,
  inputDevice: "default",
  sampleRate: 16000,
  channels: 1,
  blocksize: 1024,
  decodeWorkers: 1,
  silenceTimeoutS: 1.0,
  minUtteranceS: 0.35,
  maxUtteranceS: 15.0,
  noiseGateFactor: 1.6,
  noiseWindowS: 5.0,
  rmsThreshold: 0.012,
  voiceCommands: true,
  vadEnabled: true,
  vadBatchSize: 8,
  vadThreshold: 0.5,
  vadMinSilenceMs: 200,
  vadSpeechPadMs: 30,
  vadMaxSpeechS: 20.0,
  cacheDir: "~/.cache/vox",
  alwaysReady: false,
  idleExitSeconds: 300,
  stopOnSend: false,
};

export type DictationActionKind = "text" | "key" | "delete_last" | "undo" | "stop";

export interface DictationAction {
  kind: DictationActionKind;
  value?: string;
}

export interface DictationFinal {
  seq: number;
  text: string;
  actions: DictationAction[];
  decodeS: number;
  /** Why this utterance produced no text, "" when it did. */
  note: string;
}

export type DictationSessionState = "starting" | "listening" | "draining" | "closed" | "failed";

export interface DictationSession {
  sessionId: string;
  state: DictationSessionState;
  detail: string;
  pending: number;
  speech: boolean;
  startedAt: number;
  error: string;
  finals: DictationFinal[];
}

export type DictationEngineState = "stopped" | "idle" | "loading" | "ready" | "failed";

export interface DictationStatus {
  enabled: boolean;
  state: DictationEngineState;
  detail: string;
  error: string;
  modelLoaded: boolean;
  pid: number | null;
  session: DictationSession | null;
  /** Milliseconds from toggle to a live engine, and to the last final text. */
  timing: { startMs: number | null; finalMs: number | null };
}

export interface DictationModel {
  id: string;
  engine: string;
  size: string;
  languages: string;
  notes: string;
  installed: boolean;
}

export interface DictationDevice {
  index: number;
  name: string;
  label: string;
  monitor: boolean;
  state: string;
}

export interface DictationProbe {
  ok: boolean;
  version?: string;
  engine?: string;
  model?: string;
  device?: string;
  modelInstalled?: boolean;
  cacheDir?: string;
  error?: string;
}
