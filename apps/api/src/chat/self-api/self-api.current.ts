// The client seam lives in this leaf module: the executor and the proposal service import each
// other's neighbours, and an injection token declared in a cycle is undefined at decoration time.

export type SelfApiRouteCall = (args: {
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
}) => Promise<{ status: number; body: unknown }>;

/** Resolve one `<router>.<route>` to a callable, or `undefined` when it doesn't exist. */
export type SelfApiClient = (router: string, route: string) => SelfApiRouteCall | undefined;

export const SELF_API_CLIENT = Symbol("SELF_API_CLIENT");

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The status and body of a catalog read op; `undefined` when the op does not exist. */
export async function probe(
  client: SelfApiClient,
  opName: string,
  params: Record<string, string>,
): Promise<{ status: number; body: unknown } | undefined> {
  const [router = "", route = ""] = opName.split(".");
  return client(router, route)?.({ params });
}

/** Fetch the current entity through a catalog read op; throws (=> no write) on any failure. */
export async function readCurrent(
  client: SelfApiClient,
  opName: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const res = await probe(client, opName, params);
  if (!res || res.status < 200 || res.status >= 300 || !isPlainObject(res.body)) {
    throw new Error(`nepodařilo se načíst aktuální stav (${opName})`);
  }
  return res.body;
}
