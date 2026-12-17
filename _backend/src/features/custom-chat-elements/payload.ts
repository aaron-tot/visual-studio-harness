import { readFile } from "node:fs/promises";
import { CUSTOM_ELEMENT_DATA_MAX_BYTES } from "../../../../_shared/types/custom-chat-elements";

export class PayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayloadError";
  }
}

export interface ResolvedPayload {
  value: unknown;
  source: "inline" | "file";
  bytes: number;
}

export interface PayloadInput {
  data?: unknown;
  dataFile?: string;
}

function payloadBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value ?? null), "utf-8");
}

/**
 * Resolve the JSON payload for a render: either the inline `data` value or the
 * contents of `dataFile`, which is read through the caller-supplied path guard
 * (the same one the read tool uses) so agent-supplied paths stay inside the
 * allowed roots.
 */
export async function resolvePayload(
  input: PayloadInput,
  resolveAccessiblePath: (userPath: string) => Promise<string>,
): Promise<ResolvedPayload> {
  const hasData = input.data !== undefined;
  const hasFile = typeof input.dataFile === "string" && input.dataFile.length > 0;

  if (hasData && hasFile) {
    throw new PayloadError("Pass either `data` or `dataFile`, not both.");
  }
  if (!hasData && !hasFile) {
    throw new PayloadError("Render requires a payload: pass `data` or `dataFile`.");
  }

  if (hasData) {
    const bytes = payloadBytes(input.data);
    if (bytes > CUSTOM_ELEMENT_DATA_MAX_BYTES) {
      throw new PayloadError(
        `Payload exceeds ${CUSTOM_ELEMENT_DATA_MAX_BYTES} bytes (${bytes}). Render less data or use a leaner element.`,
      );
    }
    return { value: input.data, source: "inline", bytes };
  }

  let absPath: string;
  try {
    absPath = await resolveAccessiblePath(input.dataFile as string);
  } catch (err) {
    throw new PayloadError(
      `dataFile "${input.dataFile}" is not accessible: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const raw = await readFile(absPath, "utf-8").catch((err) => {
    throw new PayloadError(
      `Cannot read dataFile "${input.dataFile}": ${err instanceof Error ? err.message : String(err)}`,
    );
  });

  if (Buffer.byteLength(raw, "utf-8") > CUSTOM_ELEMENT_DATA_MAX_BYTES) {
    throw new PayloadError(`dataFile "${input.dataFile}" exceeds ${CUSTOM_ELEMENT_DATA_MAX_BYTES} bytes.`);
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (err) {
    throw new PayloadError(
      `dataFile "${input.dataFile}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return { value, source: "file", bytes: payloadBytes(value) };
}
