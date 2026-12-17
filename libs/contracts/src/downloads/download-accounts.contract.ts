import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { ErrorSchema, IsoDateTimeSchema } from "../common.schema";
import { DownloadProviderIdSchema } from "./download.schema";

const c = initContract();

export const DownloadAccountStateSchema = z.enum([
  /** No credentials stored. */
  "none",
  /** Stored, not tried since ZIBBY started; the next download or a test logs in. */
  "unchecked",
  "logged-in",
  /** The provider refused the credentials. ZIBBY does not try again until they are set or tested. */
  "invalid-credentials",
  /** Login failed for another reason, see `lastError`. */
  "error",
]);
export type DownloadAccountState = z.infer<typeof DownloadAccountStateSchema>;

export const DownloadAccountErrorReasonSchema = z.enum([
  "invalid-credentials",
  "account-disabled",
  /** A fresh login was not accepted either. */
  "session-rejected",
  "network",
  "provider-error",
]);
export type DownloadAccountErrorReason = z.infer<typeof DownloadAccountErrorReasonSchema>;

/** Everything the API says about an account. Credentials are write-only, the user name included. */
export const DownloadAccountStatusSchema = z.object({
  providerId: DownloadProviderIdSchema,
  providerName: z.string().min(1),
  state: DownloadAccountStateSchema,
  accountType: z.enum(["free", "premium"]).nullable(),
  /** How the next download of this provider runs. */
  mode: z.enum(["anonymous", "account"]),
  lastError: z
    .object({
      reason: DownloadAccountErrorReasonSchema,
      message: z.string(),
      at: IsoDateTimeSchema,
    })
    .nullable(),
  /** Last time the provider confirmed the login. */
  checkedAt: IsoDateTimeSchema.nullable(),
  /**
   * Whether an interrupted download continues in account mode. Promise it only when `verified`:
   * `unverified` = never happened yet, `rejected` = the provider refused, downloads start over.
   */
  resume: z.enum(["unverified", "verified", "rejected"]),
});
export type DownloadAccountStatus = z.infer<typeof DownloadAccountStatusSchema>;

export const SetDownloadAccountSchema = z
  .object({
    username: z.string().trim().min(1).max(200),
    password: z.string().min(1).max(200),
  })
  .strict();
export type SetDownloadAccount = z.infer<typeof SetDownloadAccountSchema>;

const providerParams = z.object({ provider: DownloadProviderIdSchema });
const changeResponses = { 401: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema };

/**
 * Accounts at download providers. Every change needs the operator token and works only on the
 * primary instance (409 elsewhere). The path contains `/credentials` so request logging skips the body.
 */
export const downloadAccountsContract = c.router(
  {
    listAccounts: {
      method: "GET",
      path: "/downloads/accounts",
      responses: { 200: z.array(DownloadAccountStatusSchema) },
      summary: "Account status of every provider that supports one (never the credentials)",
    },
    setCredentials: {
      method: "PUT",
      path: "/downloads/accounts/:provider/credentials",
      pathParams: providerParams,
      body: SetDownloadAccountSchema,
      responses: {
        200: DownloadAccountStatusSchema,
        ...changeResponses,
        422: ErrorSchema,
        502: ErrorSchema,
      },
      summary: "Log in and store the credentials; nothing is stored when the login fails",
    },
    removeCredentials: {
      method: "DELETE",
      path: "/downloads/accounts/:provider/credentials",
      pathParams: providerParams,
      body: c.noBody(),
      responses: { 200: DownloadAccountStatusSchema, ...changeResponses },
      summary: "Forget the account; downloads continue without one",
    },
    testLogin: {
      method: "POST",
      path: "/downloads/accounts/:provider/test",
      pathParams: providerParams,
      body: z.object({}).optional(),
      responses: { 200: DownloadAccountStatusSchema, ...changeResponses },
      summary: "Log in once with the stored credentials and report the resulting status",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type DownloadAccountsContract = typeof downloadAccountsContract;
