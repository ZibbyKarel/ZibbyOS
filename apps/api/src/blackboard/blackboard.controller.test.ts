import { mkdtemp, rm } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  BlackboardRecordListSchema,
  BlackboardThreadSchema,
  OPERATOR_TOKEN_HEADER,
} from "@zibby/contracts";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OperatorTokenGuard } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { BlackboardController } from "./blackboard.controller";
import { BLACKBOARD_DIR, BlackboardStore } from "./blackboard.store";

describe("BlackboardController", () => {
  let app: INestApplication;
  let dir: string;
  let store: BlackboardStore;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "bbc-"));
    const moduleRef = await Test.createTestingModule({
      controllers: [BlackboardController],
      providers: [
        { provide: BLACKBOARD_DIR, useValue: dir },
        BlackboardStore,
        OperatorTokenGuard,
        { provide: OperatorTokenService, useValue: { token: () => "secret" } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    store = moduleRef.get(BlackboardStore);
    const now = Date.now();
    const base = {
      body: "Which URL?",
      projectId: "alpha",
      domain: "work" as const,
      author: { kind: "agent" as const, runId: "a", agentId: "builder" },
      status: "open" as const,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 3_600_000).toISOString(),
    };
    await store.post({ ...base, id: "q", threadId: "q", type: "question", title: "Alive?" });
    await store.post({ ...base, id: "f", threadId: "f", type: "finding", title: "Flaky test" });
  });

  afterEach(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  const http = () => request(app.getHttpServer());
  const post = (url: string) => http().post(url).set(OPERATOR_TOKEN_HEADER, "secret");

  it("lists with counts over the filtered scope", async () => {
    const res = await http().get("/api/blackboard/records?projectId=alpha&type=finding");
    const body = BlackboardRecordListSchema.parse(res.body);
    expect(body.records.map((r) => r.id)).toEqual(["f"]);
    expect(body.counts).toMatchObject({ total: 2, openAsks: 1 });
    const other = await http().get("/api/blackboard/records?projectId=beta");
    expect(other.body.records).toEqual([]);
  });

  it.each([
    "/api/blackboard/threads/q/replies",
    "/api/blackboard/records/q/resolve",
    "/api/blackboard/records/f/promote",
  ])("401s %s without the operator token and writes nothing", async (url) => {
    const res = await http().post(url).send({ body: "I am the operator" });
    expect(res.status).toBe(401);
    const wrong = await http().post(url).set(OPERATOR_TOKEN_HEADER, "nope").send({ body: "x" });
    expect(wrong.status).toBe(401);
    expect(await store.list()).toHaveLength(2);
    expect((await store.list()).every((r) => r.status === "open" && !r.pinned)).toBe(true);
  });

  it("replies as the operator, then resolves and shows the thread", async () => {
    const reply = await post("/api/blackboard/threads/q/replies").send({ body: "Yes @all" });
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ type: "answer", body: "Yes ＠all", projectId: "alpha" });
    expect((await post("/api/blackboard/records/q/resolve")).body.status).toBe("resolved");
    expect((await post("/api/blackboard/threads/q/replies").send({ body: "late" })).status).toBe(
      409,
    );
    const thread = BlackboardThreadSchema.parse(
      (await http().get(`/api/blackboard/threads/${reply.body.id}`)).body,
    );
    expect(thread.root).toMatchObject({ id: "q", status: "resolved", replies: 1 });
    expect(thread.replies).toHaveLength(1);
  });

  it("pins only a finding or an answer, and 404s an unknown id", async () => {
    expect((await post("/api/blackboard/records/f/promote")).body.pinned).toBe(true);
    expect((await store.get("f"))?.pinned).toBe(true);
    expect((await post("/api/blackboard/records/q/promote")).status).toBe(409);
    expect((await post("/api/blackboard/records/nope/resolve")).status).toBe(404);
    expect((await http().get("/api/blackboard/threads/nope")).status).toBe(404);
  });
});
