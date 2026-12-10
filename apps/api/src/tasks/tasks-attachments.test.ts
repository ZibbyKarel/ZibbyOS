import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { ATTACHMENT_SET_REF_PROVIDER } from "./attachment-set-ref-provider";
import { AttachmentStorageService } from "./attachment-storage.service";
import { ScheduledTasksStorageService } from "./scheduled-tasks.storage.service";
import { TaskClassifierService } from "./task-classifier.service";
import { TaskParentsService } from "./task-parents.service";
import { TaskSchedulerService } from "./task-scheduler.service";
import { TasksController } from "./tasks.controller";

/**
 * HTTP e2e for the multipart attachment upload route. Boots a MINIMAL testing
 * module — only what the upload path needs — to avoid starting the full
 * TasksModule/AppModule and its background schedulers. The heavy collaborators
 * the ts-rest handler would use are stubbed; only {@link AttachmentStorageService}
 * (which writes to the VITEST-pinned ZIBBY_DATA_DIR) is real.
 */
describe("POST /api/tasks/attachments", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TasksController],
      providers: [
        AttachmentStorageService,
        { provide: TaskClassifierService, useValue: {} },
        { provide: TaskSchedulerService, useValue: {} },
        { provide: ScheduledTasksStorageService, useValue: {} },
        { provide: TaskParentsService, useValue: {} },
        { provide: OperatorTokenService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("uploads files and returns a set id + metadata", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/tasks/attachments")
      .attach("files", Buffer.from("hello"), "a.txt")
      .attach("files", Buffer.from("x,y"), "b.csv");
    expect(res.status).toBe(201);
    expect(res.body.attachmentSetId).toMatch(/^set_/);
    expect(res.body.files).toHaveLength(2);
    expect(res.body.files[0]).toMatchObject({ name: "a.txt", size: 5 });
  });

  it("rejects a file over the per-file size limit with 413", async () => {
    const big = Buffer.alloc(11 * 1024 * 1024, 1); // 11 MB > 10 MB
    const res = await request(app.getHttpServer())
      .post("/api/tasks/attachments")
      .attach("files", big, "big.bin");
    expect(res.status).toBe(413);
  });

  it("rejects more than the per-set file count with 413", async () => {
    let req = request(app.getHttpServer()).post("/api/tasks/attachments");
    for (let i = 0; i < 21; i++) {
      req = req.attach("files", Buffer.from("x"), `f${i}.txt`);
    }
    const res = await req;
    expect(res.status).toBe(413);
  });

  it("rejects a set whose total exceeds 50 MB with 413", async () => {
    // Each file is under the 10 MB per-file cap and the count is under 20, so this
    // exercises the manual total-set check (not multer): 6 × 9 MB = 54 MB > 50 MB.
    let req = request(app.getHttpServer()).post("/api/tasks/attachments");
    for (let i = 0; i < 6; i++) {
      req = req.attach("files", Buffer.alloc(9 * 1024 * 1024, 1), `f${i}.bin`);
    }
    const res = await req;
    expect(res.status).toBe(413);
  });
});

/**
 * HTTP e2e for the Phase 65 open-file serve route — the counterpart of the upload
 * route above. Same minimal testing module; only {@link AttachmentStorageService} is
 * real (writes to the vitest-pinned ZIBBY_DATA_DIR).
 */
describe("GET /api/tasks/attachments/:setId/:name", () => {
  let app: INestApplication;
  let attachments: AttachmentStorageService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TasksController],
      providers: [
        AttachmentStorageService,
        { provide: TaskClassifierService, useValue: {} },
        { provide: TaskSchedulerService, useValue: {} },
        { provide: ScheduledTasksStorageService, useValue: {} },
        { provide: TaskParentsService, useValue: {} },
        { provide: OperatorTokenService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    attachments = moduleRef.get(AttachmentStorageService);
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves an existing file with the right content-type and inline disposition", async () => {
    const { attachmentSetId } = await attachments.save([
      { originalname: "notes.txt", size: 5, mimetype: "text/plain", buffer: Buffer.from("hello") },
    ]);
    const res = await request(app.getHttpServer()).get(
      `/api/tasks/attachments/${attachmentSetId}/notes.txt`,
    );
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/plain/);
    // Only inert raster images open inline; everything else downloads (lead 16).
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="notes.txt"; filename*=UTF-8''notes.txt`,
    );
    expect(res.text).toBe("hello");
  });

  it("never runs an uploaded HTML file on the API origin: sandbox, nosniff, download", async () => {
    const { attachmentSetId } = await attachments.save([
      {
        originalname: "t.html",
        size: 29,
        mimetype: "text/html",
        buffer: Buffer.from("<script>alert(1)</script>xx"),
      },
    ]);
    const res = await request(app.getHttpServer()).get(
      `/api/tasks/attachments/${attachmentSetId}/t.html`,
    );
    expect(res.status).toBe(200);
    expect(res.headers["content-security-policy"]).toBe("sandbox");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-disposition"]).toMatch(/^attachment;/);
  });

  it("keeps a raster image inline, still sandboxed and nosniff", async () => {
    const { attachmentSetId } = await attachments.save([
      { originalname: "p.png", size: 3, mimetype: "image/png", buffer: Buffer.from("png") },
    ]);
    const res = await request(app.getHttpServer()).get(
      `/api/tasks/attachments/${attachmentSetId}/p.png`,
    );
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^image\/png/);
    expect(res.headers["content-disposition"]).toMatch(/^inline;/);
    expect(res.headers["content-security-policy"]).toBe("sandbox");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("downloads an SVG (it can carry script), even though it is an image type", async () => {
    const { attachmentSetId } = await attachments.save([
      { originalname: "i.svg", size: 6, mimetype: "image/svg+xml", buffer: Buffer.from("<svg/>") },
    ]);
    const res = await request(app.getHttpServer()).get(
      `/api/tasks/attachments/${attachmentSetId}/i.svg`,
    );
    expect(res.headers["content-disposition"]).toMatch(/^attachment;/);
  });

  it("falls back to application/octet-stream when no media type was recorded", async () => {
    const { attachmentSetId } = await attachments.save([
      { originalname: "blob.bin", size: 3, buffer: Buffer.from("xyz") },
    ]);
    const res = await request(app.getHttpServer()).get(
      `/api/tasks/attachments/${attachmentSetId}/blob.bin`,
    );
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^application\/octet-stream/);
  });

  it("404s for an unknown set id", async () => {
    const res = await request(app.getHttpServer()).get("/api/tasks/attachments/set_missing/a.txt");
    expect(res.status).toBe(404);
  });

  it("404s for an unknown file name inside a real set", async () => {
    const { attachmentSetId } = await attachments.save([
      { originalname: "a.txt", size: 1, mimetype: "text/plain", buffer: Buffer.from("x") },
    ]);
    const res = await request(app.getHttpServer()).get(
      `/api/tasks/attachments/${attachmentSetId}/nope.txt`,
    );
    expect(res.status).toBe(404);
  });

  it("contains a traversal attempt to the set's own directory (no escape)", async () => {
    const { attachmentSetId } = await attachments.save([
      { originalname: "a.txt", size: 1, mimetype: "text/plain", buffer: Buffer.from("x") },
    ]);
    // `..%2F..%2F..%2Fetc%2Fpasswd` decodes to a traversal attempt in the `:name` param;
    // `path.basename` collapses it to a single segment that can't escape the set dir.
    const res = await request(app.getHttpServer()).get(
      `/api/tasks/attachments/${attachmentSetId}/..%2F..%2F..%2Fetc%2Fpasswd`,
    );
    expect(res.status).toBe(404);
  });

  it("contains a traversal attempt via the :setId param (no escape)", async () => {
    const res = await request(app.getHttpServer()).get(
      "/api/tasks/attachments/..%2F..%2Fetc/passwd",
    );
    expect(res.status).toBe(404);
  });
});

/**
 * Append (`attachmentSetId` field) and per-file DELETE on the pending set, plus the
 * immutability guard: a set some provider already references (a sent message) is 409.
 */
describe("attachment set append + per-file delete", () => {
  let app: INestApplication;
  let attachments: AttachmentStorageService;
  const referenced: string[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TasksController],
      providers: [
        AttachmentStorageService,
        { provide: TaskClassifierService, useValue: {} },
        { provide: TaskSchedulerService, useValue: {} },
        { provide: ScheduledTasksStorageService, useValue: {} },
        { provide: TaskParentsService, useValue: {} },
        { provide: OperatorTokenService, useValue: {} },
        {
          provide: ATTACHMENT_SET_REF_PROVIDER,
          useValue: [{ referencedSetIds: async () => referenced }],
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    attachments = moduleRef.get(AttachmentStorageService);
  });

  afterAll(async () => {
    await app.close();
  });

  it("appends to an existing set and returns the full list", async () => {
    const first = await request(app.getHttpServer())
      .post("/api/tasks/attachments")
      .attach("files", Buffer.from("hello"), "a.txt");
    const second = await request(app.getHttpServer())
      .post("/api/tasks/attachments")
      .field("attachmentSetId", first.body.attachmentSetId)
      .attach("files", Buffer.from("x,y"), "b.csv")
      .attach("files", Buffer.from("again"), "a.txt");
    expect(second.status).toBe(201);
    expect(second.body.attachmentSetId).toBe(first.body.attachmentSetId);
    expect(second.body.files.map((f: { name: string }) => f.name)).toEqual([
      "a.txt",
      "b.csv",
      "a (2).txt",
    ]);
  });

  it("404s when appending to an unknown set", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/tasks/attachments")
      .field("attachmentSetId", "set_missing")
      .attach("files", Buffer.from("x"), "a.txt");
    expect(res.status).toBe(404);
  });

  it("counts the existing files toward the per-set limits when appending", async () => {
    let req = request(app.getHttpServer()).post("/api/tasks/attachments");
    for (let i = 0; i < 19; i++) req = req.attach("files", Buffer.from("x"), `f${i}.txt`);
    const first = await req;
    expect(first.status).toBe(201);
    const res = await request(app.getHttpServer())
      .post("/api/tasks/attachments")
      .field("attachmentSetId", first.body.attachmentSetId)
      .attach("files", Buffer.from("x"), "n1.txt")
      .attach("files", Buffer.from("x"), "n2.txt");
    expect(res.status).toBe(413);
  });

  it("deletes one file from a pending set and returns the rest", async () => {
    const { attachmentSetId } = await attachments.save([
      { originalname: "a.txt", size: 1, buffer: Buffer.from("1") },
      { originalname: "b.txt", size: 1, buffer: Buffer.from("2") },
    ]);
    const res = await request(app.getHttpServer()).delete(
      `/api/tasks/attachments/${attachmentSetId}/a.txt`,
    );
    expect(res.status).toBe(200);
    expect(res.body.files.map((f: { name: string }) => f.name)).toEqual(["b.txt"]);
    const gone = await request(app.getHttpServer()).get(
      `/api/tasks/attachments/${attachmentSetId}/a.txt`,
    );
    expect(gone.status).toBe(404);
  });

  it("404s deleting an unknown file or set", async () => {
    const { attachmentSetId } = await attachments.save([
      { originalname: "a.txt", size: 1, buffer: Buffer.from("1") },
    ]);
    const noFile = await request(app.getHttpServer()).delete(
      `/api/tasks/attachments/${attachmentSetId}/nope.txt`,
    );
    expect(noFile.status).toBe(404);
    const noSet = await request(app.getHttpServer()).delete(
      "/api/tasks/attachments/set_missing/a.txt",
    );
    expect(noSet.status).toBe(404);
  });

  it("409s appending to / deleting from a set a sent message already references", async () => {
    const { attachmentSetId } = await attachments.save([
      { originalname: "a.txt", size: 1, buffer: Buffer.from("1") },
    ]);
    referenced.push(attachmentSetId);
    const append = await request(app.getHttpServer())
      .post("/api/tasks/attachments")
      .field("attachmentSetId", attachmentSetId)
      .attach("files", Buffer.from("x"), "b.txt");
    expect(append.status).toBe(409);
    const del = await request(app.getHttpServer()).delete(
      `/api/tasks/attachments/${attachmentSetId}/a.txt`,
    );
    expect(del.status).toBe(409);
    expect((await attachments.list(attachmentSetId)).map((f) => f.name)).toEqual(["a.txt"]);
  });
});
