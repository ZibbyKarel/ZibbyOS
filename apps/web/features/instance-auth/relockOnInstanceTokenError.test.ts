import { QueryClient, QueryObserver } from "@tanstack/react-query";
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
  expect(invalidate).toHaveBeenCalledWith(
    { queryKey: getInstanceSessionQueryKey() },
    { cancelRefetch: false },
  );
});

it("an instance 401 from a mutation (no query key) re-checks the session too", () => {
  relockOnInstanceTokenError(client, instance401);
  expect(invalidate).toHaveBeenCalledWith(
    { queryKey: getInstanceSessionQueryKey() },
    { cancelRefetch: false },
  );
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

it("N parallel instance 401s start one session probe, not N (no cancel-and-restart)", async () => {
  client = new QueryClient();
  let probes = 0;
  const observer = new QueryObserver(client, {
    queryKey: getInstanceSessionQueryKey(),
    queryFn: () => {
      probes += 1;
      return new Promise<{ ok: true }>((r) => setTimeout(() => r({ ok: true }), 10));
    },
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => {});
  await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
  probes = 0;
  for (let i = 0; i < 5; i += 1) relockOnInstanceTokenError(client, instance401, ["q", i]);
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  expect(probes).toBe(1);
  unsubscribe();
});
