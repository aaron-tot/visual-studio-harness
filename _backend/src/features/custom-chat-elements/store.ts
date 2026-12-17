import { join } from "node:path";
import { existsSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { atomicWriteFile } from "../tools/host/atomic-write";
import {
  CUSTOM_ELEMENT_DATA_MAX_BYTES,
  CUSTOM_ELEMENT_FILENAMES,
  CUSTOM_ELEMENT_HISTORY_MAX,
  CUSTOM_ELEMENT_HTML_MAX_BYTES,
  CUSTOM_ELEMENT_SCHEMA_MAX_BYTES,
  CUSTOM_ELEMENT_SLUG_PATTERN,
  type CustomElementDetail,
  type CustomElementEntry,
  type CustomElementMeta,
  type CustomElementScope,
  type CustomElementVersion,
  type CustomElementVersionInfo,
} from "../../../../_shared/types/custom-chat-elements";
import { allElementsDirs, findElementScope, resolveElementsDir } from "./scopes";

export class CustomElementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CustomElementError";
  }
}

export interface ElementScopeParams {
  dataDir: string;
  scope?: CustomElementScope;
  workspaceRoot?: string;
  sessionId?: string;
}

export interface SaveElementParams extends ElementScopeParams {
  name: string;
  html: string;
  title: string;
  description: string;
  dataSchema?: Record<string, unknown>;
  sampleData?: unknown;
}

const MAX_NAME_LENGTH = 64;

export function assertSlug(name: string): void {
  if (name.length > MAX_NAME_LENGTH || !CUSTOM_ELEMENT_SLUG_PATTERN.test(name)) {
    throw new CustomElementError(
      `Invalid element name "${name}": use lowercase letters, digits and hyphens (max ${MAX_NAME_LENGTH} chars).`,
    );
  }
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value ?? null), "utf-8");
}

function assertSizes(params: { html?: string; dataSchema?: unknown; sampleData?: unknown }): void {
  if (params.html !== undefined && Buffer.byteLength(params.html, "utf-8") > CUSTOM_ELEMENT_HTML_MAX_BYTES) {
    throw new CustomElementError(
      `Element HTML exceeds ${CUSTOM_ELEMENT_HTML_MAX_BYTES} bytes. Split the markup or embed data at render time.`,
    );
  }
  if (params.dataSchema !== undefined && byteLength(params.dataSchema) > CUSTOM_ELEMENT_SCHEMA_MAX_BYTES) {
    throw new CustomElementError(`dataSchema exceeds ${CUSTOM_ELEMENT_SCHEMA_MAX_BYTES} bytes.`);
  }
  if (params.sampleData !== undefined && byteLength(params.sampleData) > CUSTOM_ELEMENT_DATA_MAX_BYTES) {
    throw new CustomElementError(`sampleData exceeds ${CUSTOM_ELEMENT_DATA_MAX_BYTES} bytes.`);
  }
}

/** Resolve the element directory, erroring loudly when the scope cannot be resolved. */
export function elementDir(params: ElementScopeParams, name: string): string {
  assertSlug(name);
  const scope = params.scope ?? findElementScope(name, params.dataDir, params.workspaceRoot, params.sessionId);
  if (!scope) {
    throw new CustomElementError(`Custom chat element "${name}" not found in any scope.`);
  }
  const dir = resolveElementsDir(params.dataDir, scope, params.workspaceRoot, params.sessionId);
  if (!dir) {
    throw new CustomElementError(
      `Scope "${scope}" is unavailable: a workspace root and session id are required for project and session scopes.`,
    );
  }
  return join(dir, name);
}

function metaPath(dir: string): string {
  return join(dir, CUSTOM_ELEMENT_FILENAMES.meta);
}

function htmlPath(dir: string): string {
  return join(dir, CUSTOM_ELEMENT_FILENAMES.html);
}

function historyDir(dir: string): string {
  return join(dir, CUSTOM_ELEMENT_FILENAMES.historyDir);
}

async function readMeta(dir: string): Promise<CustomElementMeta | null> {
  try {
    return JSON.parse(await readFile(metaPath(dir), "utf-8")) as CustomElementMeta;
  } catch {
    return null;
  }
}

async function readVersions(dir: string): Promise<CustomElementVersionInfo[]> {
  const hd = historyDir(dir);
  if (!existsSync(hd)) return [];
  const files = (await readdir(hd)).filter((f) => f.endsWith(".json"));
  const out: CustomElementVersionInfo[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(await readFile(join(hd, file), "utf-8")) as CustomElementVersion;
      out.push({ version: parsed.version, savedAt: parsed.savedAt, title: parsed.title });
    } catch {
      // ignore unreadable history file
    }
  }
  return out.sort((a, b) => b.version - a.version);
}

async function pruneHistory(dir: string): Promise<void> {
  const versions = await readVersions(dir);
  for (const stale of versions.slice(CUSTOM_ELEMENT_HISTORY_MAX)) {
    await rm(join(historyDir(dir), `${stale.version}.json`), { force: true });
  }
}

/** Create or update an element. Updates bump `version` and keep the old HTML in history. */
export async function saveElement(params: SaveElementParams): Promise<{
  path: string;
  scope: CustomElementScope;
  version: number;
  created: boolean;
}> {
  assertSlug(params.name);
  assertSizes({ html: params.html, dataSchema: params.dataSchema, sampleData: params.sampleData });

  const scope: CustomElementScope = params.scope ?? "project";
  const root = resolveElementsDir(params.dataDir, scope, params.workspaceRoot, params.sessionId);
  if (!root) {
    throw new CustomElementError(
      `Scope "${scope}" is unavailable: save project-scoped elements from a session with a workspace root.`,
    );
  }
  const dir = join(root, params.name);
  const now = new Date().toISOString();
  const previous = await readMeta(dir);
  let previousHtml = "";
  if (previous) {
    previousHtml = await readFile(htmlPath(dir), "utf-8").catch(() => "");
    const snapshot: CustomElementVersion = {
      version: previous.version,
      savedAt: now,
      title: previous.title,
      description: previous.description,
      dataSchema: previous.dataSchema,
      sampleData: previous.sampleData,
      html: previousHtml,
    };
    await atomicWriteFile(
      join(historyDir(dir), `${previous.version}.json`),
      JSON.stringify(snapshot, null, 2),
    );
  }

  const meta: CustomElementMeta = {
    name: params.name,
    title: params.title,
    description: params.description,
    version: previous ? previous.version + 1 : 1,
    dataSchema: params.dataSchema,
    sampleData: params.sampleData,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
  await atomicWriteFile(htmlPath(dir), params.html);
  await atomicWriteFile(metaPath(dir), JSON.stringify(meta, null, 2));
  if (previous) await pruneHistory(dir);
  return { path: dir, scope, version: meta.version, created: !previous };
}

/** Load one element (and its HTML + version list). */
export async function loadElement(params: ElementScopeParams & { name: string }): Promise<CustomElementDetail> {
  const dir = elementDir(params, params.name);
  const meta = await readMeta(dir);
  if (!meta) throw new CustomElementError(`Element "${params.name}" has no readable element.json.`);
  const html = await readFile(htmlPath(dir), "utf-8");
  const scope = params.scope ?? (findElementScope(params.name, params.dataDir, params.workspaceRoot, params.sessionId) ?? "global");
  return { ...meta, scope, path: dir, html, versions: await readVersions(dir) };
}

/** List elements across the searchable scopes (deduped by name, first scope wins). */
export async function listElements(params: ElementScopeParams): Promise<CustomElementEntry[]> {
  const dirs = params.scope
    ? allElementsDirs(params.dataDir, params.workspaceRoot, params.sessionId).filter((d) => d.scope === params.scope)
    : allElementsDirs(params.dataDir, params.workspaceRoot, params.sessionId);
  const seen = new Set<string>();
  const entries: CustomElementEntry[] = [];
  for (const { scope, dir } of dirs) {
    if (!existsSync(dir)) continue;
    for (const child of await readdir(dir, { withFileTypes: true })) {
      if (!child.isDirectory() || child.name.startsWith(".")) continue;
      if (seen.has(child.name)) continue;
      const elementPath = join(dir, child.name);
      const meta = await readMeta(elementPath);
      if (!meta) continue;
      seen.add(child.name);
      entries.push({ ...meta, scope, path: elementPath });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export async function deleteElement(params: ElementScopeParams & { name: string }): Promise<{ path: string }> {
  const dir = elementDir(params, params.name);
  if (!existsSync(dir)) throw new CustomElementError(`Element "${params.name}" not found.`);
  await rm(dir, { recursive: true, force: true });
  return { path: dir };
}

/** Read one stored version of an element. */
export async function readVersion(
  params: ElementScopeParams & { name: string; version: number },
): Promise<CustomElementVersion> {
  const dir = elementDir(params, params.name);
  const file = join(historyDir(dir), `${params.version}.json`);
  if (!existsSync(file)) throw new CustomElementError(`Version ${params.version} of "${params.name}" not found.`);
  return JSON.parse(await readFile(file, "utf-8")) as CustomElementVersion;
}

/** Restore an older version's content as a new version (history stays intact). */
export async function restoreVersion(
  params: ElementScopeParams & { name: string; version: number },
): Promise<{ version: number }> {
  const dir = elementDir(params, params.name);
  const target = await readVersion(params);
  const current = await loadElement(params);
  const saved = await saveElement({
    ...params,
    scope: current.scope,
    name: params.name,
    html: target.html,
    title: target.title,
    description: target.description,
    dataSchema: target.dataSchema,
    sampleData: target.sampleData,
  });
  return { version: saved.version };
}
