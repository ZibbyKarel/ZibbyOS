import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { adoptStore } from "../src/shared/data-root.fixture";

describe("Gates API (e2e)", () => {
  let app: INestApplication;
  let agentsDir: string;

  beforeAll(async () => {
    agentsDir = await fs.mkdtemp(path.join(os.tmpdir(), "gates-agents-"));
    agentsDir = adoptStore("AGENTS_DIR", agentsDir);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(agentsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("exposes the seeded system floor", async () => {
    const res = await request(app.getHttpServer()).get("/api/gates/policy").expect(200);
    const actions = res.body.rules.map((r: { match: { action?: string }[] }) => r.match[0]?.action);
    expect(actions).toContain("purchase");
    expect(res.body.rules.every((r: { locked: boolean }) => r.locked)).toBe(true);
  });

  it("evaluates on the floor alone: purchase asks, an unmatched action falls back to ask", async () => {
    const purchase = await request(app.getHttpServer())
      .post("/api/gates/evaluate")
      .send({ action: { action: "purchase", metrics: { "purchase.amount": 540 } } })
      .expect(200);
    expect(purchase.body.decision).toBe("ask");

    // "checkout" has no floor rule: genuinely unmatched defaults to `ask`, never `allow`.
    const unmatched = await request(app.getHttpServer())
      .post("/api/gates/evaluate")
      .send({ action: { action: "checkout" } })
      .expect(200);
    expect(unmatched.body.decision).toBe("ask");
  });

  it("exposes the git-publish floor (git.push ask, pr.merge deny, pr.open allow — Tier-2, never blocks)", async () => {
    const res = await request(app.getHttpServer()).get("/api/gates/policy").expect(200);
    const byAction = new Map<string, string>(
      res.body.rules.map((r: { match: { action?: string }[]; decision: string }) => [
        r.match[0]?.action ?? "",
        r.decision,
      ]),
    );
    expect(byAction.get("git.push")).toBe("ask");
    expect(byAction.get("pr.merge")).toBe("deny");
    // pr.open is Tier-2 (act-then-report) — opened autonomously, never blocks. Task
    // 2's required claim-3 grep found it relying on the implicit "nothing matched"
    // fallback, which this task flips from allow to ask — an implicit ask on every
    // autonomous PR-open would have been a severe regression, so it now has
    // explicit (logged) floor coverage instead, same pattern as `agent.delegate`/
    // `channel-reply`: on the record, but non-blocking. todo-32: its action defaults to
    // `auto`, which compiles to `allow` (a fired allow records a gate-decision like notify).
    expect(byAction.get("pr.open")).toBe("allow");
  });

  it("exposes the Phase 5.3 channel-reply floor at allow (its action's auto default)", async () => {
    const res = await request(app.getHttpServer()).get("/api/gates/policy").expect(200);
    const rule = res.body.rules.find(
      (r: { match: { action?: string }[] }) => r.match[0]?.action === "channel-reply",
    );
    expect(rule?.decision).toBe("allow");
  });

  it("denies a pr.merge on the floor", async () => {
    const evalRes = await request(app.getHttpServer())
      .post("/api/gates/evaluate")
      .send({ action: { action: "pr.merge" } })
      .expect(200);
    expect(evalRes.body.decision).toBe("deny");
  });
});
