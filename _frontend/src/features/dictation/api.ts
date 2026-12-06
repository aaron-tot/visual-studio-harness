import type {
  DictationDevice,
  DictationModel,
  DictationProbe,
  DictationSession,
  DictationStatus,
} from "@shared/types";

/**
 * Dictation REST client.
 *
 * Everything goes through the harness backend — the frontend never talks to the
 * vox engine directly and never sees its token.
 */

const BASE = "/api/dictation";

export class DictationRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "DictationRequestError";
  }
}

async function request<T>(path: string, method: string = "GET"): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : "{}",
  });
  const text = await response.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!response.ok) {
    throw new DictationRequestError(
      String(body.error ?? `dictation request failed (${response.status})`),
      response.status,
      String(body.code ?? "dictation_error"),
    );
  }
  return body as T;
}

export function getStatus(): Promise<DictationStatus> {
  return request<DictationStatus>("/status");
}

/** Validate an engine path — the saved one, or a candidate before it is saved. */
export async function probeEngine(enginePath?: string): Promise<DictationProbe> {
  const response = await fetch(`${BASE}/probe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(enginePath ? { enginePath } : {}),
  });
  const text = await response.text();
  const body: Partial<DictationProbe> & { error?: string; code?: string } = text
    ? (JSON.parse(text) as Partial<DictationProbe> & { error?: string; code?: string })
    : {};
  if (!response.ok) {
    throw new DictationRequestError(
      String(body.error ?? `probe failed (${response.status})`),
      response.status,
      String(body.code ?? "probe_failed"),
    );
  }
  return body as DictationProbe;
}

export function preloadModel(): Promise<DictationStatus> {
  return request<DictationStatus>("/preload", "POST");
}

export function unloadModel(): Promise<DictationStatus> {
  return request<DictationStatus>("/unload", "POST");
}

export function listModels(): Promise<DictationModel[]> {
  return request<{ models: DictationModel[] }>("/models").then((body) => body.models);
}

export function listDevices(): Promise<DictationDevice[]> {
  return request<{ devices: DictationDevice[] }>("/devices").then((body) => body.devices);
}

export function startSession(): Promise<DictationSession> {
  return request<DictationSession>("/session", "POST");
}

export function getSession(id: string): Promise<DictationSession> {
  return request<DictationSession>(`/session/${id}`);
}

export function stopSession(id: string, discard = false): Promise<DictationSession> {
  return discard
    ? request<DictationSession>(`/session/${id}`, "DELETE")
    : request<DictationSession>(`/session/${id}/stop`, "POST");
}

/** Best-effort stop when the page is going away; a beacon survives unload. */
export function beaconStop(id: string): void {
  try {
    navigator.sendBeacon(`/api/dictation/session/${id}/stop`, new Blob(["{}"], { type: "application/json" }));
  } catch {
    /* nothing can be done while unloading */
  }
}
