import { Controller, UseGuards } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { downloadAccountsContract } from "@zibby/contracts";
import { OperatorTokenGuard } from "../../approvals/operator-token.guard";
import { toNetworkError } from "../download-http";
import { DownloadConflictError, DownloadNotFoundError } from "../downloads.errors";
import { AccountError } from "./account-error";
import { DownloadAccountsService } from "./download-accounts.service";

const reply = <S extends number>(status: S, message: string) =>
  ({ status, body: { message } }) as const;

async function change<T>(fn: () => Promise<T>) {
  try {
    return { status: 200, body: await fn() } as const;
  } catch (error) {
    if (error instanceof DownloadNotFoundError) return reply(404, error.message);
    if (error instanceof DownloadConflictError) return reply(409, error.message);
    throw error;
  }
}

/** Status is readable; every change needs the operator token. Credentials only ever go in. */
@Controller()
@UseGuards(OperatorTokenGuard)
export class DownloadAccountsController {
  constructor(private readonly accounts: DownloadAccountsService) {}

  @TsRestHandler(downloadAccountsContract)
  handler() {
    const { accounts } = this;
    return tsRestHandler(downloadAccountsContract, {
      listAccounts: async () => ({ status: 200, body: accounts.list() }),
      setCredentials: ({ params, body }) =>
        change(() => accounts.set(params.provider, body)).catch((error: unknown) =>
          error instanceof AccountError && error.reason !== "provider-error"
            ? reply(422, error.message)
            : reply(
                502,
                error instanceof AccountError ? error.message : toNetworkError(error).message,
              ),
        ),
      removeCredentials: ({ params }) => change(() => accounts.remove(params.provider)),
      testLogin: ({ params }) => change(() => accounts.test(params.provider)),
    });
  }
}
