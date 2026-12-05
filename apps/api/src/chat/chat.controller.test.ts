import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Subject } from "rxjs";
import { ChatController } from "./chat.controller";
import { ChatCommandsService } from "./chat-commands.service";
import { ChatEventsService } from "./chat-events.service";
import { ChatHandoffService } from "./chat-handoff.service";
import { ChatSessionService } from "./chat-session.service";
import { ChatTranscriptStore } from "./chat-transcript.store";

const sendMessage = vi.fn();
const stopTurn = vi.fn();
const snapshotFor = vi.fn();
const getQueue = vi.fn();
const removeQueuedMessage = vi.fn();
const resumeQueue = vi.fn();
const conversationExists = vi.fn();
const list = vi.fn();
const run = vi.fn();
const isConversationBusy = vi.fn();
const deleteConversation = vi.fn();
const clearConversation = vi.fn();
const memoryFiles = vi.fn();
const live = new Subject<unknown>();

describe("ChatController", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ChatController],
      providers: [
        {
          provide: ChatSessionService,
          useValue: {
            sendMessage,
            stopTurn,
            snapshotFor,
            getQueue,
            removeQueuedMessage,
            resumeQueue,
            isConversationBusy,
          },
        },
        {
          provide: ChatTranscriptStore,
          useValue: { conversationExists, deleteConversation, clearConversation },
        },
        { provide: ChatEventsService, useValue: { stream: () => live.asObservable() } },
        { provide: ChatHandoffService, useValue: {} },
        { provide: ChatCommandsService, useValue: { list, run, memoryFiles } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());

  it("runs the web/desktop composer's message as an interactive turn", async () => {
    sendMessage.mockResolvedValue({ conversationId: "c1", turnId: "t1" });
    const body = { text: "ahoj", conversationId: "c1" };
    await request(app.getHttpServer()).post("/api/chat/messages").send(body).expect(201);
    expect(sendMessage).toHaveBeenCalledWith(body, expect.any(Date), "interactive");
  });

  it("command routes: list passes engine+project, run maps outcomes, memory files", async () => {
    const http = app.getHttpServer();
    list.mockResolvedValueOnce([]);
    await request(http).get("/api/chat/commands?engine=opencode&projectId=p1").expect(200);
    expect(list).toHaveBeenCalledWith("opencode", "p1");
    run.mockResolvedValueOnce({ status: "ok", result: { kind: "done" } });
    await request(http)
      .post("/api/chat/conversations/c1/commands/clear")
      .send({})
      .expect(200)
      .expect({ kind: "done" });
    run.mockResolvedValueOnce({ status: "busy" });
    await request(http).post("/api/chat/conversations/c1/commands/clear").send({}).expect(409);
    run.mockResolvedValueOnce({ status: "notFound" });
    await request(http).post("/api/chat/conversations/c1/commands/xyz").send({}).expect(404);
    memoryFiles.mockResolvedValueOnce({ files: [] });
    await request(http).get("/api/chat/memory-files").expect(200).expect({ files: [] });
  });

  it("stop: 200 with stopped flag, 404 for an unknown conversation", async () => {
    conversationExists.mockResolvedValueOnce(true);
    stopTurn.mockResolvedValueOnce({ stopped: true });
    await request(app.getHttpServer())
      .post("/api/chat/conversations/c1/stop")
      .expect(200)
      .expect({ conversationId: "c1", stopped: true });
    conversationExists.mockResolvedValueOnce(false);
    await request(app.getHttpServer()).post("/api/chat/conversations/nope/stop").expect(404);
  });

  it("queue routes: 200 for a known conversation, 404 for an unknown one", async () => {
    const http = app.getHttpServer();
    const queue = {
      queue: [{ turnId: "t2", text: "dál", at: "x", profile: "interactive" }],
      held: true,
    };
    getQueue.mockResolvedValueOnce(queue);
    conversationExists.mockResolvedValueOnce(true);
    await request(http).get("/api/chat/conversations/c1/queue").expect(200).expect(queue);
    conversationExists.mockResolvedValueOnce(false);
    await request(http).get("/api/chat/conversations/nope/queue").expect(404);

    conversationExists.mockResolvedValueOnce(true);
    removeQueuedMessage.mockResolvedValueOnce(undefined);
    await request(http)
      .delete("/api/chat/conversations/c1/queue/t2")
      .expect(200)
      .expect({ conversationId: "c1" });
    expect(removeQueuedMessage).toHaveBeenCalledWith("c1", "t2");
    conversationExists.mockResolvedValueOnce(false);
    await request(http).delete("/api/chat/conversations/nope/queue/t2").expect(404);

    conversationExists.mockResolvedValueOnce(true);
    resumeQueue.mockResolvedValueOnce({ conversationId: "c1", resumed: true });
    await request(http)
      .post("/api/chat/conversations/c1/queue/resume")
      .expect(200)
      .expect({ conversationId: "c1", resumed: true });
    conversationExists.mockResolvedValueOnce(false);
    await request(http).post("/api/chat/conversations/nope/queue/resume").expect(404);
  });

  it("stream replays the running turn's snapshot first for a conversation-scoped connection", async () => {
    const snap = {
      conversationId: "c1",
      turnId: "t1",
      type: "snapshot",
      text: "půl",
      toolEvents: [],
      startedAt: "x",
    };
    snapshotFor.mockReturnValueOnce(snap);
    const controller = app.get(ChatController);
    const got: string[] = [];
    const sub = controller.stream("c1").subscribe((m) => got.push(String(m.data)));
    live.next({ conversationId: "other", type: "delta", text: "no" });
    live.next({ conversationId: "c1", type: "delta", text: "ano" });
    sub.unsubscribe();
    expect(got.map((g) => JSON.parse(g).type)).toEqual(["snapshot", "delta"]);
    expect(snapshotFor).toHaveBeenCalledWith("c1");
  });

  it("refuses to delete or clear a conversation whose turn is running (409)", async () => {
    isConversationBusy.mockReturnValue(true);
    deleteConversation.mockClear();
    clearConversation.mockClear();
    await request(app.getHttpServer()).delete("/api/chat/conversations/c1").expect(409);
    await request(app.getHttpServer()).post("/api/chat/conversations/c1/clear").expect(409);
    expect(deleteConversation).not.toHaveBeenCalled();
    expect(clearConversation).not.toHaveBeenCalled();
  });

  it("deletes and clears an idle conversation", async () => {
    isConversationBusy.mockReturnValue(false);
    deleteConversation.mockResolvedValue(true);
    clearConversation.mockResolvedValue(true);
    await request(app.getHttpServer()).delete("/api/chat/conversations/c1").expect(200);
    await request(app.getHttpServer()).post("/api/chat/conversations/c1/clear").expect(200);
  });
});
