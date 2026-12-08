import { OPERATOR_TOKEN_HEADER, appContract } from "@zibby/contracts";
import { initTsrReactQuery } from "@ts-rest/react-query/v5";
import { getDesktopTarget } from "./desktopTarget";
import { readOperatorToken } from "./operatorToken";

/**
 * Base URL of the API. Configurable per environment via NEXT_PUBLIC_API_URL
 * (must be `NEXT_PUBLIC_` to reach the browser); falls back to the local API
 * dev server. No trailing slash — contract paths start with `/api`.
 *
 * A page opened from another host (the phone over the tailnet) can't reach the
 * Mac's `localhost`, so it uses NEXT_PUBLIC_REMOTE_API_URL when that is set.
 *
 * Inside the desktop app the shell's target wins (todo-40): in remote mode that is the other
 * instance's API. The preload reads it synchronously, so this stays a module constant.
 */
const remoteApiUrl = process.env.NEXT_PUBLIC_REMOTE_API_URL;
export const API_URL =
  getDesktopTarget()?.apiUrl ??
  (remoteApiUrl && typeof window !== "undefined" && window.location.hostname !== "localhost"
    ? remoteApiUrl
    : process.env.NEXT_PUBLIC_API_URL!);

/**
 * App-wide ts-rest ↔ TanStack Query binding, derived from the `libs/contracts`
 * source of truth. Every resource is exposed as a typed hook namespace —
 * `tsr.health.getHealth.useQuery(...)`, `tsr.agents.createAgent.useMutation(...)` —
 * with path, method, request and response types all inferred from the contract.
 *
 * `validateResponse` parses every response body through the contract's Zod schema
 * at runtime, so a payload that drifts from the contract throws and surfaces as a
 * query error. `tsr.ReactQueryProvider` must wrap the app inside `QueryClientProvider`
 * (see `app/providers.tsx`); query hooks live per-domain in `features/<domain>/queries.ts`.
 */
export const apiClient = initTsrReactQuery(appContract, {
  baseUrl: API_URL,
  baseHeaders: {
    accept: "application/json",
    // Function-valued so the token pasted in Settings applies without a reload.
    [OPERATOR_TOKEN_HEADER]: () => readOperatorToken(),
  },
  // Sends the HttpOnly instance-token cookie (todo-39); the API's CORS allows credentials.
  credentials: "include",
  validateResponse: true,
});
