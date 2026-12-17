import type {
  CustomElementDetail,
  CustomElementEntry,
  CustomElementScope,
  CustomElementVersion,
} from "@shared/types/custom-chat-elements";

export interface ElementScopeQuery {
  scope?: CustomElementScope;
  workspaceRoot?: string;
  sessionId?: string;
}

export interface RenderResponse {
  name: string;
  title: string;
  scope: CustomElementScope;
  version: number;
  html: string;
  source: "inline" | "file";
  dataBytes: number;
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const hasBody = options?.body !== undefined && options.body !== null;
  const res = await fetch(url, {
    ...options,
    headers: {
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
      ...(options?.headers as Record<string, string> | undefined),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let message = text || `${res.status} ${res.statusText}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) message = parsed.error;
    } catch {
      // keep raw text
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

function query(params: ElementScopeQuery): string {
  const search = new URLSearchParams();
  if (params.scope) search.set("scope", params.scope);
  if (params.workspaceRoot) search.set("workspaceRoot", params.workspaceRoot);
  if (params.sessionId) search.set("sessionId", params.sessionId);
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

export async function listCustomElements(params: ElementScopeQuery = {}): Promise<CustomElementEntry[]> {
  const res = await request<{ elements: CustomElementEntry[] }>(`/api/custom-chat-elements${query(params)}`);
  return res.elements;
}

export async function getCustomElement(
  name: string,
  params: ElementScopeQuery = {},
): Promise<CustomElementDetail> {
  return request<CustomElementDetail>(
    `/api/custom-chat-elements/${encodeURIComponent(name)}${query(params)}`,
  );
}

export async function saveCustomElement(body: ElementScopeQuery & {
  name: string;
  title: string;
  description: string;
  html: string;
  dataSchema?: Record<string, unknown>;
  sampleData?: unknown;
}): Promise<{ path: string; scope: CustomElementScope; version: number; created: boolean }> {
  return request(`/api/custom-chat-elements/save`, { method: "POST", body: JSON.stringify(body) });
}

export async function deleteCustomElement(name: string, params: ElementScopeQuery = {}): Promise<void> {
  await request<{ deleted: boolean }>(
    `/api/custom-chat-elements/${encodeURIComponent(name)}${query(params)}`,
    { method: "DELETE" },
  );
}

export async function getCustomElementVersion(
  name: string,
  version: number,
  params: ElementScopeQuery = {},
): Promise<CustomElementVersion> {
  return request<CustomElementVersion>(
    `/api/custom-chat-elements/${encodeURIComponent(name)}/versions/${version}${query(params)}`,
  );
}

export async function restoreCustomElement(
  name: string,
  version: number,
  params: ElementScopeQuery = {},
): Promise<{ version: number }> {
  return request(`/api/custom-chat-elements/${encodeURIComponent(name)}/restore`, {
    method: "POST",
    body: JSON.stringify({ ...params, version }),
  });
}

export async function renderCustomElement(
  name: string,
  body: ElementScopeQuery & { data?: unknown; dataFile?: string; preview?: boolean },
): Promise<RenderResponse> {
  return request<RenderResponse>(`/api/custom-chat-elements/${encodeURIComponent(name)}/render`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function createElementSnapshot(
  name: string,
  body: ElementScopeQuery & { data?: unknown; dataFile?: string },
): Promise<{ id: string }> {
  return request(`/api/custom-chat-elements/${encodeURIComponent(name)}/snapshot`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Dedupes identical renders across re-mounts of the same message part. */
const renderCache = new Map<string, Promise<RenderResponse>>();

export function renderElementCached(
  name: string,
  body: ElementScopeQuery & { data?: unknown; dataFile?: string },
): Promise<RenderResponse> {
  const key = JSON.stringify([name, body]);
  let inflight = renderCache.get(key);
  if (!inflight) {
    inflight = renderCustomElement(name, body);
    renderCache.set(key, inflight);
    inflight.catch(() => renderCache.delete(key));
  }
  return inflight;
}

/** Drop cached renders — call after an element is saved, restored or deleted. */
export function clearElementRenderCache(): void {
  renderCache.clear();
}

export function snapshotUrl(id: string): string {
  return `/api/custom-chat-elements/snapshots/${id}`;
}
