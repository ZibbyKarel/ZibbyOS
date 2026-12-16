/** The HTTP status of a ts-rest mutation error, when it is a declared error response. */
export function apiErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("status" in error)) return undefined;
  return typeof error.status === "number" ? error.status : undefined;
}
