import { z } from "zod";

/**
 * Dictation settings. Every field is required — the engine is spawned with these
 * values as flags, so a missing one must fail config validation rather than be
 * silently invented at spawn time.
 */
export const DictationConfigSchema = z.object({
  enabled: z.boolean(),
  /** Absolute path; "" means not configured yet, which the engine reports loudly. */
  enginePath: z.string(),
  port: z.number().int().min(1024).max(65535),
  engine: z.enum(["parakeet", "whisper"]),
  model: z.string().min(1),
  device: z.enum(["cpu", "cuda"]),
  language: z.string(),
  quantization: z.enum(["int8", "fp32"]),
  computeType: z.string().min(1),
  beamSize: z.number().int().positive(),
  inputDevice: z.string().min(1),
  sampleRate: z.number().int().positive(),
  channels: z.number().int().positive(),
  blocksize: z.number().int().positive(),
  decodeWorkers: z.number().int().positive(),
  silenceTimeoutS: z.number().positive(),
  minUtteranceS: z.number().positive(),
  maxUtteranceS: z.number().positive(),
  noiseGateFactor: z.number().positive(),
  noiseWindowS: z.number().positive(),
  rmsThreshold: z.number().positive(),
  voiceCommands: z.boolean(),
  vadEnabled: z.boolean(),
  vadBatchSize: z.number().int().positive(),
  vadThreshold: z.number().positive(),
  vadMinSilenceMs: z.number().int().nonnegative(),
  vadSpeechPadMs: z.number().int().nonnegative(),
  vadMaxSpeechS: z.number().positive(),
  cacheDir: z.string().min(1),
  alwaysReady: z.boolean(),
  idleExitSeconds: z.number().int().nonnegative(),
  stopOnSend: z.boolean(),
});
