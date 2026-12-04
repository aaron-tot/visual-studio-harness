import { describe, it, expect, afterAll } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listAudits, readAuditDocument } from "./audits";

const roots: string[] = [];

async function tmpRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vsh-audit-validation-"));
  roots.push(root);
  return root;
}

afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

function validDocument(name: string) {
  return {
    meta: {
      id: name,
      title: "Valid title",
      auditType: "general_audit",
      createdAt: "2026-01-01T00:00:00.000Z",
      createdBy: "agent",
      scope: "global",
      summary: "summary",
      totalFindings: 0,
      criticalCount: 0,
      highCount: 0,
      mediumCount: 0,
      lowCount: 0,
      infoCount: 0,
    },
    findings: [],
  };
}

describe("audit document validation", () => {
  it("listAudits skips a meta-less audit.json and keeps the valid one", async () => {
    const dataDir = await tmpRoot();
    const validDir = join(dataDir, "audits", "valid");
    const badDir = join(dataDir, "audits", "bad");
    await mkdir(validDir, { recursive: true });
    await mkdir(badDir, { recursive: true });

    await writeFile(join(validDir, "audit.json"), JSON.stringify(validDocument("valid")));
    // Legacy/flat shape: fields at top level, no `meta` wrapper.
    await writeFile(
      join(badDir, "audit.json"),
      JSON.stringify({ title: "flat", auditType: "general_audit", findings: [] }),
    );

    const entries = await listAudits(dataDir, "global");
    expect(entries.map((e) => e.name)).toEqual(["valid"]);
  });

  it("readAuditDocument returns null for a meta-less document", async () => {
    const dir = await tmpRoot();
    await writeFile(join(dir, "audit.json"), JSON.stringify({ title: "x", findings: [] }));
    expect(await readAuditDocument(dir)).toBeNull();
  });
});
