import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { withOperator } from "./operator-token";
import { adoptStore } from "../src/shared/data-root.fixture";

describe("Mandate API (e2e)", () => {
  let app: INestApplication;
  let mandateFile: string;

  beforeAll(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mandate-e2e-"));
    mandateFile = path.join(dir, "mandate.json");
    mandateFile = adoptStore("MANDATE_FILE", mandateFile);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(path.dirname(mandateFile), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  it("GET returns the seeded conservative default (dispatch on, reply off)", async () => {
    const res = await request(app.getHttpServer()).get("/api/mandate").expect(200);
    expect(res.body.defaults).toEqual({ dispatch: true, reply: false });
    expect(res.body.channels).toEqual({});
  });

  it("PUT replaces the mandate and persists per-channel toggles", async () => {
    await withOperator(request(app.getHttpServer()).put("/api/mandate"))
      .send({ defaults: { dispatch: true, reply: false }, channels: { team: { reply: true } } })
      .expect(200);
    const res = await request(app.getHttpServer()).get("/api/mandate").expect(200);
    expect(res.body.channels.team.reply).toBe(true);
  });

  it("turning a flag on needs the operator token; turning it off stays open", async () => {
    const put = (body: object) => request(app.getHttpServer()).put("/api/mandate").send(body);
    // team.reply is on (previous test); dispatch defaults on.
    await put({ defaults: { dispatch: false, reply: false }, channels: {} }).expect(200);
    await put({ defaults: { dispatch: true, reply: false }, channels: {} }).expect(401);
    await put({
      defaults: { dispatch: false, reply: false },
      channels: { x: { dispatch: true } },
    }).expect(401);
    // Dropping a `reply: false` override under `defaults.reply: true` turns it on too.
    await withOperator(request(app.getHttpServer()).put("/api/mandate"))
      .send({ defaults: { dispatch: false, reply: true }, channels: { x: { reply: false } } })
      .expect(200);
    await put({ defaults: { dispatch: false, reply: true }, channels: {} }).expect(401);
    await put({ defaults: { dispatch: false, reply: false }, channels: {} }).expect(200);
  });

  it("PUT rejects an unknown key with 422 (Law 4)", async () => {
    await request(app.getHttpServer())
      .put("/api/mandate")
      .send({ defaults: { dispatch: true, reply: false }, channels: {}, sneaky: true })
      .expect(422);
  });
});
