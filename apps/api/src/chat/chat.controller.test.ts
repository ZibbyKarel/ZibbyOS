import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Subject } from "rxjs";
import { ChatController } from "./chat.controller";
import { ChatEventsService } from "./chat-events.service";
import { ChatHandoffService } from "./chat-handoff.service";
import { ChatSessionService } from "./chat-session.service";
import { ChatTranscriptStore } from "./chat-transcript.store";

const sendMessage = vi.fn();
const stopTurn = vi.fn();
const snapshotFor = vi.fn();
const conversationExists = vi.fn();
const live = new Subject<unknown>();

describe("ChatController", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ChatController],
      providers: [
        { provide: ChatSessionService, useValue: { sendMessage, stopTurn, snapshotFor } },
        { provide: ChatTranscriptStore, useValue: { conversationExists } },
        { provide: ChatEventsService, useValue: { stream: () => live.asObservable() } },
        { provide: ChatHandoffService, useValue: {} },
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
});
