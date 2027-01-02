import { Controller, UseGuards } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import {
  BLACKBOARD_BODY_MAX,
  BLACKBOARD_TITLE_MAX,
  type BlackboardCounts,
  type BlackboardRecord,
  type BlackboardRecordView,
  blackboardContract,
} from "@zibby/contracts";
import { OperatorTokenGuard } from "../approvals/operator-token.guard";
import { collisionResistantId, withPathLock } from "../shared/file-storage";
import { visible } from "../shared/text/visible-text";
import { answersOf } from "./board-reading";
import { BlackboardStore, type BoardEntry } from "./blackboard.store";

const view = (entry: BoardEntry): BlackboardRecordView => {
  const record = { ...entry };
  delete record.resolvedBy;
  delete record.reflected;
  return record;
};

const newestFirst = (a: BoardEntry, b: BoardEntry): number =>
  b.createdAt.localeCompare(a.createdAt);

const notFound = (id: string) => ({
  status: 404 as const,
  body: { message: `Blackboard record ${id} not found` },
});

const conflict = (message: string) => ({ status: 409 as const, body: { message } });

function countsOf(records: readonly BoardEntry[]): BlackboardCounts {
  const byType = { working: 0, need: 0, finding: 0, question: 0, answer: 0, insight: 0 };
  let openAsks = 0;
  for (const r of records) {
    byType[r.type] += 1;
    if ((r.type === "question" || r.type === "need") && r.status === "open") openAsks += 1;
  }
  return { total: records.length, openAsks, byType };
}

/**
 * Implements `blackboardContract`, the operator's side of the agent board. Reads pass the
 * instance guard; every POST also needs the operator token, so no run can write as the
 * operator (the approval hook denies the same routes).
 */
@Controller()
@UseGuards(OperatorTokenGuard)
export class BlackboardController {
  constructor(private readonly store: BlackboardStore) {}

  @TsRestHandler(blackboardContract)
  handler() {
    return tsRestHandler(blackboardContract, {
      listBlackboardRecords: async ({ query }) => {
        const scoped = (await this.store.list()).filter(
          (r) =>
            (!query.projectId || r.projectId === query.projectId) &&
            (!query.domain || r.domain === query.domain) &&
            (!query.since || r.createdAt >= query.since),
        );
        const records = scoped
          .filter(
            (r) =>
              (!query.type || r.type === query.type) &&
              (!query.status || r.status === query.status),
          )
          .sort(newestFirst);
        return { status: 200, body: { records: records.map(view), counts: countsOf(scoped) } };
      },

      getBlackboardThread: async ({ params: { id } }) => {
        const records = await this.store.list();
        const threadId = records.find((r) => r.id === id)?.threadId;
        const root = records.find((r) => r.id === threadId);
        if (!root) return notFound(id);
        const replies = answersOf(records, root.id);
        const reads = await this.store.readsOf(new Set([root.id, ...replies.map((r) => r.id)]));
        return { status: 200, body: { root: view(root), replies: replies.map(view), reads } };
      },

      replyToBlackboardThread: ({ params: { id }, body }) =>
        withPathLock("blackboard-write", async () => {
          const root = await this.store.get(id);
          if (!root) return notFound(id);
          if (root.id !== root.threadId || (root.type !== "question" && root.type !== "need")) {
            return conflict("Only a question or a need takes a reply.");
          }
          if (root.status !== "open" && root.status !== "answered") {
            return conflict(`The thread is ${root.status}.`);
          }
          const text = visible(body.body, BLACKBOARD_BODY_MAX).replaceAll("@", "＠");
          if (!text) return conflict("The reply needs readable text.");
          const answer: BlackboardRecord = {
            id: collisionResistantId("bb"),
            type: "answer",
            title: `Re: ${root.title}`.slice(0, BLACKBOARD_TITLE_MAX),
            body: text,
            threadId: root.id,
            replyTo: root.id,
            ...(root.projectId ? { projectId: root.projectId } : {}),
            domain: root.domain,
            author: { kind: "operator" },
            status: "open",
            createdAt: new Date().toISOString(),
            expiresAt: root.expiresAt,
          };
          await this.store.post(answer);
          if (root.status === "open") {
            await this.store.setStatus(root.id, "answered", { kind: "operator" });
          }
          return { status: 201, body: { ...answer, replies: 0, readers: 0, pinned: false } };
        }),

      resolveBlackboardRecord: ({ params: { id } }) =>
        withPathLock("blackboard-write", async () => {
          const record = await this.store.get(id);
          if (!record) return notFound(id);
          if (record.id !== record.threadId) return conflict("Close the thread, not a reply.");
          if (record.status !== "open" && record.status !== "answered") {
            return conflict(`The record is ${record.status}.`);
          }
          await this.store.setStatus(id, "resolved", { kind: "operator" });
          const after = await this.store.get(id);
          return after ? { status: 200, body: view(after) } : notFound(id);
        }),

      promoteBlackboardRecord: ({ params: { id } }) =>
        withPathLock("blackboard-write", async () => {
          const record = await this.store.get(id);
          if (!record) return notFound(id);
          if (record.type !== "finding" && record.type !== "answer") {
            return conflict("Only a finding or an answer can be saved to the brain.");
          }
          if (record.status === "promoted") return conflict("It is already in the brain.");
          if (!record.pinned) await this.store.pin(id, { kind: "operator" });
          return { status: 200, body: { ...view(record), pinned: true } };
        }),
    });
  }
}
