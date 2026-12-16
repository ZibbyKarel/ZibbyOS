import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { downloadsContract } from "@zibby/contracts";
import { DownloadError } from "./download-error";
import {
  DownloadConflictError,
  DownloadInvalidError,
  DownloadNotFoundError,
} from "./downloads.errors";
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

@Controller()
export class DownloadsController {
  constructor(private readonly downloads: DownloadsService) {}

  @TsRestHandler(downloadsContract)
  handler() {
    const { downloads } = this;
    return tsRestHandler(downloadsContract, {
      listProviders: async () => ({ status: 200, body: downloads.listProviders() }),
      search: async ({ query }) => {
        try {
          return { status: 200, body: await downloads.search(query.provider, query.q) };
        } catch (error) {
          if (error instanceof DownloadNotFoundError) return reply(404, error);
          if (error instanceof DownloadError) return reply(502, error);
          throw error;
        }
      },
      listBatches: async () => ({ status: 200, body: await downloads.list() }),
      getBatch: async ({ params }) => {
        try {
          return { status: 200, body: await downloads.get(params.id) };
        } catch (error) {
          if (error instanceof DownloadNotFoundError) return reply(404, error);
          throw error;
        }
      },
      createBatch: async ({ body }) => {
        try {
          return { status: 201, body: await downloads.create(body) };
        } catch (error) {
          if (error instanceof DownloadInvalidError) return reply(422, error);
          if (error instanceof DownloadConflictError) return reply(409, error);
          throw error;
        }
      },
      startBatch: async ({ params, body }) => {
        try {
          return await change(() => downloads.start(params.id, body));
        } catch (error) {
          if (error instanceof DownloadInvalidError) return reply(422, error);
          throw error;
        }
      },
      cancelBatch: ({ params }) => change(() => downloads.cancelBatch(params.id)),
      pauseItem: ({ params }) => change(() => downloads.pauseItem(params.id, params.itemId)),
      resumeItem: ({ params }) => change(() => downloads.resumeItem(params.id, params.itemId)),
      cancelItem: ({ params }) => change(() => downloads.cancelItem(params.id, params.itemId)),
      retryItem: ({ params }) => change(() => downloads.retryItem(params.id, params.itemId)),
    });
  }
}
