import { Controller, Logger } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { type Collector, downloadCollectorContract } from "@zibby/contracts";
import { hasOperatorToken } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { hasClipboardCredential, rateLimitedLog } from "./clipboard-ingest";
import { DownloadCollectorService } from "./download-collector.service";
import {
  DownloadConflictError,
  DownloadInvalidError,
  DownloadNotFoundError,
} from "./downloads.errors";

const reply = <S extends number>(status: S, message: string) =>
  ({ status, body: { message } }) as const;

/** A change on a secondary instance is a 409, like every other downloads change. */
async function conflictOr409<T extends { status: 200 }>(fn: () => Promise<T>) {
  try {
    return (await fn()) as T;
  } catch (error) {
    if (error instanceof DownloadConflictError) return reply(409, error.message);
    throw error;
  }
}

/** The edit routes: 404 a vanished link or package, 409 a secondary instance, 422 a refused folder. */
async function edit(fn: () => Promise<Collector>) {
  try {
    return { status: 200, body: await fn() } as const;
  } catch (error) {
    if (error instanceof DownloadNotFoundError) return reply(404, error.message);
    if (error instanceof DownloadConflictError) return reply(409, error.message);
    if (error instanceof DownloadInvalidError) return reply(422, error.message);
    throw error;
  }
}

const NEEDS_OPERATOR = "The link collector requires the operator token.";
const NEEDS_DESKTOP = "Only the ZibbyOS desktop app may add links from the clipboard.";

/**
 * The link collector. Unlike the rest of downloads, even the read needs the operator token: the list is what
 * the operator copied, and an agent has no business seeing it. The operator's own paste in the app
 * (`addCollectorLinks`) needs the operator token like the rest. Adding from the clipboard is not the
 * operator's but the desktop app's, with a credential only the desktop holds ({@link hasClipboardCredential}):
 * the operator token would let anyone with a shell file add links, and the instance token is too widely held.
 * Neither the chat tools nor the run tools nor the self-API reach any of these routes.
 */
@Controller()
export class DownloadCollectorController {
  private readonly logger = new Logger(DownloadCollectorController.name);
  /** A caller without the credential may knock every second: one line a minute is enough. */
  private readonly warnRefused = rateLimitedLog(
    (count) =>
      this.logger.warn(
        `Refused ${count} clipboard add(s) without the desktop credential (logged once a minute)`,
      ),
    60_000,
  );

  constructor(
    private readonly collector: DownloadCollectorService,
    private readonly tokens: OperatorTokenService,
  ) {}

  @TsRestHandler(downloadCollectorContract)
  handler() {
    const { collector, tokens, warnRefused } = this;
    const operator = (headers: Record<string, unknown>) => hasOperatorToken(tokens, headers);
    return tsRestHandler(downloadCollectorContract, {
      listCollector: async ({ headers }) =>
        operator(headers)
          ? ({ status: 200, body: await collector.list() } as const)
          : reply(401, NEEDS_OPERATOR),
      addClipboardLinks: async ({ body, headers }) => {
        if (!hasClipboardCredential(headers)) {
          warnRefused();
          return reply(401, NEEDS_DESKTOP);
        }
        try {
          return { status: 200, body: await collector.ingest(body.urls) } as const;
        } catch (error) {
          if (error instanceof DownloadConflictError) return reply(409, error.message);
          throw error;
        }
      },
      addCollectorLinks: async ({ body, headers }) => {
        if (!operator(headers)) return reply(401, NEEDS_OPERATOR);
        return conflictOr409(async () => ({
          status: 200,
          body: await collector.ingest(body.urls, "manual"),
        }));
      },
      removeCollectorEntries: async ({ body, headers }) => {
        if (!operator(headers)) return reply(401, NEEDS_OPERATOR);
        return conflictOr409(async () => ({
          status: 200,
          body: await collector.remove(body.ids),
        }));
      },
      clearCollector: async ({ headers }) => {
        if (!operator(headers)) return reply(401, NEEDS_OPERATOR);
        return conflictOr409(async () => ({ status: 200, body: await collector.clear() }));
      },
      reorderCollector: async ({ body, headers }) =>
        operator(headers) ? edit(() => collector.reorder(body.ids)) : reply(401, NEEDS_OPERATOR),
      createCollectorPackage: async ({ body, headers }) =>
        operator(headers)
          ? edit(() => collector.createPackage(body.ids, body.name))
          : reply(401, NEEDS_OPERATOR),
      patchCollectorPackage: async ({ params, body, headers }) =>
        operator(headers)
          ? edit(() => collector.patchPackage(params.id, body))
          : reply(401, NEEDS_OPERATOR),
      moveCollectorEntries: async ({ body, headers }) =>
        operator(headers)
          ? edit(() => collector.move(body.ids, body.packageId))
          : reply(401, NEEDS_OPERATOR),
      setCollectorDestination: async ({ body, headers }) =>
        operator(headers)
          ? edit(() => collector.setDestination(body.ids, body.destination))
          : reply(401, NEEDS_OPERATOR),
      collectorToBatch: async ({ body, headers }) => {
        if (!operator(headers)) return reply(401, NEEDS_OPERATOR);
        try {
          return { status: 201, body: await collector.toBatch(body) } as const;
        } catch (error) {
          if (error instanceof DownloadNotFoundError) return reply(404, error.message);
          if (error instanceof DownloadConflictError) return reply(409, error.message);
          if (error instanceof DownloadInvalidError) return reply(422, error.message);
          throw error;
        }
      },
    });
  }
}
