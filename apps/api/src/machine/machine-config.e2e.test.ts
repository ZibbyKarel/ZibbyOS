import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { OPERATOR_TOKEN_HEADER } from "@zibby/contracts";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { defaultCloneRoot, resolveGeneratedDir } from "../shared/data-dir";
import { MACHINE_CONFIG_FILE, MachineConfigStore } from "./machine-config.store";
import { MachineActionStore } from "./machine-action.store";
import { MachineConfigService } from "./machine-config.service";
import { MachineController } from "./machine.controller";
import { MachineService } from "./machine.service";

/**
 * HTTP e2e for the Phase 76 per-machine config routes: `GET /machine/config` and
 * `PUT /machine/config`. A MINIMAL testing module (mirrors `tasks-attachments.test.ts`)
 * — `MachineController` also needs `MachineService` and `MachineActionStore` to
 * resolve (the propose/list/get-action routes it also implements), stubbed here
 * since this suite only exercises the config routes.
 */
describe("Phase 76 — GET/PUT /api/machine/config", () => {
  let app: INestApplication;
  let dir: string;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "machine-config-e2e-"));

    const moduleRef = await Test.createTestingModule({
      controllers: [MachineController],
      providers: [
        { provide: MACHINE_CONFIG_FILE, useFactory: () => path.join(dir, "config.json") },
        MachineConfigStore,
        MachineConfigService,
        { provide: MachineActionStore, useValue: {} },
        { provide: MachineService, useValue: {} },
        { provide: OperatorTokenService, useValue: { token: () => "op-token" } },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("GET returns the computed default cloneRoot before any write", async () => {
    const res = await request(app.getHttpServer()).get("/api/machine/config");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      cloneRoot: defaultCloneRoot(),
      generatedRoot: resolveGeneratedDir(),
    });
  });

  it("PUT patches the cloneRoot and GET reflects it afterwards", async () => {
    const put = await request(app.getHttpServer())
      .put("/api/machine/config")
      .send({ cloneRoot: "/Users/op/Projects" });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({
      cloneRoot: "/Users/op/Projects",
      generatedRoot: resolveGeneratedDir(),
      instanceId: expect.any(String),
    });

    const get = await request(app.getHttpServer()).get("/api/machine/config");
    expect(get.body).toEqual({
      cloneRoot: "/Users/op/Projects",
      generatedRoot: resolveGeneratedDir(),
      instanceId: expect.any(String),
    });
  });

  it("PUT with an empty patch leaves the current config unchanged", async () => {
    const put = await request(app.getHttpServer()).put("/api/machine/config").send({});
    expect(put.status).toBe(200);
    expect(put.body).toEqual({
      cloneRoot: "/Users/op/Projects",
      generatedRoot: resolveGeneratedDir(),
      instanceId: expect.any(String),
    });
  });

  it("PUT of the recipes repository needs the operator token and a safe value", async () => {
    const put = (body: object, token?: string) => {
      const req = request(app.getHttpServer()).put("/api/machine/config");
      if (token) req.set(OPERATOR_TOKEN_HEADER, token);
      return req.send(body);
    };
    expect((await put({ recipesPath: "/Users/op/recipes" })).status).toBe(401);
    expect((await put({ recipesRemote: "git@github.com:a/b.git" })).status).toBe(401);
    expect((await put({ recipesPath: "relative" }, "op-token")).status).toBe(422);
    for (const bad of ["-x", "ext::sh", "file:///x", "https://u:p@host/x.git"])
      expect((await put({ recipesRemote: bad }, "op-token")).status).toBe(400);
    const ok = await put(
      { recipesPath: "/Users/op/recipes", recipesRemote: "git@github.com:a/b.git" },
      "op-token",
    );
    expect(ok.status).toBe(200);
    expect(ok.body.recipesRemote).toBe("git@github.com:a/b.git");
    const unset = await put({ recipesPath: null, recipesRemote: null }, "op-token");
    expect(unset.body.recipesPath).toBeUndefined();
    expect(unset.body.recipesRemote).toBeUndefined();
  });

  describe("GET /api/machine/identity (todo-38)", () => {
    it("returns a uuid, null name and the hostname without .local", async () => {
      const res = await request(app.getHttpServer()).get("/api/machine/identity");
      expect(res.status).toBe(200);
      expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.body.name).toBeNull();
      expect(res.body.hostname).toBeTruthy();
      expect(res.body.hostname).not.toMatch(/\.local$/);
    });

    it("PUT name shows up in the identity with the same id", async () => {
      const before = await request(app.getHttpServer()).get("/api/machine/identity");
      const put = await request(app.getHttpServer())
        .put("/api/machine/config")
        .send({ name: "Kancelář" });
      expect(put.status).toBe(200);
      const after = await request(app.getHttpServer()).get("/api/machine/identity");
      expect(after.body).toMatchObject({ id: before.body.id, name: "Kancelář" });
    });

    it("PUT with instanceId is rejected", async () => {
      const put = await request(app.getHttpServer())
        .put("/api/machine/config")
        .send({ instanceId: "3f2b8c1e-4d5a-4b6c-8e9f-0a1b2c3d4e5f" });
      expect(put.status).toBe(400);
    });
  });
});
