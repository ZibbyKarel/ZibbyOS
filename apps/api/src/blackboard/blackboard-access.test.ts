import type { BlackboardDomain } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { type BoardReader, mayReadRecord } from "./blackboard-access";

const PROJECTS = [undefined, "alpha", "beta"] as const;
const DOMAINS: BlackboardDomain[] = ["work", "personal"];
const scopes = PROJECTS.flatMap((projectId) =>
  DOMAINS.map((domain) => ({ ...(projectId ? { projectId } : {}), domain })),
);

describe("mayReadRecord", () => {
  it("lets a run read exactly its own project (or projectless) and domain", () => {
    const allowed: string[] = [];
    for (const record of scopes) {
      for (const run of scopes) {
        const ok = mayReadRecord(record, { kind: "run", ...run });
        const same = record.projectId === run.projectId && record.domain === run.domain;
        expect({ record, run, ok }).toEqual({ record, run, ok: same });
        if (ok) allowed.push(`${record.projectId}/${record.domain}`);
      }
    }
    expect(allowed).toHaveLength(scopes.length);
  });

  it("lets the operator read everything", () => {
    for (const record of scopes) {
      expect(mayReadRecord(record, { kind: "operator" })).toBe(true);
    }
  });

  it("denies an unknown reader", () => {
    const stranger = { kind: "stranger", domain: "work" } as unknown as BoardReader;
    expect(mayReadRecord({ domain: "work" }, stranger)).toBe(false);
  });
});
