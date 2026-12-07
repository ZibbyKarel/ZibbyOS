import { INSTANCE_TOKEN_ERROR_CODE } from "@zibby/contracts";

/** True for the instance guard's 401 (`code: "instance-token-required"`): this browser is not
 *  paired yet, so the Unlock screen shows. ts-rest throws `{ status, body }`. */
export function isInstanceTokenError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { status, body } = error as { status?: unknown; body?: unknown };
  return (
    status === 401 &&
    typeof body === "object" &&
    body !== null &&
    (body as { code?: unknown }).code === INSTANCE_TOKEN_ERROR_CODE
  );
}
