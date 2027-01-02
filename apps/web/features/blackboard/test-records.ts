import type { BlackboardRecordView } from "@zibby/contracts";

/** A blackboard record for tests. */
export function record(
  over: Partial<BlackboardRecordView> & Pick<BlackboardRecordView, "id">,
): BlackboardRecordView {
  return {
    type: "finding",
    title: `Record ${over.id}`,
    body: "",
    threadId: over.id,
    domain: "work",
    author: { kind: "agent", runId: "builder_1", agentId: "builder" },
    status: "open",
    createdAt: new Date().toISOString(),
    expiresAt: "2099-01-01T00:00:00.000Z",
    replies: 0,
    readers: 0,
    pinned: false,
    ...over,
  };
}
