import { describe, expect, test } from "bun:test";
import { validateAgainstSchema } from "./schema-validate";

const schema = {
  type: "object",
  required: ["title", "rows"],
  additionalProperties: false,
  properties: {
    title: { type: "string" },
    status: { type: "string", enum: ["ok", "warn", "fail"] },
    rows: {
      type: "array",
      items: {
        type: "object",
        required: ["label", "value"],
        properties: { label: { type: "string" }, value: { type: "number" } },
      },
    },
  },
};

describe("validateAgainstSchema", () => {
  test("passes a valid payload", () => {
    const result = validateAgainstSchema(schema, {
      title: "Today",
      status: "ok",
      rows: [{ label: "Build", value: 3 }],
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test("reports missing required keys with their path", () => {
    const result = validateAgainstSchema(schema, { title: "Today" });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([{ path: "$.rows", message: "is required" }]);
  });

  test("reports a type mismatch at the root", () => {
    const result = validateAgainstSchema(schema, []);
    expect(result.errors[0]).toEqual({ path: "$", message: "expected object, got array" });
  });

  test("validates item shapes inside arrays", () => {
    const result = validateAgainstSchema(schema, {
      title: "Today",
      rows: [{ label: "Build", value: "green" }],
    });
    expect(result.errors).toEqual([
      { path: "$.rows[0].value", message: "expected number, got string" },
    ]);
  });

  test("enforces enum values", () => {
    const result = validateAgainstSchema(schema, {
      title: "Today",
      status: "great",
      rows: [],
    });
    expect(result.errors[0].path).toBe("$.status");
    expect(result.errors[0].message).toContain("must be one of");
  });

  test("rejects unknown keys when additionalProperties is false", () => {
    const result = validateAgainstSchema(schema, {
      title: "Today",
      rows: [],
      extra: 1,
    });
    expect(result.errors).toEqual([
      { path: "$.extra", message: "is not allowed by the element's dataSchema" },
    ]);
  });

  test("integer accepts integral numbers only", () => {
    const s = { type: "object", properties: { n: { type: "integer" } } };
    expect(validateAgainstSchema(s, { n: 2 }).ok).toBe(true);
    expect(validateAgainstSchema(s, { n: 2.5 }).ok).toBe(false);
  });

  test("no schema means no validation", () => {
    expect(validateAgainstSchema(undefined, { anything: true }).ok).toBe(true);
  });
});
