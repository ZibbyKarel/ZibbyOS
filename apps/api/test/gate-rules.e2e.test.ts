import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { adoptStore } from "../src/shared/data-root.fixture";

describe("Gate rules overview API (e2e)", () => {
  let app: INestApplication;
  let gateRulesDir: string;

  beforeAll(async () => {
    gateRulesDir = await fs.mkdtemp(path.join(os.tmpdir(), "gate-rules-e2e-"));
    gateRulesDir = adoptStore("GATE_RULES_DIR", gateRulesDir);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(gateRulesDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const server = () => app.getHttpServer();

  it("lists only the computed system rules", async () => {
    const res = await request(server()).get("/api/gate-rules").expect(200);
    const rules = res.body.rules as { id: string; system?: boolean }[];
    expect(rules.map((r) => r.id)).toContain("floor-pr.merge");
    expect(rules.every((r) => r.system)).toBe(true);
  });

  it("is read-only: there is no create/update/delete route", async () => {
    const rule = { match: [{ type: "action", action: "git.force_push" }], decision: "deny" };
    await request(server()).post("/api/gate-rules").send(rule).expect(404);
    await request(server()).put("/api/gate-rules/gr_x").send(rule).expect(404);
    await request(server()).delete("/api/gate-rules/gr_x").expect(404);
  });
});
