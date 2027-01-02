import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { adoptStore } from "../src/shared/data-root.fixture";

describe("Roadmap API (e2e)", () => {
  let app: INestApplication;
  let dir: string;
  let projectsDir: string;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "roadmap-e2e-"));
    projectsDir = await fs.mkdtemp(path.join(os.tmpdir(), "roadmap-e2e-projects-"));
    dir = adoptStore("ROADMAP_DIR", dir);
    projectsDir = adoptStore("PROJECTS_DIR", projectsDir);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(projectsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("shows a created item on the cross-project board; the inbox route still answers", async () => {
    await request(app.getHttpServer())
      .post("/api/projects")
      .send({ id: "board-e2e", name: "Board e2e", path: dir })
      .expect(201);
    const created = await request(app.getHttpServer())
      .post("/api/projects/board-e2e/roadmap/items")
      .send({ level: "task", name: "On the board" })
      .expect(201);

    const board = await request(app.getHttpServer()).get("/api/roadmap/board").expect(200);
    expect(board.body.cards).toContainEqual(
      expect.objectContaining({
        id: created.body.id,
        column: "todo",
        project: { id: "board-e2e", name: "Board e2e" },
      }),
    );
    await request(app.getHttpServer()).get("/api/roadmap/items").expect(200);

    await request(app.getHttpServer())
      .delete(`/api/projects/board-e2e/roadmap/items/${created.body.id}`)
      .expect(200);
  });

  it("starts empty, then create -> get -> list -> patch -> delete", async () => {
    const empty = await request(app.getHttpServer())
      .get("/api/projects/media-vault/roadmap")
      .expect(200);
    expect(empty.body).toEqual([]);

    const created = await request(app.getHttpServer())
      .post("/api/projects/media-vault/roadmap/items")
      .send({ level: "epic", name: "Rollout za flagem", description: "Zapnout novou detekci" })
      .expect(201);
    expect(created.body).toMatchObject({
      projectId: "media-vault",
      level: "epic",
      name: "Rollout za flagem",
      lifecycle: "todo",
      source: { kind: "manual" },
    });
    const itemId = created.body.id as string;

    const got = await request(app.getHttpServer())
      .get(`/api/projects/media-vault/roadmap/items/${itemId}`)
      .expect(200);
    expect(got.body.id).toBe(itemId);

    const list = await request(app.getHttpServer())
      .get("/api/projects/media-vault/roadmap")
      .expect(200);
    expect(list.body.map((i: { id: string }) => i.id)).toEqual([itemId]);

    const patched = await request(app.getHttpServer())
      .patch(`/api/projects/media-vault/roadmap/items/${itemId}`)
      .send({ name: "Rollout za flagem v2" })
      .expect(200);
    expect(patched.body.name).toBe("Rollout za flagem v2");
    // Untouched fields survive the partial patch.
    expect(patched.body.description).toBe("Zapnout novou detekci");

    const deleted = await request(app.getHttpServer())
      .delete(`/api/projects/media-vault/roadmap/items/${itemId}`)
      .expect(200);
    expect(deleted.body).toEqual({ id: itemId });

    await request(app.getHttpServer())
      .get(`/api/projects/media-vault/roadmap/items/${itemId}`)
      .expect(404);
  });

  it("404s a get/patch/delete on an unknown item", async () => {
    await request(app.getHttpServer())
      .get("/api/projects/media-vault/roadmap/items/nonexistent")
      .expect(404);
    await request(app.getHttpServer())
      .patch("/api/projects/media-vault/roadmap/items/nonexistent")
      .send({ name: "x" })
      .expect(404);
    await request(app.getHttpServer())
      .delete("/api/projects/media-vault/roadmap/items/nonexistent")
      .expect(404);
  });

  it("closes and reopens an item with the documented status codes", async () => {
    const base = "/api/projects/media-vault/roadmap/items";
    const server = app.getHttpServer();
    const id = (await request(server).post(base).send({ level: "task", name: "Close me" })).body
      .id as string;

    await request(server).post(`${base}/nope/close`).send({ resolution: "wont-do" }).expect(404);
    await request(server).post(`${base}/nope/reopen`).send({}).expect(404);
    await request(server).post(`${base}/${id}/reopen`).send({}).expect(409);
    // Shape errors are the contract's validation (400); a bad target is 422.
    await request(server).post(`${base}/${id}/close`).send({ resolution: "duplicate" }).expect(400);
    await request(server)
      .post(`${base}/${id}/close`)
      .send({ resolution: "duplicate", duplicateOf: id })
      .expect(422);

    const closed = await request(server)
      .post(`${base}/${id}/close`)
      .send({ resolution: "wont-do" })
      .expect(200);
    expect(closed.body).toMatchObject({ lifecycle: "archived", resolution: "wont-do" });
    await request(server).post(`${base}/${id}/close`).send({ resolution: "wont-do" }).expect(409);

    const reopened = await request(server).post(`${base}/${id}/reopen`).send({}).expect(200);
    expect(reopened.body.lifecycle).toBe("todo");
    expect(reopened.body).not.toHaveProperty("resolution");
  });

  it("accepts a triage ticket once; PATCH keeps where it came from", async () => {
    const base = "/api/projects/media-vault/roadmap/items";
    const server = app.getHttpServer();
    const discoveredFrom = { runId: "delivery_1", taskId: "task-1" };
    const created = await request(server).post(base).send({ level: "task", name: "Filed" });
    const id = created.body.id as string;
    await request(server).post(`${base}/${id}/accept`).send({}).expect(409);
    await fs.writeFile(
      path.join(dir, "media-vault", `${id}.json`),
      JSON.stringify({ ...created.body, lifecycle: "triage", discoveredFrom }),
    );

    const patched = await request(server)
      .patch(`${base}/${id}`)
      .send({ description: "More detail", lifecycle: "todo", discoveredFrom: null })
      .expect(200);
    expect(patched.body).toMatchObject({ lifecycle: "triage", discoveredFrom });

    await request(server).post(`${base}/nope/accept`).send({}).expect(404);
    const accepted = await request(server).post(`${base}/${id}/accept`).send({}).expect(200);
    expect(accepted.body).toMatchObject({ lifecycle: "todo", discoveredFrom });
    await request(server).post(`${base}/${id}/accept`).send({}).expect(409);
  });

  it("stores an assignee on create, and PATCH sets and clears it", async () => {
    const base = "/api/projects/media-vault/roadmap/items";
    const server = app.getHttpServer();
    const writer = { kind: "agent", id: "writer", name: "Writer" };
    const delivery = { kind: "workflow", id: "delivery", name: "Delivery" };

    const created = await request(server)
      .post(base)
      .send({ level: "task", name: "Assigned", assignee: writer })
      .expect(201);
    expect(created.body.assignee).toEqual(writer);
    const url = `${base}/${created.body.id as string}`;

    const patched = await request(server).patch(url).send({ assignee: delivery }).expect(200);
    expect(patched.body.assignee).toEqual(delivery);
    const cleared = await request(server).patch(url).send({ assignee: null }).expect(200);
    expect(cleared.body).not.toHaveProperty("assignee");
  });

  it("422s a create whose parentId doesn't reference an existing epic", async () => {
    await request(app.getHttpServer())
      .post("/api/projects/media-vault/roadmap/items")
      .send({ level: "task", name: "Orphan task", parentId: "nonexistent-epic" })
      .expect(422);

    const task = await request(app.getHttpServer())
      .post("/api/projects/media-vault/roadmap/items")
      .send({ level: "task", name: "Some task" })
      .expect(201);

    // A task cannot be used as a parent — only an epic can.
    await request(app.getHttpServer())
      .post("/api/projects/media-vault/roadmap/items")
      .send({ level: "task", name: "Nested under a task", parentId: task.body.id })
      .expect(422);
  });

  it("round-trips the per-project roadmap config (both automation toggles)", async () => {
    const initial = await request(app.getHttpServer())
      .get("/api/projects/other-project/roadmap/config")
      .expect(200);
    expect(initial.body).toMatchObject({
      autoPlay: null,
      autoReview: null,
      autoAddressComments: null,
    });
    expect(initial.body.effective).toEqual({
      autoPlay: false,
      autoReview: false,
      autoAddressComments: false,
      source: {
        autoPlay: "global",
        autoReview: "global",
        autoAddressComments: "global",
      },
    });

    const updated = await request(app.getHttpServer())
      .put("/api/projects/other-project/roadmap/config")
      .send({ autoPlay: true })
      .expect(200);
    expect(updated.body).toMatchObject({ autoPlay: true, autoReview: null });
    expect(updated.body.effective.autoPlay).toBe(true);

    const reread = await request(app.getHttpServer())
      .get("/api/projects/other-project/roadmap/config")
      .expect(200);
    expect(reread.body).toMatchObject({ autoPlay: true, autoReview: null });
  });

  it("PUT config MERGES — patching one toggle never resets the other", async () => {
    await request(app.getHttpServer())
      .put("/api/projects/merge-project/roadmap/config")
      .send({ autoPlay: true })
      .expect(200);

    // The regression: a replacing PUT would default `autoPlay` back to false
    // here, silently switching auto-implement off on an auto-review flip.
    const merged = await request(app.getHttpServer())
      .put("/api/projects/merge-project/roadmap/config")
      .send({ autoReview: true })
      .expect(200);
    expect(merged.body).toMatchObject({ autoReview: true, autoPlay: true });
  });

  it("PUT config { autoReview: true } changes only that key; GET returns effective values", async () => {
    await request(app.getHttpServer())
      .put("/api/projects/review-project/roadmap/config")
      .send({ autoPlay: true })
      .expect(200);
    const updated = await request(app.getHttpServer())
      .put("/api/projects/review-project/roadmap/config")
      .send({ autoReview: true })
      .expect(200);
    expect(updated.body).toMatchObject({
      autoPlay: true,
      autoReview: true,
      autoAddressComments: null,
    });
    const reread = await request(app.getHttpServer())
      .get("/api/projects/review-project/roadmap/config")
      .expect(200);
    expect(reread.body.effective).toMatchObject({
      autoPlay: true,
      autoReview: true,
      autoAddressComments: false,
      source: { autoReview: "project", autoAddressComments: "global" },
    });
  });
});
