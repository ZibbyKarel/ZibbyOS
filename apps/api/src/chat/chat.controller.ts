import { Controller, type MessageEvent, Query, Sse } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { chatContract } from "@zibby/contracts";
import { type Observable, concat, defer, filter, map, of } from "rxjs";
import { CompanyNotFoundError } from "../companies/companies.errors";
import { ProjectNotFoundError } from "../projects/projects.errors";
import { InvalidSkillIdError, SkillNotFoundError } from "../skills/skills.errors";
import { TeamNotFoundError } from "../teams/teams.errors";
import { ChatCommandsService } from "./chat-commands.service";
import { ChatEventsService } from "./chat-events.service";
import { ChatHandoffService } from "./chat-handoff.service";
import { ChatSessionService } from "./chat-session.service";
import { ChatTranscriptStore } from "./chat-transcript.store";

function notFound(conversationId: string) {
  return { status: 404 as const, body: { message: `Conversation ${conversationId} not found` } };
}

function busy(conversationId: string) {
  return {
    status: 409 as const,
    body: { message: `Conversation ${conversationId} is running a turn` },
  };
}

/**
 * Chat HTTP surface. The ts-rest handlers cover the request/response routes
 * (`POST /chat/messages`, `GET /chat/transcript`, `GET /chat/conversations`); the streaming of assistant
 * tokens lives on a raw `@Sse()` route (`GET /api/chat/stream`) because ts-rest
 * doesn't model event streams — same split as the task-run log tail. The client
 * opens the SSE first, then POSTs; tokens for its conversation arrive live.
 */
@Controller()
export class ChatController {
  constructor(
    private readonly session: ChatSessionService,
    private readonly store: ChatTranscriptStore,
    private readonly events: ChatEventsService,
    private readonly handoff: ChatHandoffService,
    private readonly commands: ChatCommandsService,
  ) {}

  @TsRestHandler(chatContract)
  handler() {
    return tsRestHandler(chatContract, {
      sendMessage: async ({ body }) => {
        try {
          return {
            status: 201 as const,
            body: await this.session.sendMessage(body, new Date(), "interactive"),
          };
        } catch (error) {
          // TODO 13: an unknown #project / #company / #team / /skill tag is a 404, not a 500.
          if (
            error instanceof SkillNotFoundError ||
            error instanceof InvalidSkillIdError ||
            error instanceof ProjectNotFoundError ||
            error instanceof CompanyNotFoundError ||
            error instanceof TeamNotFoundError
          ) {
            return { status: 404 as const, body: { message: error.message } };
          }
          throw error;
        }
      },
      getTranscript: async ({ query }) => {
        // No explicit id → ensure (create if absent) the single active conversation,
        // so the response always carries a real conversationId. The chat overlay opens
        // its SSE stream off this id BEFORE the first send, so the first turn streams
        // (a "" id left the stream closed and the first reply invisible).
        const conversationId = query.conversationId ?? (await this.store.ensureConversation());
        return { status: 200, body: await this.store.readTranscript(conversationId) };
      },
      listConversations: async ({ query }) => ({
        status: 200 as const,
        body: await this.store.listConversations(query.q, (id) =>
          this.session.isConversationBusy(id),
        ),
      }),
      listSessionStates: async () => ({
        status: 200 as const,
        body: await this.session.listSessionStates(),
      }),
      markSeen: async ({ params }) => {
        const state = await this.session.markSeen(params.conversationId);
        return state ? { status: 200 as const, body: state } : notFound(params.conversationId);
      },
      createConversation: async ({ body }) => {
        const summary = await this.store.createConversation(body.conversationId);
        return summary
          ? { status: 200 as const, body: summary }
          : {
              status: 400 as const,
              body: { message: `Invalid conversation id ${body.conversationId}` },
            };
      },
      renameConversation: async ({ params, body }) => {
        const summary = await this.store.renameConversation(
          params.conversationId,
          body.title,
          new Date(),
          this.session.isConversationBusy(params.conversationId),
        );
        return summary ? { status: 200 as const, body: summary } : notFound(params.conversationId);
      },
      deleteConversation: async ({ params }) => {
        if (await this.session.isBusy(params.conversationId)) {
          return busy(params.conversationId);
        }
        return (await this.store.deleteConversation(params.conversationId))
          ? { status: 200 as const, body: { conversationId: params.conversationId } }
          : notFound(params.conversationId);
      },
      clearConversation: async ({ params }) => {
        if (await this.session.isBusy(params.conversationId)) {
          return busy(params.conversationId);
        }
        return (await this.store.clearConversation(params.conversationId))
          ? { status: 200 as const, body: { conversationId: params.conversationId } }
          : notFound(params.conversationId);
      },
      restoreConversation: async ({ params }) => {
        const summary = await this.store.restoreConversation(params.conversationId);
        return summary ? { status: 200 as const, body: summary } : notFound(params.conversationId);
      },
      stopTurn: async ({ params }) =>
        (await this.store.conversationExists(params.conversationId))
          ? {
              status: 200 as const,
              body: {
                conversationId: params.conversationId,
                ...(await this.session.stopTurn(params.conversationId)),
              },
            }
          : notFound(params.conversationId),
      getQueue: async ({ params }) =>
        (await this.store.conversationExists(params.conversationId))
          ? { status: 200 as const, body: await this.session.getQueue(params.conversationId) }
          : notFound(params.conversationId),
      removeQueuedMessage: async ({ params }) => {
        if (!(await this.store.conversationExists(params.conversationId))) {
          return notFound(params.conversationId);
        }
        await this.session.removeQueuedMessage(params.conversationId, params.turnId);
        return { status: 200 as const, body: { conversationId: params.conversationId } };
      },
      resumeQueue: async ({ params }) =>
        (await this.store.conversationExists(params.conversationId))
          ? { status: 200 as const, body: await this.session.resumeQueue(params.conversationId) }
          : notFound(params.conversationId),
      listChatCommands: async ({ query }) => ({
        status: 200 as const,
        body: await this.commands.list(query.engine, query.projectId),
      }),
      runChatCommand: async ({ params }) => {
        const outcome = await this.commands.run(params.conversationId, params.name);
        if (outcome.status === "ok") return { status: 200 as const, body: outcome.result };
        if (outcome.status === "busy") {
          return {
            status: 409 as const,
            body: { message: `Conversation ${params.conversationId} is running a turn` },
          };
        }
        return {
          status: 404 as const,
          body: { message: `Command /${params.name} not found for ${params.conversationId}` },
        };
      },
      listMemoryFiles: async ({ query }) => ({
        status: 200 as const,
        body: await this.commands.memoryFiles(query.projectId),
      }),
      createHandoff: async ({ body }) => {
        const handoff = await this.handoff.build(body);
        return handoff
          ? { status: 200 as const, body: handoff }
          : {
              status: 404 as const,
              body: { message: `Conversation ${body.conversationId} has no messages` },
            };
      },
    });
  }

  @Sse("api/chat/stream")
  stream(@Query("conversationId") conversationId?: string): Observable<MessageEvent> {
    // A connection scoped to a conversation first gets the running turn's snapshot
    // (so a client that attaches mid-turn, or after an API restart, catches up).
    const live = this.events
      .stream()
      .pipe(filter((event) => !conversationId || event.conversationId === conversationId));
    const snapshot = defer(() => {
      const event = conversationId ? this.session.snapshotFor(conversationId) : null;
      return event ? of(event) : of();
    });
    return concat(snapshot, live).pipe(
      map((event): MessageEvent => ({ data: JSON.stringify(event) })),
    );
  }
}
