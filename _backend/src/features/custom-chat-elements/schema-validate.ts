/**
 * Minimal JSON-Schema subset validator for an element's `dataSchema`.
 * Supports: type, required, properties, items, enum, additionalProperties.
 * Anything outside the subset is ignored — the schema is documentation first.
 */

export interface SchemaViolation {
  path: string;
  message: string;
}

export interface SchemaValidationResult {
  ok: boolean;
  errors: SchemaViolation[];
}

type JsonSchema = Record<string, unknown>;

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(value: unknown, expected: string): boolean {
  const actual = typeOf(value);
  if (expected === "number") return actual === "number" || actual === "integer";
  return actual === expected;
}

function validateNode(schema: JsonSchema, value: unknown, path: string, errors: SchemaViolation[]): void {
  if (typeof schema.type === "string" && !matchesType(value, schema.type)) {
    errors.push({ path, message: `expected ${schema.type}, got ${typeOf(value)}` });
    return;
  }
  if (Array.isArray(schema.type)) {
    const allowed = schema.type.filter((t): t is string => typeof t === "string");
    if (allowed.length > 0 && !allowed.some((t) => matchesType(value, t))) {
      errors.push({ path, message: `expected one of ${allowed.join(" | ")}, got ${typeOf(value)}` });
      return;
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => candidate === value)) {
    errors.push({ path, message: `must be one of: ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}` });
  }

  if (typeOf(value) === "object") {
    validateObject(schema, value as Record<string, unknown>, path, errors);
  }

  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    value.forEach((item, index) => {
      validateNode(schema.items as JsonSchema, item, `${path}[${index}]`, errors);
    });
  }
}

function validateObject(
  schema: JsonSchema,
  value: Record<string, unknown>,
  path: string,
  errors: SchemaViolation[],
): void {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;

  if (Array.isArray(schema.required)) {
    for (const key of schema.required) {
      if (typeof key === "string" && !(key in value)) {
        errors.push({ path: `${path}.${key}`, message: "is required" });
      }
    }
  }

  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    const childSchema = properties[key];
    if (childSchema && typeof childSchema === "object") {
      validateNode(childSchema, child, childPath, errors);
    } else if (schema.additionalProperties === false && Object.keys(properties).length > 0) {
      errors.push({ path: childPath, message: "is not allowed by the element's dataSchema" });
    }
  }
}

/** Validate a payload against an element's dataSchema. */
export function validateAgainstSchema(
  schema: JsonSchema | undefined,
  value: unknown,
): SchemaValidationResult {
  if (!schema || typeof schema !== "object") return { ok: true, errors: [] };
  const errors: SchemaViolation[] = [];
  validateNode(schema, value, "$", errors);
  return { ok: errors.length === 0, errors };
}
