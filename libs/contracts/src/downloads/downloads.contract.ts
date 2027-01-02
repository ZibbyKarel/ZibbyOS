import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { EmptyBodySchema, ErrorSchema } from "../common.schema";
import {
  ActiveDownloadsSchema,
  ClearDoneDownloadsResultSchema,
  CreateDownloadBatchSchema,
  DownloadBatchSchema,
  DownloadControlSchema,
  DownloadIdSchema,
  DownloadItemSchema,
  DownloadProviderIdSchema,
  DownloadProviderInfoSchema,
  DownloadSearchHitSchema,
  InspectTorrentSchema,
  ListDownloadBatchesQuerySchema,
  RemoveDownloadsResultSchema,
  RemoveDownloadsSchema,
  SetItemDestinationSchema,
  TorrentInspectionSchema,
  UploadTorrentSchema,
} from "./download.schema";

const c = initContract();

const batchParams = z.object({ id: DownloadIdSchema });
const itemParams = z.object({ id: DownloadIdSchema, itemId: DownloadIdSchema });
/** 409 = the state does not allow it, or this instance is not the primary one. */
const itemResponses = {
  200: DownloadItemSchema,
  401: ErrorSchema,
  404: ErrorSchema,
  409: ErrorSchema,
};

/**
 * Downloads from file hosters. Creating a batch is the operator's own add: it goes straight to the end
 * of the queue with no approval. ZIBBY's proposals (runs, remote chat turns) park a `download-batch`
 * approval instead, and approving is their only way to start (`approveApproval` with `selectedItemIds` /
 * `destination`). Every POST here needs the operator token.
 */
export const downloadsContract = c.router(
  {
    listProviders: {
      method: "GET",
      path: "/downloads/providers",
      responses: { 200: z.array(DownloadProviderInfoSchema) },
      summary: "List download providers",
    },
    searchFiles: {
      method: "GET",
      path: "/downloads/search",
      query: z.object({
        provider: DownloadProviderIdSchema,
        q: z.string().trim().min(1).max(200),
      }),
      responses: { 200: z.array(DownloadSearchHitSchema), 404: ErrorSchema, 502: ErrorSchema },
      summary: "Search one provider for files",
    },
    getActiveDownloads: {
      method: "GET",
      path: "/downloads/active",
      responses: { 200: ActiveDownloadsSchema },
      summary: "Count the files being transferred now (the desktop keeps the Mac awake for them)",
    },
    getDownloadControl: {
      method: "GET",
      path: "/downloads/control",
      responses: { 200: DownloadControlSchema },
      summary: "Whether the operator stopped every download",
    },
    setDownloadControl: {
      method: "POST",
      path: "/downloads/control",
      body: DownloadControlSchema,
      responses: { 200: DownloadControlSchema, 401: ErrorSchema, 409: ErrorSchema },
      summary:
        "Stop every download (running ones go back to the queue, waiting ones are held) or start the queue again",
    },
    listBatches: {
      method: "GET",
      path: "/downloads/batches",
      query: ListDownloadBatchesQuerySchema,
      responses: { 200: z.array(DownloadBatchSchema) },
      summary:
        "List download batches, newest first: every open one (undecided, running or waiting) and the newest finished ones",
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
      responses: {
        201: DownloadBatchSchema,
        401: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary: "Add links to the end of the download queue (operator token; no approval)",
    },
    uploadTorrent: {
      method: "POST",
      path: "/downloads/torrents",
      body: UploadTorrentSchema,
      responses: {
        201: DownloadBatchSchema,
        401: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary:
        "Add one .torrent file to the end of the download queue (operator token; no approval)",
    },
    inspectTorrent: {
      method: "POST",
      path: "/downloads/torrents/inspect",
      body: InspectTorrentSchema,
      responses: {
        200: TorrentInspectionSchema,
        401: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary: "Read a .torrent file and list its files; stores nothing (operator token)",
    },
    cancelBatch: {
      method: "POST",
      path: "/downloads/batches/:id/cancel",
      pathParams: batchParams,
      body: EmptyBodySchema,
      responses: {
        200: DownloadBatchSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
      },
      summary: "Cancel every unfinished item of a batch (an undecided proposal is rejected)",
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
    clearDoneItems: {
      method: "POST",
      path: "/downloads/history/clear",
      body: EmptyBodySchema,
      responses: { 200: ClearDoneDownloadsResultSchema, 401: ErrorSchema, 409: ErrorSchema },
      summary: "Remove every successfully finished download from the history; files stay",
    },
    removeItems: {
      method: "POST",
      path: "/downloads/history/remove",
      body: RemoveDownloadsSchema,
      responses: { 200: RemoveDownloadsResultSchema, 401: ErrorSchema, 409: ErrorSchema },
      summary: "Remove chosen finished downloads from the history, optionally deleting their files",
    },
    setItemDestination: {
      method: "POST",
      path: "/downloads/batches/:id/items/:itemId/destination",
      pathParams: itemParams,
      body: SetItemDestinationSchema,
      responses: { ...itemResponses, 422: ErrorSchema },
      summary:
        "Change an item's folder; a started or finished file is copied there (the original stays)",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type DownloadsContract = typeof downloadsContract;
