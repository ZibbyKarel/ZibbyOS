import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { ErrorSchema } from "../common.schema";

const c = initContract();

/** Header carrying this machine's instance token (non-browser callers). */
export const INSTANCE_TOKEN_HEADER = "x-zibby-instance-token";
/** HttpOnly cookie carrying the instance token for browsers (SSE, img, iframe, links). */
export const INSTANCE_TOKEN_COOKIE = "zibby_instance";
/** `code` on the guard's 401 body, so the web can tell it from an operator-token 401. */
export const INSTANCE_TOKEN_ERROR_CODE = "instance-token-required";

export const InstanceAuthErrorSchema = z.object({
  message: z.string(),
  code: z.literal(INSTANCE_TOKEN_ERROR_CODE),
});
export type InstanceAuthError = z.infer<typeof InstanceAuthErrorSchema>;

const OkSchema = z.object({ ok: z.literal(true) });

/**
 * Instance auth (todo-39): every `/api` route needs this machine's instance token,
 * as the header or the cookie. These routes are guarded like the rest; none is exempt.
 * See docs/api/instance-auth.md.
 */
export const instanceAuthContract = c.router(
  {
    getInstanceSession: {
      method: "GET",
      path: "/instance-auth/session",
      responses: { 200: OkSchema, 401: InstanceAuthErrorSchema },
      summary: "Whether this caller carries the instance token",
    },
    createInstanceSession: {
      method: "POST",
      path: "/instance-auth/session",
      headers: z.object({ [INSTANCE_TOKEN_HEADER]: z.string().min(1) }),
      body: c.noBody(),
      // 503: no token could be resolved on this machine (never an empty cookie).
      responses: { 200: OkSchema, 401: InstanceAuthErrorSchema, 503: ErrorSchema },
      summary: "Pair this browser: sets the HttpOnly instance-token cookie",
    },
    getInstanceToken: {
      method: "GET",
      path: "/instance-auth/token",
      responses: {
        200: z.object({ token: z.string().min(1) }),
        401: InstanceAuthErrorSchema,
        503: ErrorSchema,
      },
      summary: "The instance token, so a paired browser can copy it to another device",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);

export type InstanceAuthContract = typeof instanceAuthContract;
