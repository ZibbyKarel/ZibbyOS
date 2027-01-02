import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { ErrorSchema } from "../common.schema";
import {
  BlackboardListQuerySchema,
  BlackboardRecordListSchema,
  BlackboardRecordViewSchema,
  BlackboardReplyBodySchema,
  BlackboardThreadSchema,
} from "./blackboard.schema";

const c = initContract();

const idParams = z.object({ id: z.string().min(1).max(200) });

/**
 * The agent blackboard as the operator sees it. Agents write and read through the
 * `zibby-run` MCP, not here. Every POST needs the operator token.
 */
export const blackboardContract = c.router(
  {
    listBlackboardRecords: {
      method: "GET",
      path: "/blackboard/records",
      query: BlackboardListQuerySchema,
      responses: { 200: BlackboardRecordListSchema },
      summary: "List blackboard records, newest first, with counts",
    },
    getBlackboardThread: {
      method: "GET",
      path: "/blackboard/threads/:id",
      pathParams: idParams,
      responses: { 200: BlackboardThreadSchema, 404: ErrorSchema },
      summary: "One thread: root, replies and who read it (a reply id opens its thread)",
    },
    replyToBlackboardThread: {
      method: "POST",
      path: "/blackboard/threads/:id/replies",
      pathParams: idParams,
      body: BlackboardReplyBodySchema,
      responses: {
        201: BlackboardRecordViewSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
      },
      summary: "Answer a question or a need as the operator",
    },
    resolveBlackboardRecord: {
      method: "POST",
      path: "/blackboard/records/:id/resolve",
      pathParams: idParams,
      body: c.noBody(),
      responses: {
        200: BlackboardRecordViewSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
      },
      summary: "Close a record as the operator",
    },
    promoteBlackboardRecord: {
      method: "POST",
      path: "/blackboard/records/:id/promote",
      pathParams: idParams,
      body: c.noBody(),
      responses: {
        200: BlackboardRecordViewSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
      },
      summary: "Pin a finding or an answer to be saved to the brain by the nightly reflection",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type BlackboardContract = typeof blackboardContract;
