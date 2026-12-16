import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { EmptyBodySchema, ErrorSchema } from "../common.schema";
import {
  CreateDownloadBatchSchema,
  DownloadBatchSchema,
  DownloadIdSchema,
  DownloadItemSchema,
  DownloadProviderIdSchema,
  DownloadProviderInfoSchema,
  DownloadSearchHitSchema,
  StartDownloadBatchSchema,
} from "./download.schema";

const c = initContract();

const batchParams = z.object({ id: DownloadIdSchema });
const itemParams = z.object({ id: DownloadIdSchema, itemId: DownloadIdSchema });
/** 409 = the state does not allow it, or this instance is not the primary one. */
const itemResponses = { 200: DownloadItemSchema, 404: ErrorSchema, 409: ErrorSchema };

/**
 * Downloads from file hosters. Creating a batch only proposes it; nothing is transferred
 * until `startBatch` is called for it.
 */
export const downloadsContract = c.router(
  {
    listProviders: {
      method: "GET",
      path: "/downloads/providers",
      responses: { 200: z.array(DownloadProviderInfoSchema) },
      summary: "List download providers",
    },
    search: {
      method: "GET",
      path: "/downloads/search",
      query: z.object({
        provider: DownloadProviderIdSchema,
        q: z.string().trim().min(1).max(200),
      }),
      responses: { 200: z.array(DownloadSearchHitSchema), 404: ErrorSchema, 502: ErrorSchema },
      summary: "Search one provider for files",
    },
    listBatches: {
      method: "GET",
      path: "/downloads/batches",
      responses: { 200: z.array(DownloadBatchSchema) },
      summary: "List download batches, newest first",
    },
    getBatch: {
      method: "GET",
      path: "/downloads/batches/:id",
      pathParams: batchParams,
      responses: { 200: DownloadBatchSchema, 404: ErrorSchema },
      summary: "Get one download batch",
    },
    createBatch: {
      method: "POST",
      path: "/downloads/batches",
      body: CreateDownloadBatchSchema,
      responses: { 201: DownloadBatchSchema, 409: ErrorSchema, 422: ErrorSchema },
      summary: "Propose a batch of downloads (nothing starts)",
    },
    startBatch: {
      method: "POST",
      path: "/downloads/batches/:id/start",
      pathParams: batchParams,
      body: StartDownloadBatchSchema,
      responses: {
        200: DownloadBatchSchema,
        404: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary: "Start a proposed batch, or only the selected items",
    },
    cancelBatch: {
      method: "POST",
      path: "/downloads/batches/:id/cancel",
      pathParams: batchParams,
      body: EmptyBodySchema,
      responses: { 200: DownloadBatchSchema, 404: ErrorSchema, 409: ErrorSchema },
      summary: "Cancel every unfinished item of a batch",
    },
    pauseItem: {
      method: "POST",
      path: "/downloads/batches/:id/items/:itemId/pause",
      pathParams: itemParams,
      body: EmptyBodySchema,
      responses: itemResponses,
      summary: "Pause a download",
    },
    resumeItem: {
      method: "POST",
      path: "/downloads/batches/:id/items/:itemId/resume",
      pathParams: itemParams,
      body: EmptyBodySchema,
      responses: itemResponses,
      summary: "Resume a paused download",
    },
    cancelItem: {
      method: "POST",
      path: "/downloads/batches/:id/items/:itemId/cancel",
      pathParams: itemParams,
      body: EmptyBodySchema,
      responses: itemResponses,
      summary: "Cancel a download and drop its partial file",
    },
    retryItem: {
      method: "POST",
      path: "/downloads/batches/:id/items/:itemId/retry",
      pathParams: itemParams,
      body: EmptyBodySchema,
      responses: itemResponses,
      summary: "Retry a started download that failed, was cancelled or needs the operator",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type DownloadsContract = typeof downloadsContract;
