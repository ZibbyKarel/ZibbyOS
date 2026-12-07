import { QueryClient } from "@tanstack/react-query";
import { INSTANCE_TOKEN_ERROR_CODE } from "@zibby/contracts";
import { type MockInstance, beforeEach, expect, it, vi } from "vitest";
import { getInstanceSessionQueryKey } from "./queries";
import { relockOnInstanceTokenError } from "./relockOnInstanceTokenError";

const instance401 = { status: 401, body: { message: "x", code: INSTANCE_TOKEN_ERROR_CODE } };
let client: QueryClient;
let invalidate: MockInstance<QueryClient["invalidateQueries"]>;

beforeEach(() => {
  client = new QueryClient();
  client.setQueryData(getInstanceSessionQueryKey(), { ok: true });
  invalidate = vi.spyOn(client, "invalidateQueries");
});

it("an instance 401 on any other query re-checks the session (the gate then shows Unlock)", () => {
  relockOnInstanceTokenError(client, instance401, ["agents"]);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: getInstanceSessionQueryKey() });
});

it("an instance 401 from a mutation (no query key) re-checks the session too", () => {
  relockOnInstanceTokenError(client, instance401);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: getInstanceSessionQueryKey() });
});

it("ignores the session probe's own 401 (no refetch loop) and non-instance errors", () => {
  relockOnInstanceTokenError(client, instance401, getInstanceSessionQueryKey());
  relockOnInstanceTokenError(client, { status: 401, body: { message: "op" } }, ["agents"]);
  relockOnInstanceTokenError(client, new TypeError("Failed to fetch"), ["agents"]);
  expect(invalidate).not.toHaveBeenCalled();
});

it("does nothing while Unlock already shows (a wrong pasted token must not reset the screen)", async () => {
  client = new QueryClient();
  await client.prefetchQuery({
    queryKey: getInstanceSessionQueryKey(),
    queryFn: () => Promise.reject(instance401),
    retry: false,
  });
  invalidate = vi.spyOn(client, "invalidateQueries");
  relockOnInstanceTokenError(client, instance401);
  expect(invalidate).not.toHaveBeenCalled();
});
