import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { RoadmapItem } from "@zibby/contracts";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "../src/app.module";
import { InboxIssuesService } from "../src/inbox/inbox-issues.service";
import { withOperator } from "./operator-token";
import { adoptStore } from "../src/shared/data-root.fixture";

const NOW = "2026-10-01T10:00:00.000Z";

function item(id: string, patch: Partial<RoadmapItem>): RoadmapItem {
  return {
    id,
    projectId: "acme",
    level: "task",
    name: id,
    description: "",
    source: {
      kind: "jira",
      integrationId: "acme-jira",
      externalId: id.toUpperCase(),
      externalKey: id.toUpperCase(),
      url: `https://acme.atlassian.net/browse/${id.toUpperCase()}`,
    },
    attachments: [],
    dependsOn: [],
    dependsOnFromSource: [],
    lifecycle: "todo",
    runs: [],
    syncNotes: [],
    createdAt: NOW,
    updatedAt: NOW,
    syncedAt: NOW,
    ...patch,
  };
}

describe("Inbox API (e2e)", () => {
  let app: INestApplication;
  let roadmapDir: string;
  let projectsDir: string;
  let stateDir: string;

  beforeAll(async () => {
    roadmapDir = await fs.mkdtemp(path.join(os.tmpdir(), "inbox-e2e-roadmap-"));
    projectsDir = await fs.mkdtemp(path.join(os.tmpdir(), "inbox-e2e-projects-"));
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "inbox-e2e-state-"));
    roadmapDir = adoptStore("ROADMAP_DIR", roadmapDir);
    projectsDir = adoptStore("PROJECTS_DIR", projectsDir);
    adoptStore("INBOX_STATE_FILE", path.join(stateDir, "inbox-state.json"));

    const items = [
      item("epic-1", { level: "epic", name: "Rollout" }),
      item("task-mine", { parentId: "epic-1", scopeReasons: ["assigned"] }),
      item("task-other", { parentId: "epic-1", lifecycle: "done", scopeReasons: [] }),
      item("task-archived", {
        parentId: "epic-1",
        lifecycle: "archived",
        scopeReasons: ["assigned"],
      }),
    ];
    await fs.mkdir(path.join(roadmapDir, "acme"), { recursive: true });
    for (const i of items) {
      await fs.writeFile(path.join(roadmapDir, "acme", `${i.id}.json`), JSON.stringify(i));
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    await request(app.getHttpServer())
      .post("/api/projects")
      .send({ id: "acme", name: "Acme" })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
    for (const dir of [roadmapDir, projectsDir, stateDir]) {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("lists live issues only: items synced to disk earlier are not listed, refresh=true is accepted", async () => {
    // No Jira/GitHub integration is configured, so the live list is empty even though
    // roadmap items sit on disk (old sync leftovers are ignored, never shown twice).
    for (const query of ["", "?refresh=true"]) {
      const res = await request(app.getHttpServer()).get(`/api/roadmap/items${query}`).expect(200);
      expect(res.body).toMatchObject({ items: [], epics: [], syncProjectIds: [], errors: [] });
      expect(typeof res.body.syncedAt).toBe("string");
    }
    await request(app.getHttpServer()).get("/api/roadmap/items?refresh=maybe").expect(400);
  });

  // The tracker fetch is the only thing faked: records, routes and the overlay are real.
  it("says which live issues have a record, and shows a record's change at once", async () => {
    const live = (id: string) => ({
      id,
      projectId: "acme",
      level: "task",
      name: id,
      description: "",
      source: { kind: "jira", integrationId: "acme-jira", externalId: id, externalKey: id },
      lifecycle: "todo",
      project: { id: "acme", name: "Acme" },
    });
    const fetchLive = vi
      .spyOn(app.get(InboxIssuesService) as never, "fetchLive")
      .mockResolvedValue({
        items: [live("task-mine"), live("never-processed")],
        epics: [],
        syncProjectIds: ["acme"],
        syncedAt: NOW,
        errors: [],
      } as never);
    const list = async (query = "") =>
      (await request(app.getHttpServer()).get(`/api/roadmap/items${query}`).expect(200)).body.items;

    // `refresh`: an earlier test left an empty list in the cache.
    expect(await list("?refresh=true")).toMatchObject([
      { id: "task-mine", hasRecord: true },
      { id: "never-processed", hasRecord: false },
    ]);
    // Why the page must not offer these: there is nothing to close or assign.
    const url = "/api/projects/acme/roadmap/items/never-processed";
    await withOperator(request(app.getHttpServer()).post(`${url}/close`))
      .send({ resolution: "wont-do" })
      .expect(404);
    await withOperator(request(app.getHttpServer()).post(`${url}/play`))
      .send({})
      .expect(404);

    const assignee = { kind: "agent", id: "koder", name: "Koder" };
    await withOperator(
      request(app.getHttpServer()).patch("/api/projects/acme/roadmap/items/task-mine"),
    )
      .send({ assignee })
      .expect(200);
    expect((await list())[0]).toMatchObject({ assignee });
    expect(fetchLive).toHaveBeenCalledTimes(1);
    fetchLive.mockRestore();
    app.get(InboxIssuesService).dropCache();
  });

  it("hides an item via PUT /api/inbox/state and reports it as hidden", async () => {
    const key = { integrationId: "acme-jira", externalId: "TASK-MINE" };
    const put = await withOperator(request(app.getHttpServer()).put("/api/inbox/state"))
      .send({ ...key, hidden: true })
      .expect(200);
    expect(put.body).toEqual({ hidden: [key] });
    expect((await request(app.getHttpServer()).get("/api/inbox/state").expect(200)).body).toEqual({
      hidden: [key],
    });
    await withOperator(request(app.getHttpServer()).put("/api/inbox/state"))
      .send({ ...key, hidden: false, extra: 1 })
      .expect(400); // strict body
  });

  it("POST /api/inbox/items/process is 404 for an item that is not in the live list", async () => {
    await withOperator(request(app.getHttpServer()).post("/api/inbox/items/process"))
      .send({ projectId: "acme", itemId: "task-mine" })
      .expect(404);
  });

  it("POST /api/inbox/items/process accepts the optional task override (TODO 7)", async () => {
    await withOperator(request(app.getHttpServer()).post("/api/inbox/items/process"))
      .send({
        projectId: "acme",
        itemId: "task-mine",
        title: "Implementation of issue X",
        text: "Edited",
        target: { kind: "agent", id: "koder", name: "Kodér" },
      })
      .expect(404); // passes validation, then misses the live list
    await withOperator(request(app.getHttpServer()).post("/api/inbox/items/process"))
      .send({ projectId: "acme", itemId: "task-mine", target: { kind: "nope" } })
      .expect(400);
  });

  it("GET /api/inbox/prs/:projectId/:number/diff is 404 for an unknown project", async () => {
    await request(app.getHttpServer()).get("/api/inbox/prs/nope/7/diff").expect(404);
  });

  it("GET /api/inbox/prs/:projectId/:number/diff is 422 for a project without a GitHub link", async () => {
    await request(app.getHttpServer()).get("/api/inbox/prs/acme/7/diff").expect(422);
  });
});
