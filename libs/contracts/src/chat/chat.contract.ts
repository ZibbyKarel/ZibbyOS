import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { ErrorSchema } from "../common.schema";
import { AiEngineSchema } from "../ai-providers/ai-providers.schema";
import {
  ChatCommandBodySchema,
  ChatCommandResultSchema,
  ChatCommandSchema,
  ChatConversationRefSchema,
  ChatConversationSummarySchema,
  ChatGateCheckBodySchema,
  ChatGateDecisionSchema,
  ChatGateStatusSchema,
  ChatHandoffBodySchema,
  ChatHandoffSchema,
  ChatMemoryFilesSchema,
  ChatQueueSchema,
  ChatResumeQueueResultSchema,
  ChatSessionStateSchema,
  ChatStopResultSchema,
  ChatTranscriptSchema,
  CreateChatConversationBodySchema,
  RenameChatConversationBodySchema,
  SendChatMessageBodySchema,
  SendChatMessageResultSchema,
} from "./chat.schema";

const c = initContract();

const conversationPathParams = z.object({ conversationId: z.string() });

/**
 * Chat (chat-first conversational layer). `POST /chat/messages` appends the
 * operator's turn, kicks off a streaming `claude` session turn, and returns
 * immediately with `{ conversationId, turnId }`; the assistant's tokens arrive
 * out-of-band on the SSE endpoint `GET /api/chat/stream` (a raw `@Sse()`, not
 * part of this ts-rest router). `GET /chat/transcript` is a pure read of the
 * append-only transcript. Omitting `conversationId` targets the single active
 * conversation (MVP is one ongoing thread).
 */
export const chatContract = c.router(
  {
    sendMessage: {
      method: "POST",
      path: "/chat/messages",
      body: SendChatMessageBodySchema,
      responses: { 201: SendChatMessageResultSchema, 404: ErrorSchema },
      summary: "Append a turn and start a streaming assistant response",
    },
    getTranscript: {
      method: "GET",
      path: "/chat/transcript",
      query: z.object({ conversationId: z.string().optional() }),
      responses: { 200: ChatTranscriptSchema },
      summary: "Read the conversation transcript (pure read)",
    },
    listConversations: {
      method: "GET",
      path: "/chat/conversations",
      /** `q` — case-insensitive substring match over the title and every message's text; adds `snippet`. */
      query: z.object({ q: z.string().optional() }),
      responses: { 200: z.array(ChatConversationSummarySchema) },
      summary: "List past conversations, newest first (pure read)",
    },
    createConversation: {
      method: "POST",
      path: "/chat/conversations",
      body: CreateChatConversationBodySchema,
      responses: { 200: ChatConversationSummarySchema, 400: ErrorSchema },
      summary: "Create an empty conversation (New chat) so it is listed immediately; idempotent",
    },
    renameConversation: {
      method: "PATCH",
      path: "/chat/conversations/:conversationId",
      pathParams: conversationPathParams,
      body: RenameChatConversationBodySchema,
      responses: { 200: ChatConversationSummarySchema, 404: ErrorSchema },
      summary: "Rename a conversation (custom title wins over the derived one)",
    },
    deleteConversation: {
      method: "DELETE",
      path: "/chat/conversations/:conversationId",
      pathParams: conversationPathParams,
      body: c.noBody(),
      responses: { 200: ChatConversationRefSchema, 404: ErrorSchema, 409: ErrorSchema },
      summary: "Soft-delete a conversation (moved to the chat trash, restorable)",
    },
    clearConversation: {
      method: "POST",
      path: "/chat/conversations/:conversationId/clear",
      pathParams: conversationPathParams,
      body: c.noBody(),
      responses: { 200: ChatConversationRefSchema, 404: ErrorSchema, 409: ErrorSchema },
      summary: "Snapshot a conversation to the trash, then empty it in place",
    },
    restoreConversation: {
      method: "POST",
      path: "/chat/conversations/:conversationId/restore",
      pathParams: conversationPathParams,
      body: c.noBody(),
      responses: { 200: ChatConversationSummarySchema, 404: ErrorSchema },
      summary: "Restore a conversation from the trash (after a delete or a clear)",
    },
    stopTurn: {
      method: "POST",
      path: "/chat/conversations/:conversationId/stop",
      pathParams: conversationPathParams,
      body: c.noBody(),
      responses: { 200: ChatStopResultSchema, 404: ErrorSchema },
      summary: "Stop the conversation's running turn (200 stopped:false when idle)",
    },
    getQueue: {
      method: "GET",
      path: "/chat/conversations/:conversationId/queue",
      pathParams: conversationPathParams,
      responses: { 200: ChatQueueSchema, 404: ErrorSchema },
      summary: "The messages queued behind the running turn, and whether the queue is held",
    },
    removeQueuedMessage: {
      method: "DELETE",
      path: "/chat/conversations/:conversationId/queue/:turnId",
      pathParams: z.object({ conversationId: z.string(), turnId: z.string() }),
      body: c.noBody(),
      responses: { 200: ChatConversationRefSchema, 404: ErrorSchema },
      summary: "Drop a queued message (idempotent: unknown or already sent is still 200)",
    },
    resumeQueue: {
      method: "POST",
      path: "/chat/conversations/:conversationId/queue/resume",
      pathParams: conversationPathParams,
      body: c.noBody(),
      responses: { 200: ChatResumeQueueResultSchema, 404: ErrorSchema },
      summary: "Release a held queue and start its first message",
    },
    listSessionStates: {
      method: "GET",
      path: "/chat/sessions",
      responses: { 200: z.array(ChatSessionStateSchema) },
      summary: "Status of every work session (polled; reads meta only, never transcripts)",
    },
    markSeen: {
      method: "POST",
      path: "/chat/conversations/:conversationId/seen",
      pathParams: conversationPathParams,
      body: c.noBody(),
      responses: { 200: ChatSessionStateSchema, 404: ErrorSchema },
      summary: "Mark the session's last turn seen and make it the active session",
    },
    listChatCommands: {
      method: "GET",
      path: "/chat/commands",
      query: z.object({
        engine: AiEngineSchema.default("claude"),
        projectId: z.string().optional(),
      }),
      responses: { 200: z.array(ChatCommandSchema) },
      summary:
        "Slash commands for the composer: builtins in fixed order, then custom, alphabetical",
    },
    runChatCommand: {
      method: "POST",
      path: "/chat/conversations/:conversationId/commands/:name",
      pathParams: z.object({ conversationId: z.string(), name: z.string() }),
      body: ChatCommandBodySchema,
      responses: {
        200: ChatCommandResultSchema,
        404: ErrorSchema,
        409: ErrorSchema,
      },
      summary:
        "Run a server-side slash command (404 unknown/unavailable, 409 conversation running)",
    },
    listMemoryFiles: {
      method: "GET",
      path: "/chat/memory-files",
      query: z.object({ projectId: z.string().optional() }),
      responses: { 200: ChatMemoryFilesSchema },
      summary: "The CLAUDE.md memory files (user + project) that exist, as chat file ids",
    },
    createHandoff: {
      method: "POST",
      path: "/chat/handoff",
      body: ChatHandoffBodySchema,
      responses: { 200: ChatHandoffSchema, 404: ErrorSchema },
      summary: "Build a task description that carries the conversation's context",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type ChatContract = typeof chatContract;

const gateQuery = z.object({ conversationId: z.string().min(1) });

/**
 * The inline chat approval gate, called by the opencode chat plugin (not the web app) with the
 * per-boot chat bearer from loopback only. `POST /chat/gate` decides a classified tool call
 * (allow / deny / pending + a card in the chat); `GET /chat/gate/:approvalId` is the plugin's poll
 * for the operator's decision. Separate from `chatContract`: not part of the web client surface.
 */
export const chatGateContract = c.router(
  {
    check: {
      method: "POST",
      path: "/chat/gate",
      query: gateQuery,
      body: ChatGateCheckBodySchema,
      responses: { 200: ChatGateDecisionSchema, 401: ErrorSchema },
      summary: "Decide a classified chat tool call (allow, deny, or hold for an inline approval)",
    },
    status: {
      method: "GET",
      path: "/chat/gate/:approvalId",
      pathParams: z.object({ approvalId: z.string() }),
      query: gateQuery,
      responses: { 200: ChatGateStatusSchema, 401: ErrorSchema, 404: ErrorSchema },
      summary: "Poll the decision of a held chat tool call",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type ChatGateContract = typeof chatGateContract;
