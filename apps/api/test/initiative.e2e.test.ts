import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";

describe("Initiative API (e2e)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("GET /api/initiative: manual by default, empty watchlist, the default budget", async () => {
    const res = await request(app.getHttpServer()).get("/api/initiative").expect(200);
    expect(res.body).toMatchObject({
      level: "manual",
      watchlist: { items: [] },
      budget: { usedToday: 0, maxPerDay: 20 },
      recentFindings: [],
    });
  });

  it("has no write route", async () => {
    await request(app.getHttpServer()).put("/api/initiative").send({}).expect(404);
  });
});
