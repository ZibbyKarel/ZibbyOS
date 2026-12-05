import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ChatController } from "./chat.controller";
import { ChatEventsService } from "./chat-events.service";
import { ChatHandoffService } from "./chat-handoff.service";
import { ChatSessionService } from "./chat-session.service";
import { ChatTranscriptStore } from "./chat-transcript.store";

const sendMessage = vi.fn();

describe("ChatController", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ChatController],
      providers: [
        { provide: ChatSessionService, useValue: { sendMessage } },
        { provide: ChatTranscriptStore, useValue: {} },
        { provide: ChatEventsService, useValue: {} },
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
});
