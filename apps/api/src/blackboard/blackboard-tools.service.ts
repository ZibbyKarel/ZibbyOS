import { Injectable, Logger } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import {
  BLACKBOARD_BODY_MAX,
  BLACKBOARD_TITLE_MAX,
  BLACKBOARD_TITLE_MIN,
  type BlackboardRecord,
} from "@zibby/contracts";
import { z } from "zod";
import { RUN_PROJECT_RESOLVER, type RunProjectResolver, queryTerms } from "../memory/recall.helper";
import { collisionResistantId, withPathLock } from "../shared/file-storage";
import { normalizedName, visible } from "../shared/text/visible-text";
import {
  answersOf,
  authoredBy,
  matchScore,
  readable,
  readerRef,
  renderRecord,
} from "./board-reading";
import type { BoardRun } from "./board-run";
import { BlackboardStore, type BoardEntry } from "./blackboard.store";

export const BOARD_LIMITS = {
  /** Posts and replies of one run. */
  perRun: 10,
  /** Of those, questions and needs. */
  asksPerRun: 3,
  /** Between two writes of one run. */
  writeGapMs: 10_000,
  answersPerThread: 5,
  openPerProject: 100,
  readLimit: 5,
  waitSeconds: 300,
};

const HOUR_MS = 60 * 60 * 1000;
export const BOARD_TTL_MS = {
  working: 24 * HOUR_MS,
  need: 72 * HOUR_MS,
  question: 7 * 24 * HOUR_MS,
  finding: 7 * 24 * HOUR_MS,
  insight: 30 * 24 * HOUR_MS,
};

// `.strict()`: a smuggled projectId or author must fail, not be dropped silently.
export const BoardPostSchema = z
  .object({
    type: z.enum(["working", "need", "finding", "question"]),
    title: z.string().trim().min(BLACKBOARD_TITLE_MIN).max(BLACKBOARD_TITLE_MAX),
    body: z.string().trim().min(1).max(BLACKBOARD_BODY_MAX),
    waitSeconds: z.number().int().min(0).max(BOARD_LIMITS.waitSeconds).optional(),
  })
  .strict();

export const BoardReplySchema = z
  .object({
    recordId: z.string().min(1).max(200),
    body: z.string().trim().min(1).max(BLACKBOARD_BODY_MAX).optional(),
    resolve: z.boolean().optional(),
  })
  .strict();

export const BoardReadSchema = z
  .object({
    type: z.enum(["working", "need", "finding", "question", "insight"]).optional(),
    query: z.string().trim().max(200).optional(),
    limit: z.number().int().min(1).max(BOARD_LIMITS.readLimit).optional(),
  })
  .strict();

export interface BoardToolResult {
  text: string;
  isError?: boolean;
}

/** What the request proves about its caller; nothing here comes from the agent's arguments. */
export interface BoardCall {
  runId: string;
  phaseId?: string;
  /** The longest this client's tool call may be held. */
  maxWaitSeconds?: number;
  /** Aborts when the client goes away. */
  signal?: AbortSignal;
}

const NO_BOARD =
  "The agent board is not available to this run: the run or its project could not be determined.";

const fail = (text: string): BoardToolResult => ({ text, isError: true });

const invalid = (error: z.ZodError): BoardToolResult =>
  fail(
    `Invalid input: ${error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`,
  );

/** A title is one line and, like the body, never a live `@mention` once quoted in a PR. */
const defang = (text: string, max: number): string =>
  visible(text, max).replaceAll("@", "＠").trim();

const isAsk = (type: BlackboardRecord["type"]): boolean => type === "question" || type === "need";

/**
 * The `board_*` tools of the `zibby-run` MCP server. Author, project, domain, status and expiry
 * are derived from the verified run; every text an agent sends is untrusted and is handed to
 * other runs only inside a data envelope. Nothing here approves, permits or starts anything.
 */
@Injectable()
export class BlackboardToolsService {
  private readonly logger = new Logger(BlackboardToolsService.name);

  constructor(
    private readonly store: BlackboardStore,
    private readonly moduleRef: ModuleRef,
  ) {}

  async post(call: BoardCall, input: unknown): Promise<BoardToolResult> {
    const parsed = BoardPostSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const { type, waitSeconds } = parsed.data;
    const title = defang(parsed.data.title, BLACKBOARD_TITLE_MAX).replace(/\s+/g, " ");
    const body = defang(parsed.data.body, BLACKBOARD_BODY_MAX);
    const key = normalizedName(title);
    if (title.length < BLACKBOARD_TITLE_MIN || !key || !body) {
      return fail("Invalid input: the title and the body need readable text.");
    }
    const run = await this.run(call);
    if (!run) return fail(NO_BOARD);

    // One at a time: the duplicate check and the limits read before they write.
    type Outcome = { id: string; duplicate?: boolean } | { refused: string };
    const posted = await withPathLock("blackboard-write", async (): Promise<Outcome> => {
      const mine = (await this.store.list()).filter((r) => authoredBy(r, run.runId));
      const scope = await readable(this.store, run);
      const working =
        type === "working"
          ? mine.find(
              (r) =>
                r.type === "working" &&
                r.author.kind === "agent" &&
                r.author.phaseId === call.phaseId,
            )
          : undefined;
      if (type !== "working") {
        const same = scope.find(
          (r) =>
            r.id === r.threadId &&
            r.type !== "working" &&
            (r.status === "open" || r.status === "answered") &&
            normalizedName(r.title) === key,
        );
        if (same) return { id: same.id, duplicate: true };
      }
      const refused =
        this.overRunLimit(mine, !!working) ??
        (isAsk(type) && mine.filter((r) => isAsk(r.type)).length >= BOARD_LIMITS.asksPerRun
          ? `a run may post ${BOARD_LIMITS.asksPerRun} questions and needs.`
          : !working &&
              scope.filter((r) => r.status === "open").length >= BOARD_LIMITS.openPerProject
            ? `${BOARD_LIMITS.openPerProject} records of this project are already open.`
            : null);
      if (refused) return { refused };
      const id = working?.id ?? collisionResistantId("bb");
      await this.store.post(
        this.record(run, call.phaseId, {
          id,
          type,
          title,
          body,
          threadId: id,
          expiresAt: new Date(Date.now() + BOARD_TTL_MS[type]).toISOString(),
        }),
      );
      return { id };
    });

    if ("refused" in posted) return fail(`Nothing was posted: ${posted.refused}`);
    const { id } = posted;
    const head = posted.duplicate ? `This is already on the board: ${id}.` : `Posted as ${id}.`;
    if (!waitSeconds || !isAsk(type)) return { text: head };
    return { text: `${head}\n${await this.waitFor(run, call, id, waitSeconds)}` };
  }

  async reply(call: BoardCall, input: unknown): Promise<BoardToolResult> {
    const parsed = BoardReplySchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const { recordId, resolve } = parsed.data;
    const body = defang(parsed.data.body ?? "", BLACKBOARD_BODY_MAX);
    const run = await this.run(call);
    if (!run) return fail(NO_BOARD);
    const refuse = (why: string) => fail(`Nothing was posted: ${why}`);

    return withPathLock("blackboard-write", async () => {
      const records = await readable(this.store, run);
      const target = records.find((r) => r.id === recordId);
      const root = records.find((r) => r.id === target?.threadId);
      // The same answer for a missing record and another project's: neither is confirmed.
      if (!root) return refuse("there is no such record on your board.");
      if (!isAsk(root.type)) return refuse("only a question or a need can be answered.");
      if (root.status === "resolved") return refuse("this thread is closed.");
      if (authoredBy(root, run.runId)) {
        if (!resolve) {
          return refuse("you asked this. Use resolve: true to close it once you have the answer.");
        }
        await this.store.setStatus(root.id, "resolved", { kind: "agent", runId: run.runId });
        return { text: `Resolved ${root.id}.` };
      }
      if (resolve) return refuse("only the run that asked can resolve a thread.");
      if (!body) return refuse("the reply needs a body.");
      const mine = (await this.store.list()).filter((r) => authoredBy(r, run.runId));
      const refused =
        this.overRunLimit(mine, false) ??
        (answersOf(records, root.id).length >= BOARD_LIMITS.answersPerThread
          ? `a thread takes ${BOARD_LIMITS.answersPerThread} answers.`
          : null);
      if (refused) return refuse(refused);
      const id = collisionResistantId("bb");
      await this.store.post(
        this.record(run, call.phaseId, {
          id,
          type: "answer",
          title: `Re: ${root.title}`.slice(0, BLACKBOARD_TITLE_MAX),
          body,
          threadId: root.id,
          replyTo: root.id,
          expiresAt: root.expiresAt,
        }),
      );
      if (root.status === "open") {
        await this.store.setStatus(root.id, "answered", { kind: "agent", runId: run.runId });
      }
      return { text: `Answered ${root.id} as ${id}.` };
    });
  }

  async read(call: BoardCall, input: unknown): Promise<BoardToolResult> {
    const parsed = BoardReadSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const { type, query, limit = BOARD_LIMITS.readLimit } = parsed.data;
    const run = await this.run(call);
    if (!run) return fail(NO_BOARD);
    const records = await readable(this.store, run);
    const terms = query && queryTerms(query).length > 0 ? query : undefined;
    const threads = records
      .filter((r) => r.id === r.threadId && (!type || r.type === type))
      .map((root) => ({ root, answers: answersOf(records, root.id) }))
      // Its own record is news to a run only once somebody answered it.
      .filter((t) => !authoredBy(t.root, run.runId) || t.answers.length > 0)
      .filter(
        (t) =>
          !terms ||
          matchScore([t.root.title, t.root.body, ...t.answers.map((a) => a.body)], terms) > 0,
      )
      .sort((a, b) =>
        (b.answers.at(-1) ?? b.root).createdAt.localeCompare(
          (a.answers.at(-1) ?? a.root).createdAt,
        ),
      )
      .slice(0, limit);
    if (threads.length === 0) return { text: "Nothing on the board matches." };
    await this.store.logRead(
      readerRef(run, call.phaseId),
      threads.flatMap((t) => [t.root.id, ...t.answers.map((a) => a.id)]),
      "board_read",
    );
    return { text: threads.map((t) => renderRecord(t.root, t.answers)).join("\n") };
  }

  /** Hold the call until the question is answered, the time is up or the client leaves. */
  private async waitFor(
    run: BoardRun,
    call: BoardCall,
    threadId: string,
    waitSeconds: number,
  ): Promise<string> {
    const seconds = Math.min(waitSeconds, call.maxWaitSeconds ?? BOARD_LIMITS.waitSeconds);
    const answer = await this.store.waitForAnswer(threadId, seconds * 1000, call.signal);
    if (!answer || call.signal?.aborted) {
      return "No answer yet. Note your assumption and continue; a late answer reaches your next phase or run.";
    }
    await this.store.logRead(readerRef(run, call.phaseId), [answer.id], "wait");
    return renderRecord(answer);
  }

  private overRunLimit(mine: readonly BoardEntry[], overwrite: boolean): string | null {
    if (!overwrite && mine.length >= BOARD_LIMITS.perRun) {
      return `a run may write ${BOARD_LIMITS.perRun} records.`;
    }
    const last = Math.max(0, ...mine.map((r) => Date.parse(r.createdAt)));
    return Date.now() - last < BOARD_LIMITS.writeGapMs
      ? `wait ${BOARD_LIMITS.writeGapMs / 1000} seconds between writes.`
      : null;
  }

  private record(
    run: BoardRun,
    phaseId: string | undefined,
    fields: Pick<
      BlackboardRecord,
      "id" | "type" | "title" | "body" | "threadId" | "replyTo" | "expiresAt"
    >,
  ): BlackboardRecord {
    return {
      ...fields,
      ...(run.projectId ? { projectId: run.projectId } : {}),
      domain: run.domain,
      author: {
        kind: "agent",
        runId: run.runId,
        ...(phaseId ? { phaseId } : {}),
        agentId: run.agentId,
        ...(run.taskId ? { taskId: run.taskId } : {}),
      },
      status: "open",
      createdAt: new Date().toISOString(),
    };
  }

  /** The caller's board identity; null refuses (never a fallback to the shared scope). */
  private async run(call: BoardCall): Promise<BoardRun | null> {
    try {
      const resolver = this.moduleRef.get<RunProjectResolver>(RUN_PROJECT_RESOLVER, {
        strict: false,
      });
      return (await resolver.boardRun?.(call.runId, call.phaseId)) ?? null;
    } catch (error) {
      this.logger.warn(`board could not resolve run ${call.runId}: ${String(error)}`);
      return null;
    }
  }
}
