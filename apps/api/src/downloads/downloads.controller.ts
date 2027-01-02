import { Controller, UseGuards } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { type DownloadBatch, downloadsContract } from "@zibby/contracts";
import { OperatorTokenGuard } from "../approvals/operator-token.guard";
import { DownloadError } from "./download-error";
import {
  DownloadConflictError,
  DownloadInvalidError,
  DownloadNotFoundError,
} from "./downloads.errors";
import { DownloadApprovalService } from "./download-approval.service";
import { DownloadsService } from "./downloads.service";

const reply = <S extends number>(status: S, error: Error) =>
  ({ status, body: { message: error.message } }) as const;

/** 200 + body; unknown id → 404, wrong state → 409. */
async function change<T>(fn: () => Promise<T>) {
  try {
    return { status: 200, body: await fn() } as const;
  } catch (error) {
    if (error instanceof DownloadNotFoundError) return reply(404, error);
    if (error instanceof DownloadConflictError) return reply(409, error);
    throw error;
  }
}

/** {@link change} for a folder change, where a refused folder → 422. */
async function move<T>(fn: () => Promise<T>) {
  try {
    return await change(fn);
  } catch (error) {
    if (error instanceof DownloadInvalidError) return reply(422, error);
    throw error;
  }
}

/** 201 + the batch; refused → 422, wrong state → 409. */
async function add(fn: () => Promise<DownloadBatch>) {
  try {
    return { status: 201, body: await fn() } as const;
  } catch (error) {
    if (error instanceof DownloadInvalidError) return reply(422, error);
    if (error instanceof DownloadConflictError) return reply(409, error);
    throw error;
  }
}

/**
 * Reads are open; every change needs the operator token, like deciding an approval. Creating a batch
 * is the operator's own add and goes straight to the end of the queue ({@link DownloadApprovalService.add}).
 * Agents propose through their MCP tools instead and wait for an approval.
 */
@Controller()
@UseGuards(OperatorTokenGuard)
export class DownloadsController {
  constructor(
    private readonly downloads: DownloadsService,
    private readonly approval: DownloadApprovalService,
  ) {}

  @TsRestHandler(downloadsContract)
  handler() {
    const { downloads, approval } = this;
    return tsRestHandler(downloadsContract, {
      listProviders: async () => ({ status: 200, body: downloads.listProviders() }),
      searchFiles: async ({ query }) => {
        try {
          return { status: 200, body: await downloads.search(query.provider, query.q) };
        } catch (error) {
          if (error instanceof DownloadNotFoundError) return reply(404, error);
          if (error instanceof DownloadError) return reply(502, error);
          throw error;
        }
      },
      getActiveDownloads: async () => ({ status: 200, body: { active: downloads.activeCount() } }),
      getDownloadControl: async () => ({ status: 200, body: await downloads.control() }),
      setDownloadControl: async ({ body }) => {
        try {
          return { status: 200, body: await downloads.setStopped(body.stopped) };
        } catch (error) {
          if (error instanceof DownloadConflictError) return reply(409, error);
          throw error;
        }
      },
      listBatches: async ({ query }) => ({
        status: 200,
        body: await downloads.listRecent(query.finished),
      }),
      getBatch: async ({ params }) => {
        try {
          return { status: 200, body: await downloads.get(params.id) };
        } catch (error) {
          if (error instanceof DownloadNotFoundError) return reply(404, error);
          throw error;
        }
      },
      createBatch: ({ body }) => add(() => approval.add(body)),
      uploadTorrent: ({ body }) =>
        add(() =>
          approval.addTorrent({
            torrent: Buffer.from(body.torrent, "base64"),
            destination: body.destination,
            selectedFiles: body.selectedFiles,
          }),
        ),
      inspectTorrent: async ({ body }) => {
        try {
          const torrent = Buffer.from(body.torrent, "base64");
          return { status: 200, body: await downloads.inspectTorrent(torrent) };
        } catch (error) {
          if (error instanceof DownloadInvalidError) return reply(422, error);
          if (error instanceof DownloadConflictError) return reply(409, error);
          throw error;
        }
      },
      cancelBatch: ({ params }) => change(() => downloads.cancelBatch(params.id)),
      pauseItem: ({ params }) => change(() => downloads.pauseItem(params.id, params.itemId)),
      resumeItem: ({ params }) => change(() => downloads.resumeItem(params.id, params.itemId)),
      cancelItem: ({ params }) => change(() => downloads.cancelItem(params.id, params.itemId)),
      retryItem: ({ params }) => change(() => downloads.retryItem(params.id, params.itemId)),
      clearDoneItems: async () => {
        try {
          return { status: 200, body: { removed: await downloads.clearDone() } };
        } catch (error) {
          if (error instanceof DownloadConflictError) return reply(409, error);
          throw error;
        }
      },
      removeItems: async ({ body }) => {
        try {
          return { status: 200, body: await downloads.removeHistory(body) };
        } catch (error) {
          if (error instanceof DownloadConflictError) return reply(409, error);
          throw error;
        }
      },
      setItemDestination: ({ params, body }) =>
        move(() => downloads.setItemDestination(params.id, params.itemId, body.destination)),
    });
  }
}
