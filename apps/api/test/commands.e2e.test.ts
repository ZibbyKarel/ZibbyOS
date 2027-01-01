import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { RegistryUsageStore } from "../src/shared/registry-usage.store";
import { adoptStore } from "../src/shared/data-root.fixture";

describe("Commands API (e2e)", () => {
  let app: INestApplication;
  let usageDir: string;
  let commandsDir: string;

  beforeAll(async () => {
    commandsDir = await fs.mkdtemp(path.join(os.tmpdir(), "commands-e2e-"));
    usageDir = await fs.mkdtemp(path.join(os.tmpdir(), "commands-usage-e2e-"));
    usageDir = adoptStore("REGISTRY_USAGE_DIR", usageDir);
    commandsDir = adoptStore("COMMANDS_DIR", commandsDir);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(commandsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

    await fs.rm(usageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("creates, lists, updates and deletes a command", async () => {
    await request(app.getHttpServer())
      .post("/api/commands")
      .send({
        id: "orchestrate",
        description: "Run chains",
        instructions: "Orchestrate: $ARGUMENTS",
      })
      .expect(201);

    const list = await request(app.getHttpServer()).get("/api/commands").expect(200);
    expect(list.body.some((c: { id: string }) => c.id === "orchestrate")).toBe(true);

    await request(app.getHttpServer())
      .patch("/api/commands/orchestrate")
      .send({ enabled: false })
      .expect(200);
    const one = await request(app.getHttpServer()).get("/api/commands/orchestrate").expect(200);
    expect(one.body.enabled).toBe(false);

    await request(app.getHttpServer()).delete("/api/commands/orchestrate").expect(200);
    await request(app.getHttpServer()).get("/api/commands/orchestrate").expect(404);
  });

  it("409s on a duplicate id", async () => {
    await request(app.getHttpServer())
      .post("/api/commands")
      .send({ id: "dupe", instructions: "x" })
      .expect(201);
    await request(app.getHttpServer())
      .post("/api/commands")
      .send({ id: "dupe", instructions: "x" })
      .expect(409);
  });

  it("exposes usage on list and detail, and drops the counter on delete", async () => {
    await request(app.getHttpServer())
      .post("/api/commands")
      .send({ id: "counted", instructions: "Do it." })
      .expect(201);
    const fresh = await request(app.getHttpServer()).get("/api/commands/counted").expect(200);
    expect(fresh.body.usage.count).toBe(0);
    expect(typeof fresh.body.usage.since).toBe("string");

    // What the runner writes at its dispatch point (see claude-run-command.service.ts).
    await new RegistryUsageStore(path.join(usageDir, "commands.json")).record(["counted"]);
    const list = await request(app.getHttpServer()).get("/api/commands").expect(200);
    const row = list.body.find((h: { id: string }) => h.id === "counted");
    expect(row.usage).toMatchObject({ count: 1, since: fresh.body.usage.since });
    expect(typeof row.usage.lastUsedAt).toBe("string");

    await request(app.getHttpServer()).delete("/api/commands/counted").expect(200);
    await request(app.getHttpServer())
      .post("/api/commands")
      .send({ id: "counted", instructions: "Do it." })
      .expect(201);
    const again = await request(app.getHttpServer()).get("/api/commands/counted").expect(200);
    expect(again.body.usage.count).toBe(0);
  });
});
