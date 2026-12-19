import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";

/** Switching the model is operator-only; the engine only changes via the aiEngineSwitch endpoint. */
describe("AI engine switch needs the operator token (e2e)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const server = () => app.getHttpServer();

  it("PUT /api/system/config: a model change 401s without the token; an engine change is ignored", async () => {
    const cur = (await request(server()).get("/api/system/config").expect(200)).body as Record<
      string,
      unknown
    >;
    const res = await request(server())
      .put("/api/system/config")
      .send({ ...cur, opencodeModel: `${String(cur.opencodeModel)}-x` });
    expect(res.status).toBe(401);
    const other = cur.aiEngine === "opencode" ? "claude" : "opencode";
    const saved = await request(server())
      .put("/api/system/config")
      .send({ ...cur, aiEngine: other })
      .expect(200);
    expect(saved.body.aiEngine).toBe(cur.aiEngine);
  });
});
